import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import {
  type CheckExperiments,
  type CheckSession,
  type HttpExchange,
  SCHEMA_VERSION,
  ShareBundleSchema,
} from "@shakedownhq/schemas";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { exploringRun, manifest, meta, preview } from "../analyze/fixtures.test-helpers.js";
import { writeTaskFolder } from "../generate/prove.js";
import { RunStore } from "../run-store.js";
import { Secret } from "../secrets.js";
import {
  buildShareBundle,
  readShareBundle,
  shareRunIds,
  slimModelExchange,
  writeShareBundle,
} from "./share.js";

const CHECK = "20261205-110000-esim-test-bb22";
const RUN = "20261205-110000-price-index-r0-cccc";
const BASE = "20261205-120000-price-index-base-dddd";
const FIX = "20261205-120000-price-index-fix-eeee";
const KEY = "fake_model_key_for_share_tests_123";
const PLACEHOLDER = "sk-or-v1-shakedownPlaceholder0123456789abcdef01234567";

let out: string;
let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "shakedown-share-"));
  out = join(home, "project", ".shakedown");
  mkdirSync(out, { recursive: true });
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

function check(runIds: string[]): CheckSession {
  return {
    schemaVersion: SCHEMA_VERSION,
    checkId: CHECK,
    startUrl: "https://esim.test/developers",
    startedAt: "2026-12-05T11:00:00.000Z",
    endedAt: "2026-12-05T11:30:00.000Z",
    generationId: "20261205-100000-esim-test-gg11",
    tasksRequested: 1,
    tasksAccepted: 1,
    models: [{ provider: "openrouter", id: "anthropic/claude-haiku-5.5" }],
    repeats: 1,
    judge: false,
    budgetUsd: 5,
    costUsd: { generation: 0.1, agents: 0.02, judge: 0, total: 0.12 },
    runs: runIds.map((runId) => ({
      runId,
      taskId: "price-index",
      model: { provider: "openrouter", id: "anthropic/claude-haiku-5.5" },
      status: "pass",
      docsPagesRead: 1,
    })),
    tasks: [],
    passRate: 1,
    docsPagesRead: 1,
    passedWithoutDocs: 0,
    skippedRuns: 0,
  };
}

const modelCall: HttpExchange = {
  id: "m1",
  startedAt: "2026-12-05T11:00:01.000Z",
  durationMs: 900,
  category: "llm",
  request: {
    method: "POST",
    url: "https://openrouter.ai/api/v1/chat/completions",
    host: "openrouter.ai",
    headers: { authorization: `Bearer ${PLACEHOLDER}`, "x-session-id": "abc" },
    body: preview('{"messages":[{"role":"system","content":"the whole conversation"}]}'),
  },
  response: {
    status: 200,
    headers: { "set-cookie": "id=1" },
    body: preview('{"choices":[]}'),
  },
  secrets: { swapped: ["OPENROUTER_API_KEY"], withheld: [] },
};

function saveCheck(runIds: string[], experiments?: CheckExperiments): void {
  const dir = join(out, "checks", CHECK);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "check.json"), JSON.stringify(check(runIds)));
  if (experiments) writeFileSync(join(dir, "experiments.json"), JSON.stringify(experiments));
  writeTaskFolder(join(dir, "tasks"), {
    manifest: manifest(),
    prompt: "Write index.js that prints the 3 cheapest.\n",
  });
}

/** A run whose agent printed the model key, an email and a local path. */
function saveRun(runId: string): void {
  const run = exploringRun();
  const [first, second, ...rest] = run.steps;
  if (first === undefined || second === undefined) throw new Error("fixture changed");
  const leaky = {
    index: second.index,
    at: second.at,
    kind: "message" as const,
    role: "assistant" as const,
    text: `Using key ${KEY}; mail ops@esim.test; saved to ${home}/project/index.js and ${home}/.npmrc`,
  };
  const steps = [first, leaky, ...rest];
  const writer = new RunStore(out).create({ ...run.meta, runId });
  writer.writeTrajectory(steps);
  writer.writeHttp([...run.http, modelCall].map((h) => `${JSON.stringify(h)}\n`).join(""));
  writer.writeDiff("");
  writer.finish(
    { endedAt: meta().endedAt ?? "", exitReason: "completed" },
    { ...run.verdict, runId },
  );
}

