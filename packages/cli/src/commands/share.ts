import { homedir } from "node:os";
import { basename, dirname } from "node:path";
import {
  buildShareBundle,
  DEFAULT_AGENT_MODEL,
  knownSecrets,
  type RedactionCounts,
  ShakedownError,
  type ShareBundle,
  shareRunIds,
  type WrittenShare,
  writeShareBundle,
} from "@shakedown-dev/core";
import type { Command } from "commander";
import type { CliContext } from "../context.js";
import { ExitCode } from "../exit-codes.js";
import { painter } from "../format.js";
import { JSON_OPTION, printJson } from "../json.js";
import { displayPath } from "./run.js";

// `shakedown share [checkId]` (ADR 0058). With --dry-run: build the redacted
// share bundle, write it to .shakedown/shares/<checkId>.json and say what's in
// it. Uploading arrives with the share service.

interface ShareOptions {
  config?: string;
  dryRun?: boolean;
}

export function registerShare(program: Command, ctx: CliContext): void {
  program
    .command("share")
    .description("build a check's redacted share bundle and show what it holds")
    .argument("[checkId]", "which check (default: the newest)")
    .option("-c, --config <path>", "config file to use (default: shakedown.config.ts here, if any)")
    .option("--dry-run", "write the bundle locally and upload nothing")
    .option(...JSON_OPTION)
    .action(async (id: string | undefined, options: ShareOptions) => {
      const { deps, io } = ctx;
      if (options.dryRun !== true) {
        throw new ShakedownError("INVALID_ARGUMENT", "uploading isn't available yet", {
          hint: "Run `shakedown share --dry-run` to write the bundle and read exactly what it holds.",
        });
      }
      const loaded = await deps.loadConfigOrDefaults({
        ...(options.config === undefined ? {} : { configPath: options.config }),
        defaultModel: { provider: "openrouter", id: DEFAULT_AGENT_MODEL },
      });
      const outDir = loaded.paths.outDir;
      const checkId = basename(deps.findCheck(outDir, id));
      const projectDir = dirname(loaded.path);
      const bundle = buildShareBundle({
        outDir,
        checkId,
        secrets: knownSecrets(loaded.config, process.env, deps.readEnvFile(projectDir)),
        homeDir: homedir(),
        projectDir,
      });
      const written = writeShareBundle(outDir, bundle);
      io.stdout(formatShare(bundle, written, io.color ?? false));
      ctx.exitCode = ExitCode.Success;
      printJson(ctx, "share", {
        dryRun: true,
        path: written.path,
        bytes: written.bytes,
        gzipBytes: written.gzipBytes,
        runs: bundle.runs.length,
        omitted: bundle.omitted,
        redaction: bundle.redaction,
      });
    });
}

/** What the bundle holds, what was taken out, and where it is. */
export function formatShare(bundle: ShareBundle, written: WrittenShare, color: boolean): string {
  const paint = painter(color);
  const { report } = bundle;
  const own = report.check.runs.length;
  const fromExperiments = shareRunIds(report).length - own;
  const lines = [
    `Share bundle for ${paint("bold", report.checkId)} (${report.check.startUrl})`,
    `  ${bundle.runs.length} ${bundle.runs.length === 1 ? "run" : "runs"}: ${own} from the check` +
      (fromExperiments > 0 ? `, ${fromExperiments} from experiments` : ""),
    `  ${megabytes(written.bytes)}, ${megabytes(written.gzipBytes)} compressed`,
    `Redacted: ${redactionLine(bundle.redaction)}`,
    "Left out: the bodies and headers of the agents' requests to their model provider",
  ];
  if (bundle.omitted.unreadableRuns.length > 0) {
    lines.push(
      paint(
        "yellow",
        `  and ${bundle.omitted.unreadableRuns.length} runs whose files couldn't be read: ${bundle.omitted.unreadableRuns.join(", ")}`,
      ),
    );
  }
  lines.push(
    `Wrote ${displayPath(written.path, process.cwd())}: read it to see exactly what would be uploaded.`,
    paint("dim", "Nothing was uploaded."),
  );
  return `${lines.join("\n")}\n`;
}

function redactionLine(c: RedactionCounts): string {
  const parts: Array<[number, string, string]> = [
    [c.secret, "known key", "known keys"],
    [c.token, "token", "tokens"],
    [c.header, "header value", "header values"],
    [c.email, "email", "emails"],
    [c.path, "local path", "local paths"],
  ];
  return parts
    .map(([n, one, many]) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`)
    .join(" · ");
}

function megabytes(bytes: number): string {
  return bytes < 100_000 ? `${(bytes / 1000).toFixed(1)} kB` : `${(bytes / 1e6).toFixed(1)} MB`;
}
