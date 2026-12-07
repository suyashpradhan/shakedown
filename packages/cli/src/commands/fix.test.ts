import { join } from "node:path";
import {
  type CheckAnalysis,
  type CheckSession,
  type FixCheckOptions,
  type FixRecord,
  type LoadedConfig,
  SCHEMA_VERSION,
  Secret,
  ShakedownConfigSchema,
} from "@shakedownhq/core";
import { describe, expect, it } from "vitest";
import { type CliDeps, defaultDeps } from "../context.js";
import { ExitCode } from "../exit-codes.js";
import { run } from "../program.js";
import { diffLines, fixLine, formatFixes } from "./fix.js";

const cwd = process.cwd();
const DIR = join(cwd, ".shakedown", "checks", "20261204-120000-esim-test-cc11");
const modelKey = {
  secret: new Secret("OPENROUTER_API_KEY", "sk-or-v1-test_0001"),
  hosts: [],
  methods: "any" as const,
};

const DIFF = `===================================================================
--- https://esim.test/developers\tas read
+++ https://esim.test/developers\tpatched
@@ -6,3 +6,4 @@

 - \`/api/providers\`: every provider.
 - \`/api/countries\`: every country.
+- \`/price-index.json\`: price per GB for every plan.
`;

const PATCH: FixRecord = {
  status: "proposed",
  id: "docs-gap-3f2a1c9e-patch",
  findingId: "docs-gap-3f2a1c9e",
  change: {
    kind: "docs_patch",
    pageUrl: "https://esim.test/developers",
    pageHash: "c".repeat(64),
    edits: [{ op: "insert_after", quote: "every country.", text: "\n- …" }],
    diff: DIFF,
  },
  verifiable: true,
  summary: "List the price index on the Developers page",
  rationale: "…",
  evidence: ["R1.S4"],
  unknownCitations: ["S99"],
  model: "test/fixer",
  costUsd: 0.02,
  cached: false,
  attempts: 2,
};

const ERROR: FixRecord = {
  status: "proposed",
  id: "misleading-error-44444444-error",
  findingId: "misleading-error-44444444",
  change: {
    kind: "error_message",
    request: "GET /api → 404",
    current: "Not Found",
    proposed: "No endpoint /api. The endpoints are listed at https://esim.test/developers.",
  },
  verifiable: false,
  summary: "Point a 404 under /api to the endpoint list",
  rationale: "…",
  evidence: ["R1.S2"],
  unknownCitations: [],
  model: "test/fixer",
  costUsd: 0.01,
  cached: false,
  attempts: 1,
};

const DEFECT: FixRecord = {
  status: "not_fixable",
  findingId: "task-defect-30fa9021",
  category: "task_defect",
  reason: "the task is at fault, not the docs: fix or drop the task",
};

describe("formatFixes", () => {
  it("shows each fix: the diff of a patch, an error message's before and after, and findings with no fix", () => {
    const text = formatFixes([DEFECT, PATCH, ERROR], {
      path: join(DIR, "fixes.json"),
      color: false,
    });
    expect(text).toContain("3 findings · 2 fixes proposed · $0.0300");
    expect(text).toContain(
      "  1. task-defect-30fa9021 · no fix: the task is at fault, not the docs: fix or drop the task",
    );
    expect(text).toContain(
      "  2. docs-gap-3f2a1c9e-patch · docs patch · https://esim.test/developers\n     List the price index on the Developers page\n     @@ -6,3 +6,4 @@",
    );
    expect(text).toContain("     +- `/price-index.json`: price per GB for every plan.");
    expect(text).not.toContain("+++ https://esim.test/developers");
    expect(text).toContain("     Cited labels it wasn't shown: S99");
    expect(text).toContain(
      "  3. misleading-error-44444444-error · error message · not verifiable by re-running: the message is in the product",
    );
    expect(text).toContain("     Now: Not Found\n     Proposed: No endpoint /api.");
    expect(text).toContain(
      `Record: ${join(".shakedown", "checks", "20261204-120000-esim-test-cc11", "fixes.json")}`,
    );
  });

  it("cuts long diffs and says how much is left", () => {
    const long = `@@ -1,40 +1,40 @@\n${Array.from({ length: 40 }, (_, i) => `+line ${i}`).join("\n")}\n`;
    const { lines, more } = diffLines(long, 30);
    expect(lines).toHaveLength(30);
    expect(more).toBe(11);
  });

  it("gives check one line per finding", () => {
    expect(fixLine(PATCH)).toBe(
      "Fix (docs patch): List the price index on the Developers page · docs-gap-3f2a1c9e-patch",
    );
    expect(fixLine(ERROR)).toBe(
      "Fix (error message, not verifiable): Point a 404 under /api to the endpoint list · misleading-error-44444444-error",
    );
    expect(fixLine(DEFECT)).toBe(
      "No fix: the task is at fault, not the docs: fix or drop the task",
    );
  });
});

