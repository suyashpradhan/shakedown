import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type CheckSession,
  type LoadedConfig,
  SCHEMA_VERSION,
  ShakedownConfigSchema,
} from "@shakedown-dev/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type CliDeps, defaultDeps } from "../context.js";
import { ExitCode } from "../exit-codes.js";
import { run } from "../program.js";

const CHECK = "20261205-110000-esim-test-bb22";
const ENV_VALUE = "fake_value_from_dotenv_123";

let project: string;
beforeEach(() => {
  project = mkdtempSync(join(tmpdir(), "shakedown-share-cli-"));
  const dir = join(project, ".shakedown", "checks", CHECK);
  mkdirSync(dir, { recursive: true });
  const check: CheckSession = {
    schemaVersion: SCHEMA_VERSION,
    checkId: CHECK,
    // The docs URL carries the .env value, so the command must have read .env to redact it.
    startUrl: `https://esim.test/developers?token=${ENV_VALUE}`,
    startedAt: "2026-12-05T11:00:00.000Z",
    endedAt: "2026-12-05T11:30:00.000Z",
    generationId: "20261205-100000-esim-test-gg11",
    tasksRequested: 1,
    tasksAccepted: 0,
    models: [{ provider: "openrouter", id: "anthropic/claude-haiku-5.5" }],
    repeats: 1,
    judge: false,
    budgetUsd: 5,
    costUsd: { generation: 0, agents: 0, judge: 0, total: 0 },
    runs: [],
    tasks: [],
    passRate: null,
    docsPagesRead: null,
    passedWithoutDocs: 0,
    skippedRuns: 0,
  };
  writeFileSync(join(dir, "check.json"), JSON.stringify(check));
});
afterEach(() => rmSync(project, { recursive: true, force: true }));

function harness() {
  let out = "";
  let err = "";
  const loaded: LoadedConfig = {
    path: join(project, "shakedown.config.ts"),
    config: ShakedownConfigSchema.parse({
      models: [{ provider: "openrouter", id: "anthropic/claude-haiku-5.5" }],
    }),
    paths: { tasksDir: join(project, "tasks"), outDir: join(project, ".shakedown") },
    hash: "c".repeat(64),
  };
  const envDirs: string[] = [];
  const deps: CliDeps = {
    ...defaultDeps,
    loadConfigOrDefaults: async () => ({ ...loaded, fromFile: false }),
    readEnvFile: (dir) => {
      envDirs.push(dir);
      return { SOME_TOKEN: ENV_VALUE };
    },
  };
  const io = {
    stdout: (t: string) => {
      out += t;
    },
    stderr: (t: string) => {
      err += t;
    },
  };
  return { deps, io, envDirs, out: () => out, err: () => err };
}

describe("shakedown share", () => {
  it("--dry-run writes the redacted bundle and says what's in it, uploading nothing", async () => {
    const h = harness();
    expect(await run(["node", "shakedown", "share", "--dry-run"], h.io, h.deps)).toBe(
      ExitCode.Success,
    );
    const path = join(project, ".shakedown", "shares", `${CHECK}.json`);
    const text = readFileSync(path, "utf8");
    expect(text).not.toContain(ENV_VALUE);
    expect(text).toContain("token=[secret SOME_TOKEN]");
    // .env is read from the config's folder.
    expect(h.envDirs).toEqual([project]);
    expect(h.out()).toContain(`Share bundle for ${CHECK}`);
    expect(h.out()).toContain("0 runs: 0 from the check");
    expect(h.out()).toContain(
      "Redacted: 1 known key · 0 tokens · 0 header values · 0 emails · 0 local paths",
    );
    expect(h.out()).toContain(
      "Left out: the bodies and headers of the agents' requests to their model provider",
    );
    expect(h.out()).toContain("Nothing was uploaded.");
  });

  it("prints the summary as JSON with --json", async () => {
    const h = harness();
    await run(["node", "shakedown", "share", CHECK, "--dry-run", "--json"], h.io, h.deps);
    const json = JSON.parse(h.out());
    expect(json).toMatchObject({
      command: "share",
      ok: true,
      dryRun: true,
      path: join(project, ".shakedown", "shares", `${CHECK}.json`),
      runs: 0,
      omitted: { modelTraffic: true, unreadableRuns: [] },
      redaction: { secret: 1 },
    });
    expect(json.gzipBytes).toBeLessThan(json.bytes);
  });

  it("refuses to run without --dry-run, and says how to see the bundle", async () => {
    const h = harness();
    expect(await run(["node", "shakedown", "share"], h.io, h.deps)).toBe(
      ExitCode.UsageOrConfigError,
    );
    expect(h.err()).toContain("uploading isn't available yet");
    expect(h.err()).toContain("shakedown share --dry-run");
  });
});
