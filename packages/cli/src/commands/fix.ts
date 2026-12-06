import { dirname, join } from "node:path";
import { styleText } from "node:util";
import {
  createFixer,
  DEFAULT_AGENT_MODEL,
  DEFAULT_FIXER_MODEL,
  type FixEvent,
  type FixRecord,
  LlmGateway,
  MODEL_PROVIDERS,
  ShakedownError,
} from "@shakedown-dev/core";
import type { Command } from "commander";
import type { CliContext } from "../context.js";
import { ExitCode } from "../exit-codes.js";
import { JSON_OPTION, printJson } from "../json.js";
import { dollars } from "./generate.js";
import { displayPath } from "./run.js";

// `shakedown fix [findingId]` (ADR 0041): one proposed change per finding of a
// check's analysis, matched to where the finding says the fix goes. Saved as
// the check's fixes.json.

export const DEFAULT_FIX_BUDGET_USD = 1;
/** Diff lines shown per docs patch; the rest are in fixes.json. */
export const DIFF_LINES_SHOWN = 30;

interface FixOptions {
  config?: string;
  check?: string;
  model?: string;
  budget?: string;
}

export function registerFix(program: Command, ctx: CliContext): void {
  program
    .command("fix")
    .description(
      "propose a fix for each finding of a check: a docs patch, an AGENTS.md or an error message",
    )
    .argument("[findingId]", "which finding (default: all of them)")
    .option("--check <checkId>", "which check (default: the newest)")
    .option("-c, --config <path>", "config file to use (default: shakedown.config.ts here, if any)")
    .option("--model <id>", "OpenRouter model that writes fixes", DEFAULT_FIXER_MODEL)
    .option("--budget <usd>", "spend limit for writing fixes", String(DEFAULT_FIX_BUDGET_USD))
    .option(...JSON_OPTION)
    .action(async (findingId: string | undefined, options: FixOptions) => {
      const { deps, io } = ctx;
      const color = io.color ?? false;
      const budgetUsd = dollars("--budget", options.budget ?? String(DEFAULT_FIX_BUDGET_USD));
      const model = options.model ?? DEFAULT_FIXER_MODEL;
      const loaded = await deps.loadConfigOrDefaults({
        ...(options.config === undefined ? {} : { configPath: options.config }),
        defaultModel: { provider: "openrouter", id: DEFAULT_AGENT_MODEL },
      });
      const dir = deps.findCheck(loaded.paths.outDir, options.check);
      const check = deps.readCheck(dir);
      const analysis = deps.readAnalysis(dir);

      const keyName = MODEL_PROVIDERS.openrouter.keyEnv;
      const modelKey = deps
        .resolveSecrets(loaded.config, process.env, deps.readEnvFile(dirname(loaded.path)))
        .find((s) => s.secret.name === keyName);
      if (modelKey === undefined) {
        throw new ShakedownError("MISSING_SECRET", `not set: ${keyName}`, {
          hint: "fix writes fixes with a model through OpenRouter. Add the key to .env or your shell.",
        });
      }
      io.stderr(
        `Fixing ${displayPath(dir, process.cwd())} · ${model} up to $${budgetUsd.toFixed(2)}\n`,
      );
      const { records, path } = await deps.fixCheck({
        outDir: loaded.paths.outDir,
        checkDir: dir,
        check,
        analysis,
        fix: createFixer({
          llm: new LlmGateway({
            apiKey: modelKey.secret,
            maxUsd: budgetUsd,
            cacheDir: join(loaded.paths.outDir, "cache", "llm"),
          }),
          model,
        }),
        ...(findingId === undefined ? {} : { findingIds: [findingId] }),
        onEvent: (event) => printFixEvent(event, ctx),
      });
      io.stdout(formatFixes(records, { path, color }));
      ctx.exitCode = ExitCode.Success;
      printJson(ctx, "fix", { path, fixes: records });
    });
}

export function printFixEvent(event: FixEvent, ctx: CliContext): void {
  if (event.type === "fixing") {
    ctx.io.stderr(
      `  ${event.findings} ${event.findings === 1 ? "finding" : "findings"}, ${event.fixable} with a fix to write\n`,
    );
    return;
  }
  ctx.io.stderr(
    `  [${event.done}/${event.of}] ${event.record.findingId}: ${outcome(event.record)}\n`,
  );
}

