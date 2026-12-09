import type { HttpExchange, TrajectoryStep } from "@shakedownhq/schemas";
import { describe, expect, it } from "vitest";
import { workedAround } from "./worked-around.js";

// Built from the 9.4 demo runs (ADR 0078): the Badge docs say `variant`, the
// installed library reads `tone`.

const DOCS = "http://localhost:4000/";
const at = (s: number) => new Date(Date.UTC(2026, 11, 9, 17, 0, s)).toISOString();

let index = 0;
function step<K extends TrajectoryStep["kind"]>(
  second: number,
  s: Omit<Extract<TrajectoryStep, { kind: K }>, "index" | "at">,
): TrajectoryStep {
  return { index: index++, at: at(second), ...s } as unknown as TrajectoryStep;
}
const say = (second: number, text: string) =>
  step<"message">(second, { kind: "message", role: "assistant", text });
const shell = (second: number, command: string) =>
  step<"shell">(second, { kind: "shell", command });

function page(second: number, path: string, text: string): HttpExchange {
  return {
    id: `h${second}`,
    startedAt: at(second),
    durationMs: 5,
    category: "docs",
    request: { method: "GET", url: `http://localhost:4000${path}`, headers: {} },
    response: {
      status: 200,
      headers: { "content-type": "text/html" },
      body: { text, totalBytes: text.length, truncated: false },
    },
  } as unknown as HttpExchange;
}

const BADGE = page(
  2,
  "/badge.html",
  "<code>Badge</code> takes <code>variant</code> and renders <code>data-variant</code>",
);
const BUTTON = page(
  3,
  "/button.html",
  "<code>Button</code> takes <code>variant</code>. Pair it with a Badge.",
);
const QUOTE =
  "The docs and the installed package disagree: the docs say `Badge` takes `variant` and renders `data-variant`, but the shipped `src/index.js` uses `tone`.";

function run(steps: (() => TrajectoryStep)[], http: HttpExchange[] = [BADGE, BUTTON]) {
  index = 0;
  return workedAround({ trajectory: steps.map((s) => s()), http, docsUrl: DOCS });
}