describe("shakedown fix", () => {
  function harness(overrides: Partial<CliDeps> = {}) {
    let out = "";
    let err = "";
    const calls: { find: Array<string | undefined>; fix: FixCheckOptions[] } = {
      find: [],
      fix: [],
    };
    const loaded: LoadedConfig = {
      path: join(cwd, "shakedown.config.ts"),
      config: ShakedownConfigSchema.parse({
        models: [{ provider: "openrouter", id: "anthropic/claude-haiku-5.5" }],
      }),
      paths: { tasksDir: join(cwd, "tasks"), outDir: join(cwd, ".shakedown") },
      hash: "c".repeat(64),
    };
    const deps: CliDeps = {
      ...defaultDeps,
      loadConfigOrDefaults: async () => ({ ...loaded, fromFile: false }),
      readEnvFile: () => ({}),
      resolveSecrets: () => [modelKey],
      findCheck: (_outDir, id) => {
        calls.find.push(id);
        return DIR;
      },
      readCheck: () => ({ runs: [] }) as unknown as CheckSession,
      readAnalysis: () => ({ findings: [] }) as unknown as CheckAnalysis,
      fixCheck: async (options) => {
        calls.fix.push(options);
        options.onEvent?.({ type: "fixing", findings: 2, fixable: 1 });
        options.onEvent?.({ type: "fixed", record: DEFECT, done: 1, of: 2 });
        options.onEvent?.({ type: "fixed", record: PATCH, done: 2, of: 2 });
        return {
          fixes: {
            schemaVersion: SCHEMA_VERSION,
            checkId: "x",
            updatedAt: "2026-12-04T14:00:00.000Z",
            fixes: [],
          },
          records: [DEFECT, PATCH],
          path: join(DIR, "fixes.json"),
        };
      },
      ...overrides,
    };
    const io = {
      stdout: (t: string) => {
        out += t;
      },
      stderr: (t: string) => {
        err += t;
      },
    };
    return { deps, io, calls, out: () => out, err: () => err };
  }

  it("fixes every finding of the newest check with the default model, and prints them", async () => {
    const h = harness();
    expect(await run(["node", "shakedown", "fix"], h.io, h.deps)).toBe(ExitCode.Success);
    expect(h.calls.find).toEqual([undefined]);
    expect(h.calls.fix[0]?.findingIds).toBeUndefined();
    expect(h.err()).toContain("· anthropic/claude-sonnet-5.5 up to $1.00");
    expect(h.err()).toContain("  2 findings, 1 with a fix to write");
    expect(h.err()).toContain("  [2/2] docs-gap-3f2a1c9e: docs patch proposed (on the second try)");
    expect(h.out()).toContain("docs-gap-3f2a1c9e-patch · docs patch");
  });

  it("takes a finding, a check, a model and a budget", async () => {
    const h = harness();
    await run(
      [
        "node",
        "shakedown",
        "fix",
        "docs-gap-3f2a1c9e",
        "--check",
        "20261204-120000-esim-test-cc11",
        "--model",
        "m/x",
        "--budget",
        "0.5",
      ],
      h.io,
      h.deps,
    );
    expect(h.calls.find).toEqual(["20261204-120000-esim-test-cc11"]);
    expect(h.calls.fix[0]?.findingIds).toEqual(["docs-gap-3f2a1c9e"]);
    expect(h.err()).toContain("m/x up to $0.50");
  });

  it("needs the model key, and says so before writing anything", async () => {
    const h = harness({ resolveSecrets: () => [] });
    expect(await run(["node", "shakedown", "fix"], h.io, h.deps)).toBe(ExitCode.EnvironmentError);
    expect(h.err()).toContain("not set: OPENROUTER_API_KEY");
    expect(h.calls.fix).toEqual([]);
  });

  it("refuses a bad budget before reading anything", async () => {
    const h = harness();
    expect(await run(["node", "shakedown", "fix", "--budget", "-1"], h.io, h.deps)).toBe(
      ExitCode.UsageOrConfigError,
    );
    expect(h.calls.find).toEqual([]);
  });
});
