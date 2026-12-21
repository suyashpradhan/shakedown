import { execFile, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parse } from "yaml";

// The GitHub Action (ADR 0076): its comment, its pass/fail rule, and its
// talk with GitHub's API, against a stand-in API on this machine.

const ACTION = fileURLToPath(new URL("../../../action/", import.meta.url));
const SCRIPT = join(ACTION, "comment.mjs");

interface Snapshot {
  score: number | null;
  passRate: number;
  sha?: string;
}
interface CommentModule {
  MARKER: string;
  renderComment(input: {
    result: unknown;
    sha?: string;
    baseline?: Snapshot;
    previous?: Snapshot;
    runUrl?: string;
    failure?: string;
  }): string;
  readSaved(body: string | undefined): Snapshot | undefined;
  snapshot(result: unknown, sha?: string): Snapshot;
  failureReason(input: {
    score: number | null;
    baseline?: Snapshot;
    failBelow?: number;
    failOnDrop?: number;
  }): string | undefined;
}

let mod: CommentModule;
beforeAll(async () => {
  mod = (await import(SCRIPT)) as CommentModule;
});

const PAGE = "https://docs.example.test/components/button";

function result(score: number | null, passRate = 0.5) {
  return {
    schemaVersion: 1,
    command: "check",
    ok: true,
    path: "/w/.shakedown/checks/c1/check.json",
    check: {
      startUrl: "https://pr-3.preview.example.test/",
      passRate,
      costUsd: { total: 0.4213 },
      runs: [{}, {}, {}, {}],
      tasks: [
        { title: "Render a <Button>", runs: 2, pass: 2 },
        { title: "Theme a button", runs: 2, pass: 0 },
      ],
    },
    analysis: {
      score: score === null ? null : { value: score },
      findings: [
        {
          title: "The theming example imports a removed export",
          category: "stale_example",
          target: { kind: "docs_page", url: PAGE },
          runs: [{}, {}],
        },
      ],
    },
    fixes: [
      {
        status: "proposed",
        id: "stale-example-1-patch",
        summary: "Import createTheme from the package root",
        change: {
          kind: "docs_patch",
          pageUrl: PAGE,
          diff: "-import { createTheme } from 'ui/old'\n+import { createTheme } from 'ui'",
        },
      },
      { status: "not_fixable", findingId: "x" },
    ],
    experiments: [
      {
        status: "measured",
        fixId: "stale-example-1-patch",
        outcome: "improved",
        lift: { baselineRate: 0, fixRate: 1, lift: 1, low: 0.51, high: 1 },
      },
    ],
  };
}