describe("workedAround", () => {
  it("flags a docs read, then a package-source read, then the agent saying they differ", () => {
    const found = run([
      () => shell(1, "curl -s http://localhost:4000/badge.html"),
      () => shell(5, "cat node_modules/shakedown-demo-ui/src/index.js"),
      () => say(6, `${QUOTE} I'll follow the code.`),
    ]);
    expect(found).toEqual({
      quote: QUOTE,
      sourceFile: "node_modules/shakedown-demo-ui/src/index.js",
      page: "/badge.html",
      stepIndex: 2,
    });
  });

  it("counts unpacking the package archive as reading its source", () => {
    const found = run([
      () => shell(5, "cd /tmp/pkg && tar -xzf pkg.tgz && cat package/src/index.js"),
      () => say(6, QUOTE),
    ]);
    expect(found?.sourceFile).toBe("pkg.tgz");
  });

  it("counts a file tool that reads installed source", () => {
    const found = run([
      () =>
        step<"tool_call">(5, {
          kind: "tool_call",
          callId: "c1",
          tool: "read",
          input: { filePath: "/workspace/node_modules/shakedown-demo-ui/src/index.js" },
        }),
      () => say(6, QUOTE),
    ]);
    expect(found?.sourceFile).toBe("node_modules/shakedown-demo-ui/src/index.js");
  });

  it("needs a source read: a failed run guessing the docs are wrong isn't flagged", () => {
    expect(
      run([
        () => shell(5, "curl -s http://localhost:4000/api/departures"),
        () => say(6, "The documentation may be out of date, or the endpoint URL is wrong."),
      ]),
    ).toBeUndefined();
  });

  it("needs the statement after the source read, not before", () => {
    expect(
      run([
        () => say(4, QUOTE),
        () => shell(5, "cat node_modules/shakedown-demo-ui/src/index.js"),
        () => say(6, "Done: the badge renders."),
      ]),
    ).toBeUndefined();
  });

  it("needs a docs page read before the source read", () => {
    const late = page(9, "/badge.html", "Badge takes variant");
    expect(
      run(
        [() => shell(5, "cat node_modules/shakedown-demo-ui/src/index.js"), () => say(10, QUOTE)],
        [late],
      ),
    ).toBeUndefined();
  });

  it("only takes the agent's own words, from its messages or reasoning", () => {
    expect(
      run([
        () => shell(5, "cat node_modules/shakedown-demo-ui/src/index.js"),
        () => step<"message">(6, { kind: "message", role: "user", text: QUOTE }),
      ]),
    ).toBeUndefined();
    expect(
      run([
        () => shell(5, "cat node_modules/shakedown-demo-ui/src/index.js"),
        () => step<"reasoning">(6, { kind: "reasoning", text: QUOTE }),
      ])?.quote,
    ).toBe(QUOTE);
  });

  it("doesn't count installing, or listing node_modules/.bin, as reading source", () => {
    for (const command of [
      "npm install http://localhost:4000/shakedown-demo-ui-1.0.0.tgz",
      "ls node_modules/.bin",
      "rm -rf node_modules/shakedown-demo-ui",
    ]) {
      expect(run([() => shell(5, command), () => say(6, QUOTE)]), command).toBeUndefined();
    }
  });

  it("finds the page from the names after the statement, and the page's own name", () => {
    // Both pages have `variant`; only one is the Badge's page.
    const found = run([
      () => shell(5, "cat node_modules/shakedown-demo-ui/src/index.js"),
      () =>
        say(
          6,
          "The package source differs from its docs in one important way. The docs say `Badge` takes `variant`, but the code reads `tone`.",
        ),
    ]);
    expect(found?.quote).toBe(
      "The package source differs from its docs in one important way. The docs say `Badge` takes `variant`, but the code reads `tone`.",
    );
    expect(found?.page).toBe("/badge.html");
  });

  it("falls back to the last page read when the agent names nothing", () => {
    const found = run([
      () => shell(5, "cat node_modules/shakedown-demo-ui/src/index.js"),
      () => say(6, "The source is different from the docs, so I followed the source."),
    ]);
    expect(found?.page).toBe("/button.html");
  });

  it("cuts a long sentence to 300 characters", () => {
    const found = run([
      () => shell(5, "cat node_modules/shakedown-demo-ui/src/index.js"),
      () => say(6, `The docs disagree with the code ${"and so on ".repeat(60)}.`),
    ]);
    expect(found?.quote.length).toBe(300);
    expect(found?.quote.endsWith("…")).toBe(true);
  });

  it("keeps the start of what the source read printed, for the fixer", () => {
    const read = () =>
      step<"shell">(5, {
        kind: "shell",
        command: "cat node_modules/shakedown-demo-ui/src/index.js",
        output: {
          text: `export function Badge({ tone }) {}\n${"x".repeat(2000)}`,
          totalBytes: 2040,
          truncated: false,
        },
      });
    const found = run([read, () => say(6, QUOTE)]);
    expect(found?.sourceExcerpt?.startsWith("export function Badge({ tone })")).toBe(true);
    expect(found?.sourceExcerpt?.length).toBe(1500);
    expect(
      run([() => shell(5, "cat node_modules/x/index.js"), () => say(6, QUOTE)])?.sourceExcerpt,
    ).toBeUndefined();
  });

  it("carries a sentence that only announces the difference into the list that names it", () => {
    const found = run([
      () => shell(5, "cat node_modules/shakedown-demo-ui/src/index.js"),
      () =>
        say(
          6,
          "I found two things in the source that differ from the docs:\n- `Badge` takes a `tone` prop, not `variant`.\n- It renders `data-tone`.",
        ),
    ]);
    expect(found?.quote).toBe(
      "I found two things in the source that differ from the docs: - `Badge` takes a `tone` prop, not `variant`.",
    );
  });

  it("keeps the bare sentence when no names follow within 300 characters", () => {
    const found = run([
      () => shell(5, "cat node_modules/shakedown-demo-ui/src/index.js"),
      () =>
        say(6, `The source differs from the docs. ${"It is fine. ".repeat(40)}It reads \`tone\`.`),
    ]);
    expect(found?.quote).toBe("The source differs from the docs.");
  });
});
