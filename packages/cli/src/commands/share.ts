import { homedir } from "node:os";
import { basename, dirname } from "node:path";
import {
  buildShareBundle,
  DEFAULT_AGENT_MODEL,
  knownSecrets,
  type RedactionCounts,
  resolveShareServer,
  SHARE_URL_ENV,
  ShakedownError,
  type ShareBundle,
  type ShareUploadResponse,
  saveUpload,
  shareRunIds,
  uploadShare,
  type WrittenShare,
  writeShareBundle,
} from "@shakedownhq/core";
import type { Command } from "commander";
import type { CliContext } from "../context.js";
import { ExitCode } from "../exit-codes.js";
import { painter } from "../format.js";
import { JSON_OPTION, printJson } from "../json.js";
import { displayPath } from "./run.js";

// `shakedown share [checkId]` (ADRs 0058, 0061). Builds the redacted share
// bundle, writes it to .shakedown/shares/<checkId>.json and says what's in it.
// Without --dry-run it then asks, uploads those same bytes, and saves the
// delete token for `shakedown unshare`.

interface ShareOptions {
  config?: string;
  dryRun?: boolean;
  yes?: boolean;
  public?: boolean;
  server?: string;
}

export function registerShare(program: Command, ctx: CliContext): void {
  program
    .command("share")
    .description("upload a check's redacted report and runs, and print a link to it")
    .argument("[checkId]", "which check (default: the newest)")
    .option(
      "-c, --config <path>",
      "config file to use (default: the shakedown.config file here, if any)",
    )
    .option("--dry-run", "write the bundle locally and upload nothing")
    .option("-y, --yes", "upload without asking first")
    .option(
      "--public",
      "also submit it to the public index, listed once reviewed (default: unlisted)",
    )
    .option("--server <url>", `the share service (default: $${SHARE_URL_ENV})`)
    .option(...JSON_OPTION)
    .action(async (id: string | undefined, options: ShareOptions) => {
      const { deps, io } = ctx;
      const dryRun = options.dryRun === true;
      const listed = options.public === true;
      // Before the work of building the bundle: a missing address fails at once.
      const server = dryRun ? undefined : resolveShareServer(options.server, process.env);
      if (server !== undefined && options.yes !== true && io.interactive !== true) {
        throw new ShakedownError(
          "INVALID_ARGUMENT",
          "won't upload without asking, and there's no one to ask",
          {
            hint: "Run it in a terminal, or pass --yes once you've read the bundle (`shakedown share --dry-run`).",
          },
        );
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
      const color = io.color ?? false;
      io.stdout(formatShare(bundle, written, color, server === undefined));
      if (listed && (bundle.report.analysis?.score ?? null) === null) {
        io.stdout(
          `${painter(color)("yellow", "This check has no Shakedown Score, so the public index won't list it.")} Run \`shakedown analyze ${checkId}\` first to give it one.\n`,
        );
      }
      const summary = {
        path: written.path,
        bytes: written.bytes,
        gzipBytes: written.gzipBytes,
        runs: bundle.runs.length,
        omitted: bundle.omitted,
        redaction: bundle.redaction,
      };
      if (server === undefined) {
        ctx.exitCode = ExitCode.Success;
        printJson(ctx, "share", { dryRun: true, ...summary });
        return;
      }

      if (options.yes !== true) {
        const where = listed
          ? "listed in the public index"
          : "unlisted: anyone with the link can read it";
        const prompt = deps.openPrompt();
        let answer: string | undefined;
        try {
          answer = await prompt.ask(`Upload it to ${server.origin}, ${where}? [y/N] `);
        } finally {
          prompt.close();
        }
        if (!/^y(es)?$/i.test(answer?.trim() ?? "")) {
          io.stdout("Nothing was uploaded.\n");
          ctx.exitCode = ExitCode.Success;
          return;
        }
      }

      const uploaded = await uploadShare({
        server,
        gzipped: written.gzipped,
        listed,
        fetch: deps.fetch,
      });
      // A token that's lost can't delete the share: if it can't be saved, it's
      // still printed, with a warning, and the command still succeeds.
      let savedTo: string | null;
      try {
        savedTo = saveUpload(outDir, {
          schemaVersion: 1,
          id: uploaded.id,
          url: uploaded.url,
          server: server.origin,
          deleteToken: uploaded.deleteToken,
          listed: uploaded.listed,
          checkId,
          uploadedAt: new Date().toISOString(),
        });
      } catch (error) {
        savedTo = null;
        io.stderr(
          `warning: the delete token couldn't be saved (${error instanceof Error ? error.message : String(error)}). Copy it from below: it's the only way to delete this share.\n`,
        );
      }
      io.stdout(formatUploaded(uploaded, savedTo, color));
      ctx.exitCode = ExitCode.Success;
      printJson(ctx, "share", {
        dryRun: false,
        ...summary,
        id: uploaded.id,
        url: uploaded.url,
        listed: uploaded.listed,
        deleteToken: uploaded.deleteToken,
        savedTo,
        packedBytes: uploaded.packedBytes,
      });
    });
}

/** The link, the token, and how to take the share down again. */
export function formatUploaded(
  uploaded: ShareUploadResponse,
  savedTo: string | null,
  color: boolean,
): string {
  const paint = painter(color);
  return `${[
    "",
    `Shared: ${paint("bold", uploaded.url)}`,
    uploaded.listed
      ? "  Submitted to the public index: it's listed once it has been reviewed."
      : "  Unlisted: it isn't in any index, but anyone with the link can read it.",
    `Delete token: ${uploaded.deleteToken}`,
    savedTo === null
      ? paint(
          "yellow",
          "  Not saved: copy it now. It's shown only here, and only it can delete the share.",
        )
      : `  Saved in ${displayPath(savedTo, process.cwd())}. It's shown here once; keep it if you'll delete from another machine.`,
    `To delete it: shakedown unshare ${uploaded.id}`,
  ].join("\n")}\n`;
}

/** What the bundle holds, what was taken out, and where it is. */
export function formatShare(
  bundle: ShareBundle,
  written: WrittenShare,
  color: boolean,
  dryRun = true,
): string {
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
    `Wrote ${displayPath(written.path, process.cwd())}: read it to see exactly what ${dryRun ? "would be" : "will be"} uploaded.`,
  );
  if (dryRun) lines.push(paint("dim", "Nothing was uploaded."));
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
