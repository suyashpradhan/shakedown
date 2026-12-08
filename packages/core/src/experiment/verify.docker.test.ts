import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DOCKER_LABEL_PREFIX } from "@shakedownhq/runner";
import {
  type CheckSession,
  type FixRecord,
  SCHEMA_VERSION,
  ShakedownConfigSchema,
} from "@shakedownhq/schemas";
import { afterAll, describe, expect, it } from "vitest";
import { manifest } from "../analyze/fixtures.test-helpers.js";
import type { LoadedConfig } from "../config.js";
import { DEV_PAGE_TEXT, DEV_URL, finding, pageMap } from "../fix/fixtures.test-helpers.js";
import { writeTaskFolder } from "../generate/prove.js";
import { sha256Hex } from "../hash.js";
import { type AgentRunner, runAll } from "../orchestrator.js";
import { Secret } from "../secrets.js";
import { verifyCheck } from "./verify.js";

// An experiment end to end against real Docker, offline: the real proxy serves
// the docs page in both arms, and a scripted agent writes index.js from
// whatever page it was served. esim.test doesn't exist, so only the proxy can
// answer. The fix adds the price index to the page, so only the fix arm's
// agent can pass, and "reached" comes from the proxy's own recording.

const work = mkdtempSync(join(tmpdir(), "shakedown-verify-docker-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

const GENERATION = "20261204-110000-esim-test-gg11";
const CHECK = "20261204-120000-esim-test-cc11";
const QUOTE = "- `/api/countries`: every country.";

/** Reads the docs page, and writes index.js only if the page names the price index. */
const readsTheDocs: AgentRunner = async (sandbox) => {
  await sandbox.exec(
    [
      "sh",
      "-c",
      "curl -s https://esim.test/developers > page.md; grep -q price-index.json page.md && echo 'console.log(\"Japan: $1.20/GB\")' > index.js; true",
    ],
    { timeoutMs: 30_000 },
  );
  return {
    agent: { name: "opencode", version: "scripted" },
    exitReason: "completed",
    steps: [{ index: 0, at: new Date().toISOString(), kind: "message", role: "user", text: "Go." }],
    usage: { inputTokens: 1, outputTokens: 1, costUsd: 0.001, modelCalls: 1 },
    errors: [],
    rawEvents: "",
  };
};

describe("verifyCheck against real Docker", () => {
  it("serves each arm its version of the page through the real proxy and measures the lift", async () => {
    const checkDir = join(work, "checks", CHECK);
    mkdirSync(join(work, "generated", GENERATION), { recursive: true });
    writeFileSync(join(work, "generated", GENERATION, "pages.json"), JSON.stringify(pageMap()));
    writeTaskFolder(join(checkDir, "tasks"), {
      manifest: manifest([
        { id: "wrote-index", description: "index.js exists", type: "fileExists", path: "index.js" },
      ]),
      prompt: "Write index.js that prints the cheapest plan per GB.\n",
    });
    const loaded: LoadedConfig = {
      path: join(work, "shakedown.config.ts"),
      config: ShakedownConfigSchema.parse({ models: [{ provider: "openrouter", id: "m/x" }] }),
      paths: { tasksDir: join(work, "tasks"), outDir: work },
      hash: "c".repeat(64),
    };
    const fix: FixRecord = {
      status: "proposed",
      id: "docs-gap-3f2a1c9e-patch",
      findingId: "docs-gap-3f2a1c9e",
      change: {
        kind: "docs_patch",
        pageUrl: DEV_URL,
        pageHash: sha256Hex(DEV_PAGE_TEXT),
        edits: [
          { op: "insert_after", quote: QUOTE, text: "\n- `/price-index.json`: price per GB." },
        ],
        diff: "@@ …",
      },
      verifiable: true,
      summary: "List the price index",
      rationale: "…",
      evidence: ["R1.S4"],
      unknownCitations: [],
      model: "test/fixer",
      costUsd: 0,
      cached: false,
      attempts: 1,
    };
    const check = {
      checkId: CHECK,
      generationId: GENERATION,
      models: [{ provider: "openrouter", id: "anthropic/claude-haiku-5.5" }],
    } as CheckSession;

    const { records } = await verifyCheck({
      outDir: work,
      checkDir,
      check,
      analysis: {
        schemaVersion: SCHEMA_VERSION,
        checkId: CHECK,
        analyzedAt: "2026-12-04T13:00:00.000Z",
        classifierModel: "test",
        docsShown: true,
        costUsd: 0,
        summaries: [],
        classifications: [],
        findings: [finding()],
        unreadable: [],
      },
      fixes: {
        schemaVersion: SCHEMA_VERSION,
        checkId: CHECK,
        updatedAt: "2026-12-04T13:10:00.000Z",
        fixes: [fix],
      },
      loaded,
      secrets: [
        {
          secret: new Secret("OPENROUTER_API_KEY", "sk-or-v1-test_0001"),
          hosts: ["openrouter.ai"],
          methods: "any" as const,
        },
      ],
      budgetUsd: 1,
      repeats: 2,
      concurrency: 2,
      labels: { [`${DOCKER_LABEL_PREFIX}.test`]: `verify-${process.pid}` },
      runAll: (options) => runAll({ ...options, agent: readsTheDocs }),
    });

    expect(records).toMatchObject([
      {
        status: "measured",
        baseline: { passed: 0, counted: 2, reached: 2 },
        fix: { passed: 2, counted: 2, reached: 2 },
        outcome: "improved",
      },
    ]);
  }, 300_000);
});
