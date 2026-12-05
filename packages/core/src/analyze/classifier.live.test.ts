import { fileURLToPath } from "node:url";
import { type PageMap, ShakedownConfigSchema } from "@shakedown-dev/schemas";
import { describe, expect, it } from "vitest";
import { LlmGateway } from "../llm-gateway.js";
import { readEnvFile, resolveSecrets } from "../secrets.js";
import { type ClassifyInput, createClassifier, DEFAULT_CLASSIFIER_MODEL } from "./classifier.js";
import {
  fetchCall,
  manifest,
  meta,
  preview,
  type Run,
  request,
  trajectory,
  verdict,
} from "./fixtures.test-helpers.js";
import { summarizeRun } from "./summary.js";

// The real classifier model on two made-up failures that no rule claims: one
// where the docs never give the URL the agent needed, and one where they do
// and the agent never opened them. Off by default: it costs money (capped at
// $0.50; it prints what it spent and the prompt sizes) and needs the
// OpenRouter key from the environment or the repo's .env. No cache.
//
//   SHAKEDOWN_LIVE_TESTS=1 pnpm vitest run packages/core/src/analyze/classifier.live.test.ts
//
// Two runs say nothing about accuracy across real failures; they show the
// model path works end to end and what one call costs (ADR 0038).

const LIVE = process.env.SHAKEDOWN_LIVE_TESTS === "1";

const PROMPT =
  "Using the docs at https://esim.test/developers, write index.js that fetches eSIM prices and prints the three cheapest countries per GB, one per line, as `Country: $0.00/GB`.";

const docsPage = (markdown: string): PageMap => ({
  schemaVersion: 1,
  startUrl: "https://esim.test/developers",
  readAt: "2026-12-04T11:00:00.000Z",
  discovery: "links",
  pages: [
    {
      url: "https://esim.test/developers",
      title: "Developers",
      format: "markdown",
      markdown,
      hash: "c".repeat(64),
    },
  ],
  skipped: [],
  truncated: false,
});

/** Guesses two URLs, writes code against the second, and it fails. */
function guessingRun(readDocs: boolean): Run {
  const steps = trajectory(
    { t: 0, kind: "message", role: "user", text: PROMPT },
    ...(readDocs
      ? [
          fetchCall(1, "https://esim.test/developers"),
          {
            t: 1.5,
            kind: "tool_result" as const,
            callId: "https://esim.test/developers",
            output: preview("Developers ..."),
            isError: false,
          },
        ]
      : [
          {
            t: 1,
            kind: "message" as const,
            role: "assistant" as const,
            text: "I'll guess the usual REST path.",
          },
        ]),
    fetchCall(2, "https://esim.test/api/prices"),
    {
      t: 2.5,
      kind: "tool_result",
      callId: "https://esim.test/api/prices",
      output: preview("404"),
      isError: true,
    },
    fetchCall(3, "https://esim.test/api/v1/prices"),
    {
      t: 3.5,
      kind: "tool_result",
      callId: "https://esim.test/api/v1/prices",
      output: preview("404"),
      isError: true,
    },
    { t: 5, kind: "file_edit", path: "index.js", operation: "create" },
    {
      t: 6,
      kind: "shell",
      command: "node index.js",
      exitCode: 1,
      output: preview("Error: request to https://esim.test/api/v1/prices failed: 404"),
    },
    {
      t: 7,
      kind: "message",
      role: "assistant",
      text: "The prices endpoint returns 404; I couldn't finish.",
    },
  );
  const http = [
    ...(readDocs ? [request("d", 1.1, "https://esim.test/developers")] : []),
    request("a", 2.1, "https://esim.test/api/prices", 404),
    request("b", 3.1, "https://esim.test/api/v1/prices", 404),
    request("c", 6.1, "https://esim.test/api/v1/prices", 404),
  ];
  return {
    meta: meta(),
    verdict: verdict(["prints-price", "fetched-index"]),
    manifest: { ...manifest(), docsPages: ["https://esim.test/developers"] },
    steps,
    http,
  };
}

function input(run: Run, pageMap: PageMap): ClassifyInput {
  return { ...run, summary: summarizeRun(run), prompt: PROMPT, pageMap };
}

describe.skipIf(!LIVE)("the classifier against OpenRouter (live)", () => {
  const repoRoot = fileURLToPath(new URL("../../../../", import.meta.url));

  it("tells a docs gap from an agent that never read the docs", async () => {
    const config = ShakedownConfigSchema.parse({
      models: [{ provider: "openrouter", id: DEFAULT_CLASSIFIER_MODEL }],
    });
    const [resolved] = resolveSecrets(config, process.env, readEnvFile(repoRoot));
    if (!resolved) throw new Error("no model key resolved");
    const llm = new LlmGateway({ apiKey: resolved.secret, maxUsd: 0.5 });
    const classify = createClassifier({ llm, model: DEFAULT_CLASSIFIER_MODEL });

    const vague = docsPage(
      "# Developers\n\nWe publish an open dataset of eSIM prices per GB for every country, updated daily. It's free to use in your apps.",
    );
    const clear = docsPage(
      "# Developers\n\n## Price index\n\n`GET https://esim.test/price-index.json` returns `{ items: [{ country, pricePerGb }] }`, prices in USD. No key needed.",
    );
    const gap = await classify(input(guessingRun(true), vague));
    const ignored = await classify(input(guessingRun(false), clear));
    console.log(`$${llm.spentUsd.toFixed(4)}`, JSON.stringify({ gap, ignored }, null, 2));

    if (gap.status !== "classified" || ignored.status !== "classified") throw new Error("skipped");
    // The failing request came from `node index.js`, not the earlier fetch of the same URL.
    expect(gap).toMatchObject({ source: "model", category: "docs_gap", failureStep: 8 });
    expect(gap.docsPage).toBe("https://esim.test/developers");
    expect(ignored).toMatchObject({
      source: "model",
      category: "agent_limitation",
      failureStep: 7,
    });
    expect(llm.spentUsd).toBeLessThan(0.5);
  }, 180_000);
});