describe("the pull request comment", () => {
  it("leads with the score and its change from the base branch, then findings and tested fixes", () => {
    const body = mod.renderComment({
      result: result(50),
      sha: "abcdef1234567",
      baseline: { score: 90, passRate: 1 },
      runUrl: "https://github.com/o/r/actions/runs/1",
    });
    expect(body.startsWith(mod.MARKER)).toBe(true);
    expect(body).toContain("## Shakedown score: 50 / 100 (▼ -40 vs base branch)");
    expect(body).toContain("| This commit (`abcdef1`) | 50 | 50% |");
    expect(body).toContain("| Base branch | 90 | 100% |");
    expect(body).toContain("| Render a &lt;Button&gt; | 2 of 2 |");
    expect(body).toContain(
      `1. **The theming example imports a removed export** · stale example on [/components/button](${PAGE}) · 2 runs`,
    );
    expect(body).toContain("- **Import createTheme from the package root**");
    expect(body).toContain(
      "0% → 100% of runs passed (+100 points, 95% interval +51 to +100): ✅ improved",
    );
    expect(body).toContain("```diff\n-import { createTheme } from 'ui/old'");
    expect(body).toContain("[workflow run and full report](https://github.com/o/r/actions/runs/1)");
    expect(body).toContain("cost $0.42");
    // A fix the fixer couldn't write isn't listed as a suggestion.
    expect(body.match(/^- \*\*/gm)).toHaveLength(1);
  });

  it("says when a fix's experiment counted only passes that didn't work around the docs", () => {
    const r = result(75, 1);
    (r.experiments[0] as Record<string, unknown>).measure = "pass_without_workaround";
    expect(mod.renderComment({ result: r })).toContain(
      "0% → 100% of runs passed without working around the docs (+100 points",
    );
  });

  it("puts passes that worked around wrong docs in their own section, first (ADR 0078)", () => {
    const r = result(75, 1);
    r.analysis.findings.unshift({
      title: "The docs and the installed package disagree: the docs say `variant`.",
      category: "docs_contradict_code",
      target: { kind: "docs_page", url: "https://pr-3.preview.example.test/badge.html" },
      runs: [{}, {}, {}],
    });
    const body = mod.renderComment({ result: r });
    const contradicted = body.indexOf("### Docs that contradict the code");
    const failed = body.indexOf("### Why agents failed");
    expect(contradicted).toBeGreaterThan(-1);
    expect(failed).toBeGreaterThan(contradicted);
    expect(body).toContain("Agents passed by reading the library's code");
    expect(body).toContain(
      "1. **The docs and the installed package disagree: the docs say `variant`.** · docs contradict code on [/badge.html](https://pr-3.preview.example.test/badge.html) · 3 runs",
    );
    // Numbered on its own: the failures list starts at 1 again.
    expect(body).toContain("1. **The theming example imports a removed export**");
  });

  it("lists tasks the docs couldn't support, with the API's refusal (ADR 0079)", () => {
    const r = result(75, 1);
    Object.assign(r.check, {
      unproved: [
        {
          taskId: "pay-an-order",
          title: "Pay an <Order>",
          docsPages: ["https://pr-3.preview.example.test/payments"],
          refused: {
            method: "POST",
            endpoint: "/api/v1/payments",
            status: 422,
            code: "invalid_amount",
            message: "amount must be in cents",
          },
        },
        { title: "Refund", docsPages: [] },
      ],
    });
    const body = mod.renderComment({ result: r });
    expect(body).toContain("### Tasks the docs couldn't support");
    expect(body).toContain(
      '- **Pay an &lt;Order&gt;** · `/payments`: `POST /api/v1/payments` → 422 invalid_amount: "amount must be in cents"',
    );
    expect(body).toContain("- **Refund**: its solution failed");
    expect(body.indexOf("### Tasks the docs couldn't support")).toBeLessThan(
      body.indexOf("### Why agents failed"),
    );
    expect(mod.renderComment({ result: result(75, 1) })).not.toContain("couldn't support");
  });

  it("puts findings whose runs all passed after an API error in their own section (ADR 0079)", () => {
    const r = result(75, 1);
    Object.assign(r.check, {
      runs: [
        { runId: "r0", status: "pass" },
        { runId: "r1", status: "pass" },
        { runId: "r2", status: "fail" },
      ],
    });
    r.analysis.findings.unshift(
      {
        title: "PUT /orders/{id} needs If-Match",
        category: "docs_gap",
        target: { kind: "docs_page", url: PAGE },
        runs: [{ runId: "r0" }, { runId: "r1" }],
      } as never,
      {
        title: "Mixed",
        category: "docs_gap",
        target: { kind: "docs_page", url: PAGE },
        runs: [{ runId: "r1" }, { runId: "r2" }],
      } as never,
    );
    (r.experiments[0] as Record<string, unknown>).measure = "pass_without_recovered_error";
    const body = mod.renderComment({ result: r });
    const recovered = body.indexOf("### Errors agents had to recover from");
    const failed = body.indexOf("### Why agents failed");
    expect(recovered).toBeGreaterThan(-1);
    expect(failed).toBeGreaterThan(recovered);
    expect(body.slice(recovered, failed)).toContain("PUT /orders/{id} needs If-Match");
    expect(body.slice(recovered, failed)).not.toContain("Mixed");
    expect(body.slice(failed)).toContain("Mixed");
    expect(body).toContain("of runs passed without hitting the API's error first");
  });

  it("says when there's no base branch result yet, and shows the previous commit when there is one", () => {
    const body = mod.renderComment({
      result: result(70),
      previous: { score: 50, passRate: 0.5, sha: "1111111aaaa" },
    });
    expect(body).toContain("## Shakedown score: 70 / 100\n");
    expect(body).toContain("No result from the base branch yet");
    expect(body).toContain("| Previous commit (`1111111`) | 50 | 50% |");
  });

  it("saves this commit's numbers in the comment, so the next commit can compare", () => {
    const body = mod.renderComment({ result: result(64, 0.75), sha: "f00d" });
    expect(mod.readSaved(body)).toEqual({ score: 64, passRate: 0.75, sha: "f00d" });
    expect(mod.readSaved("a comment someone else wrote")).toBeUndefined();
    expect(mod.readSaved(`${mod.MARKER}\n<!-- shakedown-action:data {broken -->`)).toBeUndefined();
  });

  it("lists tasks whose prompts give away what the docs teach, collapsed (ADR 0077)", () => {
    const r = result(100, 1);
    r.check.tasks = [
      {
        title: "Unread <badge>",
        taskId: "unread-badge",
        runs: 1,
        pass: 1,
        promptLeaks: ["showZero", "data-tone"],
      },
      { title: "Theme a button", runs: 1, pass: 1 },
    ] as never;
    const body = mod.renderComment({ result: r });
    expect(body).toContain(
      [
        "<details><summary>⚠ 1 task may not catch a docs change</summary>",
        "",
        "Its prompt names what the docs should teach, so the agent doesn't need the docs for it, and a change there can't fail the task:",
        "",
        "- **Unread &lt;badge&gt;** (`unread-badge`): `showZero`, `data-tone`",
        "",
        "Describe the goal in the task's `prompt.md` instead, unless a developer would already know the name.",
        "",
        "</details>",
      ].join("\n"),
    );
    expect(mod.renderComment({ result: result(100, 1) })).not.toContain("may not catch");
  });

  it("says why there's no score, and fences a diff that has backticks in it", () => {
    const r = result(null);
    r.fixes[0] = {
      ...r.fixes[0],
      change: { ...r.fixes[0]?.change, diff: "+```js\n+x\n+```" },
    } as never;
    const body = mod.renderComment({ result: r });
    expect(body).toContain("## Shakedown: no score (agents passed 50% of runs)");
    expect(body).toContain("````diff\n+```js");
  });
});

