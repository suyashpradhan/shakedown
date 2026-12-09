import {
  DEFAULT_AGENT_MODEL,
  deleteShare,
  readUpload,
  removeUpload,
  resolveShareServer,
  ShakedownError,
  shareIdFrom,
} from "@shakedownhq/core";
import type { Command } from "commander";
import type { CliContext } from "../context.js";
import { ExitCode } from "../exit-codes.js";
import { JSON_OPTION, printJson } from "../json.js";

// `shakedown unshare <id or link>` (ADR 0061): deletes a share with the token
// `shakedown share` saved, or one given with --token.

interface UnshareOptions {
  config?: string;
  token?: string;
  server?: string;
}

export function registerUnshare(program: Command, ctx: CliContext): void {
  program
    .command("unshare")
    .description("delete a share made with `shakedown share`")
    .argument("<share>", "the share's id or link")
    .option(
      "-c, --config <path>",
      "config file to use (default: the shakedown.config file here, if any)",
    )
    .option("--token <token>", "the delete token (default: the one saved when it was shared)")
    .option(
      "--server <url>",
      "the share service (default: where it was shared, or the link's site)",
    )
    .option(...JSON_OPTION)
    .action(async (input: string, options: UnshareOptions) => {
      const { deps, io } = ctx;
      const id = shareIdFrom(input);
      const loaded = await deps.loadConfigOrDefaults({
        ...(options.config === undefined ? {} : { configPath: options.config }),
        defaultModel: { provider: "openrouter", id: DEFAULT_AGENT_MODEL },
      });
      const outDir = loaded.paths.outDir;
      const saved = readUpload(outDir, id);
      const token = options.token ?? saved?.deleteToken;
      if (token === undefined) {
        throw new ShakedownError(
          "INVALID_ARGUMENT",
          `no delete token is saved here for share ${id}`,
          {
            hint: "Pass --token with the token `shakedown share` printed when it was shared.",
          },
        );
      }
      // Where to ask: what the user said, else where it was shared, else the link's own site.
      const [address, from] =
        options.server !== undefined
          ? [options.server, "--server"]
          : saved !== undefined
            ? [saved.server, "the server it was shared to"]
            : [linkOrigin(input), "the link"];
      const server = resolveShareServer(address, process.env, from);
      const removed = await deleteShare({ server, id, token, fetch: deps.fetch });
      removeUpload(outDir, id);
      io.stdout(removed ? `Deleted share ${id}.\n` : `Share ${id} was already gone.\n`);
      ctx.exitCode = ExitCode.Success;
      printJson(ctx, "unshare", {
        id,
        server: server.origin,
        deleted: removed,
        alreadyGone: !removed,
      });
    });
}

function linkOrigin(input: string): string | undefined {
  try {
    const url = new URL(input.trim());
    return url.protocol === "https:" || url.protocol === "http:" ? url.origin : undefined;
  } catch {
    return undefined;
  }
}