function experiments(): CheckExperiments {
  const arm = (runIds: string[]) => ({ passed: 1, counted: 1, errors: 0, reached: 1, runIds });
  return {
    schemaVersion: SCHEMA_VERSION,
    checkId: CHECK,
    updatedAt: "2026-12-05T12:10:00.000Z",
    experiments: [
      {
        status: "measured",
        experimentId: "20261205-120000-docs-gap-1-patch",
        fixId: "docs-gap-1-patch",
        findingId: "docs-gap-1",
        kind: "docs_patch",
        models: [{ provider: "openrouter", id: "anthropic/claude-haiku-5.5" }],
        repeats: 1,
        sameTasks: true,
        tasks: [{ taskId: "price-index", baseline: arm([BASE]), fix: arm([FIX]) }],
        // The check's own run is also in an arm: it must appear once.
        baseline: arm([BASE, RUN]),
        fix: arm([FIX]),
        lift: null,
        outcome: "inconclusive",
        reliable: false,
        costUsd: 0.01,
        startedAt: "2026-12-05T12:00:00.000Z",
        endedAt: "2026-12-05T12:05:00.000Z",
      },
      {
        status: "skipped",
        fixId: "docs-gap-2-patch",
        findingId: "docs-gap-2",
        kind: "docs_patch",
        reason: "no budget left",
      },
    ],
  };
}

const build = () =>
  buildShareBundle({
    outDir: out,
    checkId: CHECK,
    secrets: [new Secret("OPENROUTER_API_KEY", KEY)],
    homeDir: home,
    projectDir: join(home, "project"),
    now: () => new Date("2026-12-06T10:00:00.000Z"),
  });

describe("shareRunIds", () => {
  it("lists the check's runs, then each measured experiment's, once each", () => {
    saveCheck([RUN], experiments());
    saveRun(RUN);
    expect(build().runs.map((r) => r.runId)).toEqual([RUN]);
    const report = ShareBundleSchema.parse(build()).report;
    expect(shareRunIds(report)).toEqual([RUN, BASE, FIX]);
  });
});

describe("slimModelExchange", () => {
  it("keeps a model call's method, URL, status and timing, and drops bodies and headers", () => {
    expect(slimModelExchange(modelCall)).toEqual({
      id: "m1",
      startedAt: "2026-12-05T11:00:01.000Z",
      durationMs: 900,
      category: "llm",
      request: {
        method: "POST",
        url: "https://openrouter.ai/api/v1/chat/completions",
        host: "openrouter.ai",
        headers: {},
      },
      response: { status: 200, headers: {} },
      secrets: { swapped: ["OPENROUTER_API_KEY"], withheld: [] },
    });
  });

  it("leaves a request to the product as it is", () => {
    const product: HttpExchange = { ...modelCall, category: "target" };
    expect(slimModelExchange(product)).toBe(product);
  });

  it("drops only the response body of a package registry, whatever its category", () => {
    const registry: HttpExchange = {
      ...modelCall,
      category: "target",
      request: {
        method: "GET",
        url: "https://registry.npmjs.org/react",
        host: "registry.npmjs.org",
        headers: {},
      },
      response: {
        status: 200,
        headers: { "content-type": "application/json" },
        body: {
          text: '{"maintainers":[{"email":"someone@example.test"}]}',
          totalBytes: 50,
          truncated: false,
        },
      },
    };
    const slim = slimModelExchange(registry);
    expect(slim.response).toEqual({ status: 200, headers: { "content-type": "application/json" } });
    expect(slim.request).toEqual(registry.request);
    const noBody: HttpExchange = { ...registry, response: { status: 404, headers: {} } };
    expect(slimModelExchange(noBody)).toBe(noBody);
    // A docs page served from an "other" host keeps its body.
    const docs: HttpExchange = {
      ...registry,
      category: "other",
      request: { ...registry.request, url: "http://localhost:4000/badge.html", host: "localhost" },
    };
    expect(slimModelExchange(docs)).toBe(docs);
  });
});

