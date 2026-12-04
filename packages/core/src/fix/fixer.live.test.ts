import { fileURLToPath } from "node:url";
import { ShakedownConfigSchema } from "@shakedown-dev/schemas";
import { describe, expect, it } from "vitest";
import { LlmGateway } from "../llm-gateway.js";
import { readEnvFile, resolveSecrets } from "../secrets.js";
import { applyEdits } from "./edits.js";
import { createFixer, DEFAULT_FIXER_MODEL } from "./fixer.js";
import {
  DEV_PAGE_TEXT,
  DEV_URL,
  finding,
  page,
  pageMap,
  summary,
  task,
} from "./fixtures.test-helpers.js";

// The real fixer model on two made-up findings: a docs gap on a named page
// (the price index is missing from the endpoint list), and the same gap with
// no page named, so the model picks a page or writes an AGENTS.md. Off by
// default: it costs money (capped at $0.50; it prints what it spent and each
// fix) and needs the OpenRouter key from the environment or the repo's .env.
// No cache.
//
//   SHAKEDOWN_LIVE_TESTS=1 pnpm vitest run packages/core/src/fix/fixer.live.test.ts
//
// Two fixes say nothing about how often fixes help; that's what experiments
// measure. They show the model path works end to end, that its quotes apply,
// and what one fix costs (ADR 0041).

const LIVE = process.env.SHAKEDOWN_LIVE_TESTS === "1";

describe.skipIf(!LIVE)("the fixer against OpenRouter (live)", () => {
  const repoRoot = fileURLToPath(new URL("../../../../", import.meta.url));

  it("patches the named page with facts from the evidence, and chooses where when none is named", async () => {
    const config = ShakedownConfigSchema.parse({
      models: [{ provider: "openrouter", id: DEFAULT_FIXER_MODEL }],
    });
    const [resolved] = resolveSecrets(config, process.env, readEnvFile(repoRoot));
    if (!resolved) throw new Error("no model key resolved");
    const llm = new LlmGateway({ apiKey: resolved.secret, maxUsd: 0.5 });
    const fix = createFixer({ llm, model: DEFAULT_FIXER_MODEL });
    const docs = pageMap([
      page(DEV_URL, DEV_PAGE_TEXT),
      page("https://esim.test/blog", "# Blog\n\nNews about travel eSIMs.\n"),
    ]);

    const named = await fix({
      finding: finding(),
      summaries: [summary()],
      tasks: [task()],
      pageMap: docs,
    });
    const unlocated = await fix({
      finding: finding({ target: { kind: "unlocated", taskId: "price-index" } }),
      summaries: [summary()],
      tasks: [task()],
      pageMap: docs,
    });
    console.log(`$${llm.spentUsd.toFixed(4)}`, JSON.stringify({ named, unlocated }, null, 2));

    expect(named).toMatchObject({
      status: "proposed",
      change: { kind: "docs_patch", pageUrl: DEV_URL },
    });
    if (named.status !== "proposed" || named.change.kind !== "docs_patch")
      throw new Error("no patch");
    const patched = applyEdits(DEV_PAGE_TEXT, named.change.edits).text ?? "";
    // The URL is in the evidence (the reference solution, the failed check), never on the page.
    expect(patched).toContain("price-index.json");
    expect(unlocated.status).toBe("proposed");
    expect(llm.spentUsd).toBeLessThan(0.5);
  }, 180_000);
});