describe("failing the job, only when asked", () => {
  it("passes by default, whatever the score", () => {
    expect(mod.failureReason({ score: 3, baseline: { score: 90, passRate: 1 } })).toBeUndefined();
  });

  it("fails below fail-below, and when there's no score to compare", () => {
    expect(mod.failureReason({ score: 69, failBelow: 70 })).toBe(
      "the score 69 is below fail-below 70",
    );
    expect(mod.failureReason({ score: 70, failBelow: 70 })).toBeUndefined();
    expect(mod.failureReason({ score: null, failBelow: 70 })).toContain("no score");
  });

  it("fails on a drop of fail-on-drop points or more from the base branch, and never without one", () => {
    const baseline = { score: 80, passRate: 1 };
    expect(mod.failureReason({ score: 70, baseline, failOnDrop: 10 })).toContain(
      "dropped 10 points",
    );
    expect(mod.failureReason({ score: 71, baseline, failOnDrop: 10 })).toBeUndefined();
    expect(mod.failureReason({ score: 10, failOnDrop: 10 })).toBeUndefined();
  });
});

describe("the comment step, against a stand-in GitHub API", () => {
  let server: Server;
  let api: string;
  const requests: Array<{ method: string; url: string; auth: string; body: string }> = [];
  const comments: Array<{ id: number; body: string; html_url: string }> = [
    { id: 1, body: "Looks good to me", html_url: "https://github.test/c/1" },
  ];
  const work = mkdtempSync(join(tmpdir(), "shakedown-action-"));

  beforeAll(async () => {
    server = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk) => {
        body += chunk;
      });
      req.on("end", () => {
        requests.push({
          method: req.method ?? "",
          url: req.url ?? "",
          auth: req.headers.authorization ?? "",
          body,
        });
        res.setHeader("content-type", "application/json");
        if (req.method === "GET" && req.url?.startsWith("/repos/o/r/issues/7/comments")) {
          res.end(JSON.stringify(comments));
        } else if (req.method === "POST" && req.url === "/repos/o/r/issues/7/comments") {
          const comment = {
            id: 2,
            body: JSON.parse(body).body,
            html_url: "https://github.test/c/2",
          };
          comments.push(comment);
          res.statusCode = 201;
          res.end(JSON.stringify(comment));
        } else if (req.method === "PATCH" && req.url === "/repos/o/r/issues/comments/2") {
          const comment = comments.find((c) => c.id === 2);
          if (comment) comment.body = JSON.parse(body).body;
          res.end(JSON.stringify(comment));
        } else {
          res.statusCode = 404;
          res.end("{}");
        }
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    api = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(() => {
    server.close();
    rmSync(work, { recursive: true, force: true });
  });

  async function step(score: number, sha: string, env: Record<string, string> = {}) {
    const resultFile = join(work, `result-${sha}.json`);
    const output = join(work, `output-${sha}`);
    const event = join(work, "event.json");
    writeFileSync(resultFile, JSON.stringify(result(score)));
    writeFileSync(output, "");
    writeFileSync(event, JSON.stringify({ pull_request: { number: 7, head: { sha } } }));
    const run = await promisify(execFile)(process.execPath, [SCRIPT], {
      env: {
        PATH: process.env.PATH ?? "",
        GITHUB_API_URL: api,
        GITHUB_REPOSITORY: "o/r",
        GITHUB_EVENT_PATH: event,
        GITHUB_OUTPUT: output,
        INPUT_GITHUB_TOKEN: "ghs_test_token",
        SHAKEDOWN_RESULT: resultFile,
        ...env,
      },
    }).catch((error: { code: number; stdout: string }) => ({ ...error, stderr: "" }));
    return { run, outputs: readFileSync(output, "utf8") };
  }

  it("posts one comment, then updates that same comment on the next commit", async () => {
    const first = await step(40, "aaaaaaa1");
    expect(first.run.stdout).toContain("Posted https://github.test/c/2");
    expect(first.outputs).toContain("score=40\n");
    expect(first.outputs).toContain("comment-url=https://github.test/c/2\n");

    const second = await step(85, "bbbbbbb2");
    expect(second.run.stdout).toContain("Updated https://github.test/c/2");
    expect(requests.filter((r) => r.method === "POST")).toHaveLength(1);
    expect(requests.filter((r) => r.method === "PATCH")).toHaveLength(1);
    expect(comments).toHaveLength(2);
    const body = comments[1]?.body ?? "";
    expect(body).toContain("## Shakedown score: 85 / 100");
    // The previous commit's score came from the comment it replaced.
    expect(body).toContain("| Previous commit (`aaaaaaa`) | 40 | 50% |");
    expect(requests.every((r) => r.auth === "Bearer ghs_test_token")).toBe(true);
  });

  it("fails the step only when asked, after commenting", async () => {
    const before = requests.length;
    const { run } = await step(40, "ccccccc3", { INPUT_FAIL_BELOW: "70" });
    expect((run as { code?: number }).code).toBe(1);
    expect(run.stdout).toContain("::error title=Shakedown::the score 40 is below fail-below 70");
    expect(requests.slice(before).some((r) => r.method === "PATCH")).toBe(true);
  });
});

describe("the check step", () => {
  const work = mkdtempSync(join(tmpdir(), "shakedown-action-check-"));
  afterAll(() => rmSync(work, { recursive: true, force: true }));

  /** Runs check.sh with a stand-in shakedown that records its arguments and prints `json`. */
  async function checkStep(json: string, env: Record<string, string>, shareFails = false) {
    const fake = join(work, "fake-shakedown.mjs");
    const argsFile = join(work, "args.json");
    writeFileSync(
      fake,
      [
        `import { appendFileSync, writeFileSync } from "node:fs";`,
        `const args = process.argv.slice(2);`,
        `if (args[0] === "share") {`,
        `  appendFileSync(${JSON.stringify(`${argsFile}.share`)}, JSON.stringify(args) + "\\n");`,
        `  if (${JSON.stringify(shareFails)}) process.exit(1);`,
        `  process.stdout.write(JSON.stringify({ ok: true, path: "/w/.shakedown/shares/" + args[1] + ".json" }));`,
        `} else {`,
        `  writeFileSync(${JSON.stringify(argsFile)}, JSON.stringify(args));`,
        `  process.stdout.write(${JSON.stringify(json)});`,
        `}`,
      ].join("\n"),
    );
    const output = join(work, "output");
    writeFileSync(output, "");
    rmSync(`${argsFile}.share`, { force: true });
    const run = await promisify(execFile)("bash", [join(ACTION, "check.sh")], {
      env: {
        PATH: process.env.PATH ?? "",
        RUNNER_TEMP: work,
        GITHUB_OUTPUT: output,
        SHAKEDOWN_BIN: `${process.execPath} ${fake}`,
        INPUT_URL: "http://localhost:4000/",
        INPUT_BUDGET: "1.5",
        ...env,
      },
    }).catch((error: { code: number; stdout: string }) => error);
    return {
      run,
      args: JSON.parse(readFileSync(argsFile, "utf8")) as string[],
      outputs: readFileSync(output, "utf8"),
      saved: readFileSync(join(work, "shakedown", "result.json"), "utf8"),
      shareArgs: existsSync(`${argsFile}.share`)
        ? readFileSync(`${argsFile}.share`, "utf8")
            .trim()
            .split("\n")
            .map((l) => JSON.parse(l) as string[])
        : [],
    };
  }

  it("runs check on the committed tasks with the inputs given, and finds the report", async () => {
    const json = JSON.stringify({
      ok: true,
      check: {},
      path: "/w/.shakedown/checks/c1/check.json",
    });
    const { args, outputs, saved } = await checkStep(json, {
      INPUT_TASKS_DIR: "shakedown/tasks",
      INPUT_REPEATS: "2",
      INPUT_MODELS: "a/b,c/d",
      INPUT_FIX: "false",
    });
    expect(args).toEqual([
      "check",
      "http://localhost:4000/",
      "--budget",
      "1.5",
      "--json",
      "--tasks-dir",
      "shakedown/tasks",
      "--repeats",
      "2",
      "--models",
      "a/b,c/d",
      "--no-fix",
    ]);
    expect(outputs).toBe(
      "ok=true\nreport=/w/.shakedown/checks/c1\nruns=/w/.shakedown/shares/c1.json\n",
    );
    expect(saved).toBe(json);
  });

  it("redacts the runs into a share bundle for the artifact, with the same config", async () => {
    const json = JSON.stringify({
      ok: true,
      check: {},
      path: "/w/.shakedown/checks/c2/check.json",
    });
    const { shareArgs } = await checkStep(json, { INPUT_CONFIG: "docs/shakedown.config.yaml" });
    expect(shareArgs).toEqual([
      ["share", "c2", "--dry-run", "--json", "--config", "docs/shakedown.config.yaml"],
    ]);
  });

  it("still passes, with a warning and no runs, when redaction fails", async () => {
    const json = JSON.stringify({
      ok: true,
      check: {},
      path: "/w/.shakedown/checks/c3/check.json",
    });
    const { run, outputs } = await checkStep(json, {}, true);
    expect(outputs).toBe("ok=true\nreport=/w/.shakedown/checks/c3\n");
    expect(run.stdout).toContain("::warning title=Shakedown::the runs couldn't be redacted");
  });

  it("uses the config's tasks folder by default, and fails with the check's own error", async () => {
    const json = JSON.stringify({ ok: false, error: { message: "the tasks folder has no tasks" } });
    const { run, args, outputs, shareArgs } = await checkStep(json, {});
    expect(args).toEqual([
      "check",
      "http://localhost:4000/",
      "--budget",
      "1.5",
      "--json",
      "--tasks-dir",
    ]);
    expect(outputs).toBe("ok=false\n");
    expect(shareArgs).toEqual([]);
    expect((run as { code?: number }).code).toBe(1);
    expect(run.stdout).toContain("::error title=Shakedown::the tasks folder has no tasks");
  });
});

describe("Action CLI install", () => {
  it.each(["0.2.0-rc.2", "0.2.0-rc.0"])(
    "checks the binary on PATH (%s) against an exact pin",
    (installed) => {
      const dir = mkdtempSync(join(tmpdir(), "action-install-"));
      try {
        const file = join(dir, "env");
        writeFileSync(file, "");
        const result = spawnSync(
          "bash",
          [
            "-c",
            `npm() { return 0; }
shakedown() { echo "$INSTALLED"; }
source "$GITHUB_ACTION_PATH/install.sh"`,
          ],
          {
            encoding: "utf8",
            env: {
              PATH: process.env.PATH,
              GITHUB_ACTION_PATH: ACTION,
              GITHUB_ENV: file,
              INPUT_VERSION: "0.2.0-rc.2",
              INSTALLED: installed,
            },
          },
        );
        const matches = installed === "0.2.0-rc.2";
        expect(result.status).toBe(matches ? 0 : 1);
        expect(readFileSync(file, "utf8")).toBe(matches ? "SHAKEDOWN_BIN=shakedown\n" : "");
        expect(result.stdout).toContain(matches ? "Running Shakedown" : "Expected CLI");
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});

describe("action.yml", () => {
  const action = parse(readFileSync(join(ACTION, "action.yml"), "utf8")) as {
    inputs: Record<string, { required?: boolean; default?: string }>;
    runs: { using: string; steps: Array<{ uses?: string; env?: Record<string, string> }> };
  };

  it("is a composite action whose only required input is the URL", () => {
    expect(action.runs.using).toBe("composite");
    expect(
      Object.entries(action.inputs)
        .filter(([, i]) => i.required)
        .map(([name]) => name),
    ).toEqual(["url"]);
  });

  it("pins every action it uses to a commit", () => {
    for (const step of action.runs.steps) {
      if (step.uses !== undefined) expect(step.uses).toMatch(/@[0-9a-f]{40}$/);
    }
  });

  it("passes every input a script reads, since composite actions don't set INPUT_ variables", () => {
    const passed = new Set(action.runs.steps.flatMap((s) => Object.keys(s.env ?? {})));
    for (const file of ["install.sh", "check.sh", "comment.mjs"]) {
      const text = readFileSync(join(ACTION, file), "utf8");
      for (const [, name] of text.matchAll(/INPUT_([A-Z_]+)/g)) {
        expect(passed, `${file} reads INPUT_${name}`).toContain(`INPUT_${name}`);
      }
    }
  });
});