describe("buildShareBundle", () => {
  it("joins the report and every run it links to, and lists the runs it couldn't read", () => {
    saveCheck([RUN], experiments());
    saveRun(RUN);
    saveRun(BASE);
    const bundle = build();
    expect(ShareBundleSchema.parse(bundle)).toEqual(bundle);
    expect(bundle).toMatchObject({
      kind: "shakedown-share",
      createdAt: "2026-12-06T10:00:00.000Z",
      report: { checkId: CHECK },
      omitted: { modelTraffic: true, registryBodies: true, unreadableRuns: [FIX] },
    });
    expect(bundle.runs.map((r) => r.runId)).toEqual([RUN, BASE]);
  });

  it("redacts the key, emails and paths, and slims model calls", () => {
    saveCheck([RUN]);
    saveRun(RUN);
    const bundle = build();
    const text = JSON.stringify(bundle);
    expect(text).not.toContain(KEY);
    expect(text).not.toContain(home);
    expect(text).not.toContain("ops@esim.test");
    expect(text).not.toContain("the whole conversation");
    const said = bundle.runs[0]?.trajectory.find(
      (s) => s.kind === "message" && s.text.startsWith("Using key"),
    );
    expect(said).toMatchObject({
      text: "Using key [secret OPENROUTER_API_KEY]; mail [email]; saved to ./index.js and ~/.npmrc",
    });
    expect(bundle.redaction).toMatchObject({ secret: 1, email: 1, path: 2 });
  });

  it("refuses, writing nothing, if a known key's value is still there after redaction", () => {
    saveCheck([RUN]);
    saveRun(RUN);
    // A key whose value is the redactor's own marker survives it: the check must catch it.
    expect(() =>
      buildShareBundle({ outDir: out, checkId: CHECK, secrets: [new Secret("ODD", "[email]")] }),
    ).toThrow(expect.objectContaining({ code: "INTERNAL", message: expect.stringMatching(/ODD/) }));
  });

  it("names the key when replacing its value breaks a field with a format, writing nothing", () => {
    saveCheck([RUN]);
    saveRun(RUN);
    // An address treated as a secret turns every URL to it into "https://[secret …]/…".
    expect(() =>
      buildShareBundle({
        outDir: out,
        checkId: CHECK,
        secrets: [new Secret("DOCS_HOST", "esim.test")],
      }),
    ).toThrow(
      expect.objectContaining({
        code: "SHARE_FAILED",
        message: expect.stringMatching(
          /^replacing the value of DOCS_HOST broke report\.check\.startUrl/,
        ),
        hint: expect.stringContaining("If DOCS_HOST isn't a secret"),
      }),
    );
  });

  it("refuses a check that isn't there", () => {
    expect(() => build()).toThrow(expect.objectContaining({ code: "INVALID_ARGUMENT" }));
  });
});

describe("writeShareBundle", () => {
  it("writes readable JSON to shares/<checkId>.json, for the owner only, and gives both sizes", () => {
    saveCheck([RUN]);
    saveRun(RUN);
    const bundle = build();
    const written = writeShareBundle(out, bundle);
    expect(written.path).toBe(join(out, "shares", `${CHECK}.json`));
    const text = readFileSync(written.path, "utf8");
    expect(JSON.parse(text)).toEqual(bundle);
    expect(text).toContain('\n  "kind": "shakedown-share"');
    expect(written.bytes).toBe(Buffer.byteLength(text));
    // The upload is these same bytes, compressed.
    expect(written.gzipBytes).toBe(gzipSync(text).length);
    expect(gunzipSync(gzipSync(text)).toString()).toBe(text);
    expect(statSync(written.path).mode & 0o777).toBe(0o600);
  });
});

describe("readShareBundle", () => {
  it("reads back what writeShareBundle wrote", () => {
    saveCheck([RUN]);
    saveRun(RUN);
    const bundle = build();
    expect(readShareBundle(writeShareBundle(out, bundle).path)).toEqual(bundle);
  });

  it("says when there's no file, or it isn't a share bundle, and how to write one", () => {
    const hint = "Write one with: shakedown share --dry-run";
    const missing = join(out, "nope.json");
    expect(() => readShareBundle(missing)).toThrow(
      expect.objectContaining({
        code: "INVALID_ARGUMENT",
        message: `there's no file at ${missing}`,
        hint,
      }),
    );
    const text = join(out, "notes.txt");
    writeFileSync(text, "hello");
    expect(() => readShareBundle(text)).toThrow(
      expect.objectContaining({ message: `${text} isn't a share bundle: it isn't JSON`, hint }),
    );
    const report = join(out, "report.json");
    writeFileSync(report, JSON.stringify({ schemaVersion: 1, checkId: CHECK }));
    expect(() => readShareBundle(report)).toThrow(
      expect.objectContaining({
        code: "INVALID_ARGUMENT",
        message: `${report} isn't a share bundle this version of Shakedown can read`,
      }),
    );
  });
});
