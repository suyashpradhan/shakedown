import {
  type DocsPage,
  type Finding,
  FindingSchema,
  type PageMap,
  type RunSummary,
  RunSummarySchema,
} from "@shakedown-dev/schemas";
import { sha256Hex } from "../hash.js";
import type { DocsFixWire, FixTaskContext } from "./fixer.js";

// Fixtures for the fixer: a docs-gap finding on the esim.test developers page,
// the summary of one of its runs, the page map and the task.

export const DEV_URL = "https://esim.test/developers";

export const DEV_PAGE_TEXT = `# Developers

All data is public. No key is needed.

## Endpoints

- \`/api/providers\`: every provider.
- \`/api/countries\`: every country.
`;

export function page(
  url: string,
  markdown: string,
  format: DocsPage["format"] = "markdown",
): DocsPage {
  return { url, title: url.split("/").at(-1) ?? url, format, markdown, hash: sha256Hex(markdown) };
}

export function pageMap(pages: DocsPage[] = [page(DEV_URL, DEV_PAGE_TEXT)]): PageMap {
  return {
    schemaVersion: 1,
    startUrl: DEV_URL,
    readAt: "2026-12-04T11:00:00.000Z",
    discovery: "links",
    pages,
    skipped: [],
    truncated: false,
  };
}

export const RUN = "20261204-120000-price-index-r1-bbbb";

export function finding(overrides: Partial<Finding> = {}): Finding {
  return FindingSchema.parse({
    id: "docs-gap-3f2a1c9e",
    category: "docs_gap",
    target: { kind: "docs_page", url: DEV_URL },
    title: "The docs never give the price index URL.",
    rootCauses: [{ text: "The docs never give the price index URL.", runIds: [RUN] }],
    runs: [
      {
        runId: RUN,
        taskId: "price-index",
        confidence: "high",
        source: "model",
        rootCause: "The docs never give the price index URL.",
        failureStep: 4,
        evidence: ["S4", "P1"],
      },
    ],
    tasks: [{ taskId: "price-index", failedRuns: 1, totalRuns: 3 }],
    confidence: { high: 1, medium: 0, low: 0 },
    costUsd: 0.01,
    ...overrides,
  });
}

export function summary(overrides: Partial<RunSummary> = {}): RunSummary {
  return RunSummarySchema.parse({
    runId: RUN,
    taskId: "price-index",
    model: "openrouter/anthropic/claude-haiku-5.5",
    repeatIndex: 1,
    status: "fail",
    exitReason: "completed",
    durationMs: 30_000,
    costUsd: 0.007,
    counts: {
      steps: 8,
      toolCalls: 3,
      shellCommands: 1,
      failedCommands: 0,
      toolErrors: 1,
      fileEdits: 1,
    },
    checks: {
      total: 3,
      failed: [
        {
          checkId: "fetched-index",
          type: "httpRequestMade",
          kind: "process",
          status: "fail",
          evidence: "no GET to esim.test/price-index.json",
        },
      ],
      onlyProcessFailed: false,
    },
    http: { requests: 2, failed: 1, blocked: 0, failedBeforeFirstHit: null },
    docs: { pagesRead: 1, llmsTxt: false, openApi: false },
    events: [
      { step: 2, kind: "docs_read", text: "GET esim.test/developers" },
      { step: 4, kind: "request_failed", text: "GET esim.test/api/prices → 404" },
    ],
    omittedEvents: 0,
    failure: {
      step: 4,
      rule: "wrong_request",
      why: "GET esim.test/api/prices → 404",
      context: ["[S3] assistant: The prices are probably at /api/prices.", "[S4] tool error: 404"],
    },
    ...overrides,
  });
}

export const PROMPT =
  "Write index.js that prints the three cheapest eSIM plans per GB for Japan, using the public price index.";

export function task(overrides: Partial<FixTaskContext> = {}): FixTaskContext {
  return {
    taskId: "price-index",
    prompt: PROMPT,
    docsPages: [DEV_URL],
    whyDocsNeeded: "The index lives at /price-index.json.",
    solution: {
      schemaVersion: 1,
      taskId: "price-index",
      files: [
        { path: "index.js", content: 'await fetch("https://esim.test/price-index.json");\n' },
      ],
      commands: ["node index.js"],
    },
    ...overrides,
  };
}

/** A good docs patch answer for the fixtures above. */
export function docsWire(overrides: Partial<DocsFixWire> = {}): DocsFixWire {
  return {
    page: "P1",
    summary: "List the price index on the Developers page",
    rationale:
      "Agents guessed /api/prices (R1.S4); the reference solution reads /price-index.json.",
    evidence: ["R1.S4", "P1", "REF"],
    edits: [
      {
        op: "insert_after",
        quote: "- `/api/countries`: every country.",
        text: "\n- `/price-index.json`: price per GB for every plan.",
      },
    ],
    agentsFile: null,
    ...overrides,
  };
}
