import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type HttpExchange,
  type RunMeta,
  SCHEMA_VERSION,
  ShakedownError,
  type TrajectoryStep,
  type Verdict,
} from "@shakedown-dev/schemas";
import { afterAll, describe, expect, it } from "vitest";
import { newRunId, RUN_FILES, RunStore } from "./run-store.js";
import { Secret } from "./secrets.js";

// Real files in a temporary folder.

const work = mkdtempSync(join(tmpdir(), "shakedown-store-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));
let n = 0;
const freshStore = () => new RunStore(join(work, `out-${n++}`, ".shakedown"));

const HASH = "a".repeat(64);
function meta(runId: string, startedAt = "2026-12-03T12:00:00.000Z"): RunMeta {
  return {
    schemaVersion: SCHEMA_VERSION,
    runId,
    taskId: "current-temperature",
    taskVersion: 1,
    taskHash: HASH,
    agent: { name: "opencode", version: "1.19.6" },
    model: { provider: "openrouter", id: "anthropic/claude-haiku-5.5" },
    repeatIndex: 0,
    configHash: HASH,
    shakedownVersion: "0.0.0",
    startedAt,
  };
}
const verdict = (runId: string): Verdict => ({
  schemaVersion: SCHEMA_VERSION,
  runId,
  status: "pass",
  reasons: ["All 1 checks passed."],
  checks: [
    {
      checkId: "file-written",
      status: "pass",
      evidence: "out.txt exists (3 bytes).",
      durationMs: 4,
    },
  ],
});
const steps: TrajectoryStep[] = [
  { index: 0, at: "2026-12-03T12:00:00.000Z", kind: "message", role: "user", text: "Do it." },
  { index: 1, at: "2026-12-03T12:00:01.000Z", kind: "shell", command: "ls", exitCode: 0 },
];
const record: HttpExchange = {
  id: "x1",
  startedAt: "2026-12-03T12:00:01.000Z",
  durationMs: 12,
  category: "target",
  request: {
    method: "GET",
    url: "https://api.example.test/v1/ping",
    host: "api.example.test",
    headers: {},
  },
  response: { status: 200, headers: {} },
};

describe("newRunId", () => {
  it("is path-safe, starts with the time so ids sort by it, and is unique", () => {
    const at = new Date("2026-12-03T17:45:12.345Z");
    const id = newRunId("current-temperature", 2, at);
    expect(id).toMatch(/^20261203-174512-current-temperature-r2-[0-9a-f]{4}$/);
    expect(newRunId("current-temperature", 2, at)).not.toBe(id);
    // The longest task id still fits the run id's limit.
    expect(newRunId("a".repeat(64), 999).length).toBeLessThanOrEqual(128);
  });
});

describe("writing a run", () => {
  it("creates a private folder with meta.json, and ignores itself in git", () => {
    const store = freshStore();
    const writer = store.create(meta("run-a"));
    expect(statSync(writer.dir).mode & 0o777).toBe(0o700);
    expect(statSync(writer.path(RUN_FILES.meta)).mode & 0o777).toBe(0o600);
    expect(readFileSync(join(store.root, ".gitignore"), "utf8")).toMatch(/^\*$/m);
    expect(store.read("run-a")).toEqual({ meta: meta("run-a") });
  });

  it("writes every file so it reads back the same, leaving no temporary files", () => {
    const store = freshStore();
    const writer = store.create(meta("run-b"));
    writer.writeTrajectory(steps);
    writer.writeAgentRaw('{"type":"text"}\n');
    writer.writeHttp(`${JSON.stringify(record)}\n`);
    writer.writeDiff("diff --git a/out.txt b/out.txt\n");
    writer.finish(
      { endedAt: "2026-12-03T12:01:00.000Z", exitReason: "completed" },
      verdict("run-b"),
    );

    expect(store.read("run-b")).toEqual({
      meta: { ...meta("run-b"), endedAt: "2026-12-03T12:01:00.000Z", exitReason: "completed" },
      verdict: verdict("run-b"),
    });
    expect(store.readTrajectory("run-b")).toEqual(steps);
    expect(store.readHttp("run-b")).toEqual([record]);
    expect(readdirSync(writer.dir).sort()).toEqual(Object.values(RUN_FILES).sort());
  });

  it("refuses a second run with the same id, and ids that aren't path-safe", () => {
    const store = freshStore();
    store.create(meta("run-c"));
    expect(() => store.create(meta("run-c"))).toThrow(/already exists/);
    expect(() => store.runDir("../../etc")).toThrow(ShakedownError);
    expect(() => store.create(meta("../escape"))).toThrow();
  });

  it("refuses a trajectory with gaps, and HTTP records that don't match the schema", () => {
    const writer = freshStore().create(meta("run-d"));
    expect(() => writer.writeTrajectory([{ ...steps[0], index: 1 } as TrajectoryStep])).toThrow(
      /has index 1/,
    );
    expect(() => writer.writeHttp(`${JSON.stringify({ id: "x" })}\n`)).toThrow(/doesn't match/);
    expect(existsSync(writer.path(RUN_FILES.trajectory))).toBe(false);
    expect(existsSync(writer.path(RUN_FILES.http))).toBe(false);
  });

  it("refuses a verdict for another run", () => {
    const writer = freshStore().create(meta("run-e"));
    expect(() =>
      writer.finish(
        { endedAt: "2026-12-03T12:01:00.000Z", exitReason: "completed" },
        verdict("other"),
      ),
    ).toThrow(/verdict for other/);
  });
});

describe("the secret guard", () => {
  const REAL = "sk_test_realValueThatMustNeverBeWritten0042";
  const secrets = [new Secret("STRIPE_SECRET_KEY", REAL)];

  it("refuses to write a file containing a secret's value, naming the key, not the value", () => {
    const writer = freshStore().create(meta("run-s"), secrets);
    const error = (() => {
      try {
        writer.writeAgentRaw(`{"text":"my key is ${REAL}"}\n`);
      } catch (e) {
        return e;
      }
    })();
    expect(error).toBeInstanceOf(ShakedownError);
    expect(String((error as Error).message)).toContain("STRIPE_SECRET_KEY");
    expect(String((error as Error).message)).not.toContain(REAL);
    expect(existsSync(writer.path(RUN_FILES.agentRaw))).toBe(false);
  });

  it("checks every kind of file, and leaves the previous version in place", () => {
    const writer = freshStore().create(meta("run-t"), secrets);
    writer.writeTrajectory(steps);
    const before = readFileSync(writer.path(RUN_FILES.trajectory), "utf8");
    const leaky: TrajectoryStep[] = [{ ...steps[0], text: REAL } as TrajectoryStep];
    expect(() => writer.writeTrajectory(leaky)).toThrow(/STRIPE_SECRET_KEY/);
    expect(() => writer.writeHttp(`${JSON.stringify({ ...record, id: REAL })}\n`)).toThrow(
      /STRIPE_SECRET_KEY/,
    );
    expect(() => writer.writeDiff(`+const key = "${REAL}";\n`)).toThrow(/STRIPE_SECRET_KEY/);
    expect(readFileSync(writer.path(RUN_FILES.trajectory), "utf8")).toBe(before);
    for (const file of readdirSync(writer.dir)) {
      expect(readFileSync(join(writer.dir, file), "utf8")).not.toContain(REAL);
    }
  });
});

describe("reading runs", () => {
  it("lists runs oldest first, with their verdicts once they finish", () => {
    const store = freshStore();
    store.create(meta("run-late", "2026-12-03T13:00:00.000Z"));
    const early = store.create(meta("run-early", "2026-12-03T11:00:00.000Z"));
    early.finish(
      { endedAt: "2026-12-03T11:05:00.000Z", exitReason: "completed" },
      verdict("run-early"),
    );
    expect(store.list().map((r) => [r.runId, r.verdict?.status])).toEqual([
      ["run-early", "pass"],
      ["run-late", undefined],
    ]);
    expect(freshStore().list()).toEqual([]);
  });

  it("refuses a file from a newer Shakedown, saying to upgrade", () => {
    const store = freshStore();
    const writer = store.create(meta("run-new"));
    writeFileSync(
      writer.path(RUN_FILES.meta),
      JSON.stringify({ ...meta("run-new"), schemaVersion: SCHEMA_VERSION + 1 }),
    );
    expect(() => store.read("run-new")).toThrow(
      expect.objectContaining({
        code: "RUN_UNREADABLE",
        message: expect.stringContaining(`schema version ${SCHEMA_VERSION + 1}`),
        hint: "Upgrade Shakedown to read this run.",
      }),
    );
  });

  it("lists a damaged run with its problem instead of failing the whole listing", () => {
    const store = freshStore();
    store.create(meta("run-ok"));
    const broken = store.create(meta("run-broken"));
    writeFileSync(broken.path(RUN_FILES.meta), "{ half a file");
    // What a crash mid-write leaves: a temporary file, which listing ignores.
    writeFileSync(join(store.runsDir, "meta.json.123-abcd.tmp"), "{");
    const listing = store.list();
    expect(listing.map((r) => r.runId).sort()).toEqual(["run-broken", "run-ok"]);
    expect(listing.find((r) => r.runId === "run-broken")).toMatchObject({
      problem: expect.stringContaining("not valid JSON"),
    });
    expect(() => store.read("run-broken")).toThrow(
      expect.objectContaining({ code: "RUN_UNREADABLE" }),
    );
  });

  it("reports a missing trajectory as unreadable, and missing HTTP records as none", () => {
    const store = freshStore();
    store.create(meta("run-empty"));
    expect(() => store.readTrajectory("run-empty")).toThrow(/missing/);
    expect(store.readHttp("run-empty")).toEqual([]);
  });
});