const KIND_NAMES = {
  docs_patch: "docs patch",
  agents_file: "AGENTS.md",
  error_message: "error message",
} as const;

function outcome(record: FixRecord): string {
  switch (record.status) {
    case "proposed":
      return `${KIND_NAMES[record.change.kind]} proposed${record.attempts === 2 ? " (on the second try)" : ""}`;
    case "rejected":
      return `rejected: ${record.problems.join("; ")}`;
    case "skipped":
      return `skipped: ${record.reason}`;
    case "not_fixable":
      return `no fix: ${record.reason}`;
  }
}

/** One line for a finding's fix, as `check` shows it under the finding. */
export function fixLine(record: FixRecord): string {
  return record.status === "proposed"
    ? `Fix (${KIND_NAMES[record.change.kind]}${record.verifiable ? "" : ", not verifiable"}): ${record.summary} · ${record.id}`
    : outcome(record).replace(/^./, (c) => c.toUpperCase());
}

/** A docs patch's diff, without its file headers, cut to `limit` lines. */
export function diffLines(
  diff: string,
  limit = DIFF_LINES_SHOWN,
): { lines: string[]; more: number } {
  const body = diff
    .split("\n")
    .filter((l) => !/^(={3,}|--- |\+\+\+ |Index: )/.test(l))
    .filter((l, i, all) => !(l === "" && i === all.length - 1));
  return { lines: body.slice(0, limit), more: Math.max(0, body.length - limit) };
}

/** The fixes written, in finding order: what each changes, and its cost. */
export function formatFixes(
  records: readonly FixRecord[],
  options: { path: string; color: boolean },
): string {
  const { color } = options;
  const paint = (style: Parameters<typeof styleText>[0], text: string) =>
    color ? styleText(style, text, { validateStream: false }) : text;
  const proposed = records.filter((r) => r.status === "proposed").length;
  const cost = records.reduce((sum, r) => sum + ("costUsd" in r ? r.costUsd : 0), 0);
  const lines = [
    "",
    `${records.length} ${records.length === 1 ? "finding" : "findings"} · ${proposed} ${proposed === 1 ? "fix" : "fixes"} proposed · $${cost.toFixed(4)}`,
  ];
  if (records.length === 0) lines.push("No findings to fix.");
  records.forEach((r, i) => {
    const n = `  ${i + 1}. `;
    const pad = " ".repeat(n.length);
    if (r.status !== "proposed") {
      const style = r.status === "not_fixable" ? "dim" : "yellow";
      lines.push(paint(style, `${n}${r.findingId} · ${outcome(r)}`));
      return;
    }
    const change = r.change;
    const where =
      change.kind === "docs_patch"
        ? change.pageUrl
        : change.kind === "agents_file"
          ? "put in the agent's workspace"
          : "not verifiable by re-running: the message is in the product";
    lines.push(
      `${n}${paint("bold", r.id)} · ${KIND_NAMES[change.kind]} · ${where}`,
      `${pad}${r.summary}`,
    );
    if (change.kind === "docs_patch") {
      const { lines: diff, more } = diffLines(change.diff);
      for (const l of diff) {
        const style = l.startsWith("+")
          ? "green"
          : l.startsWith("-")
            ? "red"
            : l.startsWith("@@")
              ? "cyan"
              : "dim";
        lines.push(`${pad}${paint(style, l)}`);
      }
      if (more > 0) lines.push(paint("dim", `${pad}… ${more} more lines in the record`));
    } else if (change.kind === "agents_file") {
      const content = change.content.trimEnd().split("\n");
      for (const l of content.slice(0, DIFF_LINES_SHOWN)) lines.push(paint("green", `${pad}+${l}`));
      if (content.length > DIFF_LINES_SHOWN) {
        lines.push(
          paint("dim", `${pad}… ${content.length - DIFF_LINES_SHOWN} more lines in the record`),
        );
      }
    } else {
      lines.push(
        `${pad}${change.request}`,
        ...(change.current === "" ? [] : [paint("red", `${pad}Now: ${change.current}`)]),
        paint("green", `${pad}Proposed: ${change.proposed}`),
      );
    }
    if (r.unknownCitations.length > 0) {
      lines.push(
        paint("yellow", `${pad}Cited labels it wasn't shown: ${r.unknownCitations.join(", ")}`),
      );
    }
  });
  lines.push(paint("dim", `Record: ${displayPath(options.path, process.cwd())}`));
  return `${lines.join("\n")}\n`;
}
