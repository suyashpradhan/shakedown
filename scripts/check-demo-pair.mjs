// Release regression for the demo (ADR 0078). Test the installed package and
// this checkout's Action together, without GitHub, Docker or a model provider.
import { strict as assert } from "node:assert";
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { renderComment } from "../action/comment.mjs";

export async function checkDemoPair(project) {
  const installed = createRequire(join(project, "package.json"));
  const entry = installed.resolve("@shakedownhq/shakedown");
  const { workedAround } = await import(pathToFileURL(entry).href);
  const docsUrl = "https://docs.example.test/";
  const url = `${docsUrl}badge.html`;
  const at = (second) => new Date(Date.UTC(2026, 11, 9, 17, 0, second)).toISOString();

  // A small synthetic trace in the order seen on the Badge PR. Both agents
  // passed. Only one needed to disregard the documented prop.
  function replay(prop, text) {
    const body = `<code>Badge</code> takes <code>${prop}</code>`;
    return workedAround({
      docsUrl,
      http: [
        {
          id: "h1",
          startedAt: at(1),
          category: "docs",
          request: { method: "GET", url, headers: {} },
          response: {
            status: 200,
            headers: { "content-type": "text/html" },
            body: { text: body, totalBytes: body.length, truncated: false },
          },
        },
      ],
      trajectory: [
        {
          index: 0,
          at: at(2),
          kind: "shell",
          command: "cat node_modules/shakedown-demo-ui/src/index.js",
        },
        { index: 1, at: at(3), kind: "message", role: "assistant", text },
      ],
    });
  }

  assert.equal(replay("tone", "Both the docs and the code use tone."), undefined);
  const hit = replay(
    "variant",
    "The docs and the package disagree. The docs say variant but Badge uses tone.",
  );
  assert.equal(hit?.page, "/badge.html");
  const runs = [{ runId: "badge", status: "pass" }];
  const body = renderComment({
    result: {
      check: {
        startUrl: docsUrl,
        passRate: 1,
        costUsd: { total: 0 },
        runs,
        tasks: [{ title: "Render a red badge", runs: 1, pass: 1 }],
      },
      analysis: {
        findings: [
          {
            title: hit.quote,
            category: "docs_contradict_code",
            target: { kind: "docs_page", url: new URL(hit.page, docsUrl).href },
            runs,
          },
        ],
      },
      fixes: [
        {
          status: "proposed",
          id: "badge",
          summary: "Use tone",
          change: { kind: "docs_patch", pageUrl: url, diff: "-variant\n+tone" },
        },
      ],
    },
  });
  assert.ok(body.includes("### Docs that contradict the code"));
  assert.ok(body.includes(`[/badge.html](${url})`));
  assert.ok(body.includes("-variant\n+tone"));
}
