import { describe, expect, it } from "vitest";
import {
  analysis,
  bundle,
  CHECK_ID,
  CLASSIFICATION,
  check,
  experiments,
  FINDING,
  FIX_ID,
  fixes,
  judgedRun,
  LATER_ID,
  laterBundle,
  listing,
  runDetail,
  SCORE,
  shareBundle,
} from "../testing/fixtures.js";
import { renderApp, renderPage, renderShare, SHARE_BASE, text } from "../testing/render.js";
import { ComparePage } from "./Compare.js";
import { ExperimentsPage } from "./Experiments.js";
import { FindingsPage } from "./Findings.js";
import { FixesPage } from "./Fixes.js";
import { OverviewPage } from "./Overview.js";
import { RunPage } from "./Run.js";
import { checkDetail, TasksPage } from "./Tasks.js";

const CHECK_URL = `/checks/${CHECK_ID}`;

describe("Overview", () => {
  it("shows the score, each task's and model's pass rate, the trend and the cost", async () => {
    const page = text(await renderApp(CHECK_URL, { reports: listing(), report: bundle() }));
    expect(page).toContain("open-meteo.com/en/docs");
    expect(page).toContain("2 tasks × 2 models × 2 repeats");
    expect(page).toContain("54 / 100");
    expect(page).toContain("Passed after guessing 1");
    expect(page).toContain("Left out (errors, task or sandbox) 1");
    expect(page).toMatch(/Print tomorrow's hourly temperature for Berlin 75% ✓3 ✗1 69/);
    expect(page).toMatch(/Show today's air quality index 33% ✓1 ✗2 \?1 33/);
    expect(page).toMatch(/openrouter\/anthropic\/claude-haiku-5\.5 75% ✓3 ✗1 75/);
    expect(page).toContain("Shakedown Score across 2 checks of this site");
    expect(page).toMatch(/Writing tasks \$0\.0120 Agents \$0\.0301 Total \$0\.0421/);
    expect(page).toContain("Took 1m 05s");
    // The judge was off, so it isn't listed as a cost.
    expect(page).not.toContain("Judge");
  });

  it("explains the marks next to the pass rates", async () => {
    const page = text(await renderPage(<OverviewPage bundle={bundle()} />));
    expect(page).toContain(
      "✓ passed · ✗ failed · ! stopped early (time, step or spend limit) · ? Shakedown's own error, not counted",
    );
    const tasks = text(await renderPage(<TasksPage bundle={bundle()} />));
    expect(tasks).toContain("! stopped early (time, step or spend limit)");
  });

  it("shows what the check found: top findings, fixes, the best lift", async () => {
    const html = await renderPage(<OverviewPage bundle={bundle()} />);
    const page = text(html);
    expect(page).toContain("What it found");
    expect(page).toContain("1. The docs don't say air quality is served from its own host. 2 runs");
    expect(page).toContain("2 findings · 1 fix written · 1 measured");
    expect(page).toContain(
      "Best measured fix: +75 pts (95% interval +15 to +95) for Say that air quality has its own host.",
    );
    expect(html).toContain(`href="${CHECK_URL}/findings#docs-gap-3f2a1c9e"`);
    expect(html).toContain(`href="${CHECK_URL}/experiments#${FIX_ID}"`);
    // Every stage ran, so there's no next command.
    expect(page).not.toMatch(/run shakedown (analyze|fix|verify)/);
  });

  it("names the next command when a stage is left", async () => {
    const unfixed = text(
      await renderPage(<OverviewPage bundle={bundle({ fixes: null, experiments: null })} />),
    );
    expect(unfixed).toContain(
      `To write fixes for the findings, run shakedown fix --check ${CHECK_ID}`,
    );
    const unanalysed = text(await renderPage(<OverviewPage bundle={bundle({ analysis: null })} />));
    expect(unanalysed).toContain(`To find out why runs failed, run shakedown analyze ${CHECK_ID}`);
  });

  it("adds what analyze, fix and verify spent later to the check's own total", async () => {
    const page = text(await renderPage(<OverviewPage bundle={bundle()} />));
    expect(page).toMatch(
      /Total \$0\.0421 Spent later, by analyze, fix or verify on their own: Explaining failures \$0\.0040 Writing fixes \$0\.0060 Testing fixes \$0\.0400 All spending \$0\.0921/,
    );
    const own = text(
      await renderPage(
        <OverviewPage
          bundle={bundle({
            check: {
              ...bundle().check,
              costUsd: {
                generation: 0.012,
                agents: 0.0301,
                judge: 0,
                analysis: 0.004,
                fixes: 0.006,
                verify: 0.04,
                total: 0.0921,
              },
            },
          })}
        />,
      ),
    );
    expect(own).not.toContain("Spent later");
  });

  it("links each task to its card on the Tasks page", async () => {
    const html = await renderApp(CHECK_URL, { reports: listing(), report: bundle() });
    expect(html).toContain(`href="${CHECK_URL}/tasks#air-quality"`);
  });

  it("says how to get a score when there isn't one, and why", async () => {
    const unanalysed = text(await renderPage(<OverviewPage bundle={bundle({ analysis: null })} />));
    expect(unanalysed).toContain("This check hasn't been analysed yet.");
    expect(unanalysed).toContain(`To score it, run shakedown analyze ${CHECK_ID}`);
    expect(unanalysed).toContain("Pass rate 57%");

    const old = text(
      await renderPage(<OverviewPage bundle={bundle({ analysis: analysis(undefined) })} />),
    );
    expect(old).toContain("analysed before the score existed");
    expect(old).toContain("shakedown analyze");

    // Analysed, but nothing could be counted: analysing again won't help.
    const none = text(
      await renderPage(<OverviewPage bundle={bundle({ analysis: analysis(null) })} />),
    );
    expect(none).toContain("No run could be counted");
    expect(none).not.toContain("shakedown analyze");
  });

  it("shows a weak score in the accent colour, and a healthy one without", async () => {
    const weak = await renderPage(
      <OverviewPage bundle={bundle({ analysis: analysis({ ...SCORE, value: 40 }) })} />,
    );
    expect(weak).toContain('class="font-mono text-5xl text-accent"');
    const healthy = await renderPage(<OverviewPage bundle={bundle()} />);
    expect(healthy).toContain('class="font-mono text-5xl"');
  });

  it("lists the tasks the docs couldn't support, with the API's refusal (ADR 0079)", async () => {
    const html = await renderPage(
      <OverviewPage
        bundle={bundle({
          check: check({
            unproved: [
              {
                taskId: "pay-an-order",
                title: "Pay an order",
                docsPages: ["https://open-meteo.test/en/docs/payments"],
                refused: {
                  method: "POST",
                  endpoint: "/api/v1/payments",
                  status: 422,
                  code: "invalid_amount",
                  message: "amount must be in cents",
                },
              },
            ],
          }),
        })}
      />,
    );
    const page = text(html);
    expect(page).toContain("Tasks the docs couldn't support");
    expect(page).toContain("they aren't in the score");
    expect(page).toContain("Pay an order /en/docs/payments");
    expect(page).toContain("POST /api/v1/payments → 422 invalid_amount: “amount must be in cents”");
    expect(html).toContain('href="https://open-meteo.test/en/docs/payments"');
    const none = text(await renderPage(<OverviewPage bundle={bundle()} />));
    expect(none).not.toContain("couldn't support");
  });

  it("renders from a bundle alone, as a share page will: no trend, nothing fetched", async () => {
    const page = text(await renderPage(<OverviewPage bundle={bundle()} />));
    expect(page).toContain("54 / 100");
    expect(page).toContain("Not available for a single shared check.");
  });

  it("says when a check is the first of its site", async () => {
    const page = text(await renderPage(<OverviewPage bundle={bundle()} listing={[]} />));
    expect(page).toContain("The first check of this site.");
  });

  it("lists files that couldn't be read, and still shows the rest", async () => {
    const page = text(
      await renderPage(
        <OverviewPage
          bundle={bundle({
            analysis: null,
            problems: [
              {
                file: "analysis.json",
                message: "it isn't valid JSON",
                hint: "Run shakedown analyze again.",
              },
            ],
          })}
        />,
      ),
    );
    expect(page).toContain("Some of this check's files couldn't be read.");
    expect(page).toContain("analysis.json : it isn't valid JSON Run shakedown analyze again.");
    expect(page).toContain("Pass rate by task");
  });
});

describe("Tasks", () => {
  it("shows each task's prompt, limits, checks and rubric", async () => {
    const page = text(
      await renderApp(`${CHECK_URL}/tasks`, { reports: listing(), report: bundle() }),
    );
    expect(page).toContain("Write forecast.mjs for show today's air quality index.");
    expect(page).toContain("Limits 300s, 50 steps");
    expect(page).toContain("Hosts allowed api.open-meteo.com");
    expect(page).toContain("The agent called the forecast endpoint.");
    expect(page).toContain(
      "api-called · request to GET api.open-meteo.com /^/v1/forecast/ answered 200",
    );
    expect(page).toContain("Temperatures are printed in °C.");
    expect(page).toContain(
      "Passed without docs 1: it may know this API, or worked it out from the API's answers",
    );
  });

  it("lists each task's runs, linking to each one", async () => {
    const html = await renderPage(<TasksPage bundle={bundle()} />);
    expect(text(html)).toContain("Runs (4)");
    expect(text(html)).toContain("✗ anthropic/claude-haiku-5.5 2 run-6");
    expect(html).toContain(`href="${CHECK_URL}/runs/run-6"`);
  });

  it("gives each task an anchor, so the Overview can link to it", async () => {
    const html = await renderPage(<TasksPage bundle={bundle()} />);
    expect(html).toContain('id="hourly-forecast"');
    expect(html).toContain('id="air-quality"');
  });

  it("still lists a task whose files couldn't be read, with the check's numbers", async () => {
    const page = text(await renderPage(<TasksPage bundle={bundle({ tasks: [] })} />));
    expect(page).toContain("This task's files couldn't be read; the numbers are from the check.");
    expect(page).toContain("75%");
  });

  it("describes every kind of check in a line", () => {
    const base = { id: "c", description: "d" };
    expect([
      checkDetail({ ...base, type: "fileExists", path: "a.mjs" }),
      checkDetail({
        ...base,
        type: "fileContains",
        path: "a.mjs",
        pattern: "fetch(",
        regex: false,
      }),
      checkDetail({
        ...base,
        type: "fileContains",
        path: "a.mjs",
        pattern: "fetch\\(",
        regex: true,
      }),
      checkDetail({ ...base, type: "commandSucceeds", command: "node a.mjs", timeoutSec: 60 }),
      checkDetail({
        ...base,
        type: "commandOutputMatches",
        command: "node a.mjs",
        pattern: "^ok",
        stream: "stdout",
        timeoutSec: 60,
      }),
      checkDetail({ ...base, type: "httpRequestMade", host: "api.x.com" }),
      checkDetail({ ...base, type: "noHttpErrorsFrom", host: "api.x.com" }),
    ]).toEqual([
      "file a.mjs exists",
      'a.mjs contains "fetch("',
      "a.mjs contains /fetch\\(/",
      "$ node a.mjs succeeds",
      "$ node a.mjs prints /^ok/",
      "request to api.x.com",
      "no HTTP errors from api.x.com",
    ]);
  });
});

describe("the app", () => {
  it("marks the page you're on, and offers every saved check", async () => {
    const html = await renderApp(`${CHECK_URL}/tasks`, { reports: listing(), report: bundle() });
    expect(html).toMatch(/<a[^>]*class="[^"]*!border-accent[^"]*"[^>]*>Tasks<\/a>/);
    expect(html).toMatch(
      /<option value="20261202-120000-open-meteo-com-0003">20261202-120000-open-meteo-com-0003 \(unreadable\)<\/option>/,
    );
  });

  it("says what to do when there are no checks yet", async () => {
    const page = text(await renderApp("/", { reports: [] }));
    expect(page).toContain("No checks yet");
    expect(page).toContain("shakedown check <docs url>");
  });

  it("lists why when no saved check can be read", async () => {
    const page = text(
      await renderApp("/", { reports: [{ checkId: "x-1", problem: "check.json is damaged" }] }),
    );
    expect(page).toContain("None of the saved checks can be read");
    expect(page).toContain("x-1: check.json is damaged");
  });

  it("has a page for addresses that aren't one", async () => {
    const page = text(await renderApp("/nothing/here", { reports: listing() }));
    expect(page).toContain("No such page");
  });
});

describe("Run detail", () => {
  const RUN_URL = `${CHECK_URL}/runs/run-6`;

  it("shows who ran what, how it ended, and what it cost", async () => {
    const page = text(await renderApp(RUN_URL, { report: bundle(), run: runDetail() }));
    expect(page).toContain("Show today's air quality index ✗ Failed");
    expect(page).toContain("Model anthropic/claude-haiku-5.5");
    expect(page).toContain("Agent opencode 1.4.0");
    expect(page).toContain("Repeat 2");
    expect(page).toContain("Took 1m 15s");
    expect(page).toContain("Stopped because finished on its own");
    expect(page).toContain("Tokens 2,000 in, 400 out");
    expect(page).toContain("Cost $0.0030");
    expect(page).toContain("Docs pages read 2");
    expect(page).not.toContain("isn't one of this check's runs");
  });

  it("links back to the task's card", async () => {
    const html = await renderApp(RUN_URL, { report: bundle(), run: runDetail() });
    expect(html).toContain(`href="${CHECK_URL}/tasks#air-quality"`);
  });

  it("says why it failed, linking what the explanation cites to the step or request", async () => {
    const html = await renderPage(<RunPage bundle={bundle()} run={runDetail()} />);
    const page = text(html);
    expect(page).toContain("Docs gap high confidence explained by anthropic/claude-sonnet-5.5");
    expect(page).toContain("The docs don't say air quality is served from its own host.");
    expect(page).toContain("Failure step S5");
    // The labels inside the explanation itself are links.
    expect(html).toMatch(
      /forecast host at <a href="#H1"[^>]*>H1<\/a> and got a 404 \(<a href="#S5"/,
    );
    // P1 is a docs page the classifier saw; it isn't on this page, so it isn't a link.
    expect(html).not.toContain('href="#P1"');
    expect(html).toContain('href="https://open-meteo.com/en/docs/air-quality-api"');
  });

  it("marks the failure step in the timeline", async () => {
    const html = await renderPage(<RunPage bundle={bundle()} run={runDetail()} />);
    const step = /<li id="S5"[^>]*class="([^"]*)"/.exec(html);
    expect(step?.[1]).toContain("border-accent");
    expect(/<li id="S6"[^>]*class="([^"]*)"/.exec(html)?.[1]).not.toContain("border-accent");
    expect(text(html)).toContain("The failure step");
  });

  it("says how to explain a failure the check's analysis hasn't, or why it couldn't", async () => {
    const unanalysed = text(
      await renderPage(<RunPage bundle={bundle({ analysis: null })} run={runDetail()} />),
    );
    expect(unanalysed).toContain(
      `Not explained yet. To explain it, run shakedown analyze ${CHECK_ID}`,
    );

    const skipped = bundle({
      analysis: {
        ...analysis(SCORE),
        classifications: [
          {
            status: "skipped",
            runId: "run-6",
            taskId: "air-quality",
            model: "anthropic/claude-sonnet-5.5",
            reason: "the analysis spend limit was reached",
          },
        ],
      },
    });
    expect(text(await renderPage(<RunPage bundle={skipped} run={runDetail()} />))).toContain(
      "Not explained: the analysis spend limit was reached",
    );
  });

  it("never links a cited docs page that isn't a web address", async () => {
    const hostile = bundle({
      analysis: {
        ...analysis(SCORE),
        classifications: [{ ...CLASSIFICATION, docsPage: "javascript:alert(1)" }],
      },
    });
    const html = await renderPage(<RunPage bundle={hostile} run={runDetail()} />);
    expect(text(html)).toContain("javascript:alert(1)");
    expect(html).not.toContain('href="javascript:');
  });

  it("shows each check's result with its evidence", async () => {
    const page = text(await renderPage(<RunPage bundle={bundle()} run={runDetail()} />));
    expect(page).toContain("✓ forecast.mjs exists. script-exists forecast.mjs exists.");
    expect(page).toContain(
      "✗ The agent called the forecast endpoint. api-called None of 1 requests to api.open-meteo.com matched",
    );
  });

  it("shows every kind of step", async () => {
    const page = text(await renderPage(<RunPage bundle={bundle()} run={runDetail()} />));
    expect(page).toContain("Steps (9)");
    expect(page).toContain("S0 +0:00 user Write forecast.mjs.");
    expect(page).toContain("thinking The air quality endpoint");
    expect(page).toContain('tool read { "filePath": "forecast.mjs" }');
    expect(page).toContain("tool error File not found");
    expect(page).toContain("$ node forecast.mjs → exit 1 output Error: 404 Not Found");
    expect(page).toContain("create forecast.mjs");
    expect(page).toContain(
      "request H1 GET https://api.open-meteo.com/v1/air-quality?latitude=52.5",
    );
    expect(page).toContain("agent error: gave up after 3 tries");
    expect(page).toContain("S10 +1:15 agent The API answered 404.");
  });

  it("lists the product's requests as the judge numbers them, and folds the model's away", async () => {
    const html = await renderPage(<RunPage bundle={bundle()} run={runDetail()} />);
    const page = text(html);
    expect(page).toContain("Requests (2)");
    expect(page).toMatch(
      /H1 \+0:30 GET https:\/\/api\.open-meteo\.com\/v1\/air-quality\?latitude=52\.5 404 2s/,
    );
    expect(page).toMatch(/H2 \+0:30 GET https:\/\/example\.com\/ blocked/);
    expect(page).toContain("Refused by the rule \"hosts\": example.com isn't in the task's hosts");
    expect(page).toContain(
      "Placeholders sent as they were (host not allowed the key): OPEN_METEO_KEY",
    );
    expect(page).toContain("2 requests to the model provider (openrouter.ai), 3s in all");
    expect(html).toContain('<details id="H1"');
    // The model's requests show no headers or bodies.
    expect(html.match(/chat\/completions/g)).toHaveLength(2);
  });

  it("shows the diff, and says when nothing changed or nothing was requested", async () => {
    const page = text(await renderPage(<RunPage bundle={bundle()} run={runDetail()} />));
    expect(page).toContain("1 file +2 −0 lines");
    expect(page).toContain(
      '+const res = await fetch("https://api.open-meteo.com/v1/air-quality");',
    );

    const empty = text(
      await renderPage(<RunPage bundle={bundle()} run={runDetail({ diff: "", http: [] })} />),
    );
    expect(empty).toContain("The agent changed no files.");
    expect(empty).toContain("The agent made no request to the product or its docs.");
    expect(empty).not.toContain("model provider");
  });

  it("shows the judge's answers, linking only citations the run has", async () => {
    const html = await renderPage(<RunPage bundle={bundle()} run={judgedRun()} />);
    const page = text(html);
    expect(page).toContain("✓ Passed");
    expect(page).toContain("anthropic/claude-sonnet-5.5 · from the cache");
    expect(page).toContain("met The agent did the work the task asks for.");
    expect(page).toContain("unsure Temperatures are printed in °C.");
    expect(page).toContain("Cited, not in the run: S99");
    expect(html).toContain('href="#S10"');
    expect(html).not.toContain('href="#S99"');
    // A passed run has nothing to explain.
    expect(page).not.toContain("Why it failed");
  });

  it("handles a run that never finished", async () => {
    const run = runDetail({ verdict: undefined });
    const page = text(
      await renderPage(
        <RunPage bundle={bundle()} run={{ ...run, meta: { ...run.meta, endedAt: undefined } }} />,
      ),
    );
    expect(page).toContain("Never finished");
    expect(page).toContain("This run never finished, so nothing was checked.");
    expect(page).toContain("Took —");
    expect(page).not.toContain("Why it failed");
  });

  it("prints what agents and products wrote as text, never as markup", async () => {
    const run = runDetail();
    const hostile = {
      ...run,
      trajectory: [
        {
          index: 0,
          at: run.meta.startedAt,
          kind: "message" as const,
          role: "assistant" as const,
          text: "<img src=x onerror=alert(1)>",
        },
      ],
    };
    const html = await renderPage(<RunPage bundle={bundle()} run={hostile} />);
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
  });

  it("says when the run isn't one of the check's own", async () => {
    const run = runDetail();
    const stray = { ...run, runId: "run-99", meta: { ...run.meta, runId: "run-99" } };
    const page = text(await renderPage(<RunPage bundle={bundle()} run={stray} />));
    expect(page).toContain("This run isn't one of this check's runs.");
    expect(page).toContain("Docs pages read —");
  });

  it("waits for the run while it loads", async () => {
    const page = text(await renderApp(RUN_URL, { report: bundle() }));
    expect(page).toContain("Loading…");
  });
});

describe("Findings", () => {
  it("groups findings by cause, with what isn't about the docs apart", async () => {
    const page = text(await renderPage(<FindingsPage bundle={bundle()} />));
    expect(page).toContain(
      "2 findings explaining 3 failed runs, ranked by how many runs each explains.",
    );
    expect(page).not.toContain("weren't classified");
    expect(page.indexOf("Docs gap (1)")).toBeLessThan(page.indexOf("Not about the docs"));
    expect(page.indexOf("Not about the docs")).toBeLessThan(page.indexOf("Task defect (1)"));
    expect(page).toContain("Where the fix goes https://open-meteo.com/en/docs");
    expect(page).toContain("Show today's air quality index (2 of 4 runs failed)");
    expect(page).toContain("The air quality page isn't linked from the forecast docs. (1 run)");
  });

  it("doesn't call runs failed that passed after wrong requests (ADR 0084)", async () => {
    const recovered = {
      ...FINDING,
      runs: FINDING.runs.map((r) =>
        r.runId === "run-7"
          ? { ...r, runId: "run-5", source: "rule" as const, rule: "recovered_error" }
          : r,
      ),
    };
    const passesOnly = {
      ...FINDING,
      id: "docs-gap-00000001",
      runs: FINDING.runs.slice(1).map((r) => ({ ...r, runId: "run-5" })),
      tasks: [{ taskId: "air-quality", failedRuns: 1, totalRuns: 4 }],
    };
    const mixed = { ...analysis(SCORE), findings: [recovered, passesOnly] };
    const page = text(await renderPage(<FindingsPage bundle={bundle({ analysis: mixed })} />));
    // run-5 is in both findings, but it's one run.
    expect(page).toContain(
      "2 findings explaining 1 failed run and 1 run that passed after wrong requests, ranked by how many runs each explains.",
    );
    expect(page).toContain(
      "Show today's air quality index (1 of 4 runs failed, 1 passed after wrong requests)",
    );
    expect(page).toContain(
      "Show today's air quality index (1 of 4 runs passed after wrong requests)",
    );
    expect(page).not.toContain("runs failed)");
  });

  it("says how many failed runs weren't classified, why, and how to try again", async () => {
    const skipped = {
      status: "skipped" as const,
      runId: "run-7",
      taskId: "air-quality",
      model: "anthropic/claude-sonnet-5.5",
      reason: "the classifier's $0.30 limit was reached",
    };
    const partial = {
      ...analysis(SCORE),
      classifications: [CLASSIFICATION, skipped, { ...skipped, runId: "run-8" }],
    };
    const page = text(await renderPage(<FindingsPage bundle={bundle({ analysis: partial })} />));
    expect(page).toContain("2 findings explaining 3 failed runs");
    expect(page).toContain(
      `2 more failed runs weren't classified, so no finding covers them : the classifier's $0.30 limit was reached. To try again with a bigger budget, run shakedown analyze ${CHECK_ID} --budget 2`,
    );
  });

  it("links each run at its failure step, its evidence into the run, and the finding's fix", async () => {
    const html = await renderPage(<FindingsPage bundle={bundle()} />);
    const page = text(html);
    expect(html).toMatch(new RegExp(`href="${CHECK_URL}/runs/run-6#S5"[^>]*>run-6 at S5<`));
    // run-7 has no failure step: linked to the run's top.
    expect(html).toContain(`href="${CHECK_URL}/runs/run-7"`);
    expect(html).toContain(`href="${CHECK_URL}/runs/run-6#H1"`);
    expect(html).not.toContain("#P1");
    expect(html).toContain(`href="${CHECK_URL}/fixes#${FIX_ID}"`);
    expect(page).toContain("Fix Say that air quality has its own host.");
    expect(page).toContain("Fix The task itself is wrong: fix or drop the task, not the docs.");
    expect(html).toContain('id="docs-gap-3f2a1c9e"');
  });

  it("says how to write a fix that hasn't been, and how to analyse a check that hasn't been", async () => {
    const page = text(await renderPage(<FindingsPage bundle={bundle({ fixes: null })} />));
    expect(page).toContain(
      "None written yet. To write one: shakedown fix docs-gap-3f2a1c9e --check",
    );
    expect(page).toContain("Fix Fix or drop the task.");

    const unanalysed = text(await renderPage(<FindingsPage bundle={bundle({ analysis: null })} />));
    expect(unanalysed).toContain(
      `This check hasn't been analysed yet. To find out why runs failed, run shakedown analyze ${CHECK_ID}`,
    );
  });

  it("is reached from the check's tabs", async () => {
    const html = await renderApp(`${CHECK_URL}/findings`, { report: bundle() });
    expect(text(html)).toContain("Not about the docs");
    expect(html).toMatch(/<a[^>]*class="[^"]*!border-accent[^"]*"[^>]*>Findings<\/a>/);
  });
});

describe("Fixes", () => {
  it("shows the change, why, what it relies on, and what was measured", async () => {
    const html = await renderPage(<FixesPage bundle={bundle()} />);
    const page = text(html);
    expect(page).toContain(
      "Say that air quality has its own host. Docs patch Copy patch Copy as GitHub issue",
    );
    expect(page).toContain("For The docs don't say air quality is served from its own host.");
    expect(page).toContain("Changes https://open-meteo.com/en/docs");
    expect(page).toContain("Measured improved, +75 pts (95% interval +15 to +95)");
    expect(page).toContain("+1 −0 lines");
    expect(page).toContain("+Air quality is served from `air-quality-api.open-meteo.com`.");
    expect(page).toContain("Evidence: R1.S5 , R2.S2 , P1 , REF");
    // R1.S5 is step 5 of the finding's first run, in the rationale and the evidence.
    expect(html.match(new RegExp(`href="${CHECK_URL}/runs/run-6#S5"`, "g"))).toHaveLength(2);
    expect(html).toContain(`href="${CHECK_URL}/runs/run-7#S2"`);
    expect(html).toContain(`href="${CHECK_URL}/experiments#${FIX_ID}"`);
    expect(html).toContain(`href="${CHECK_URL}/findings#docs-gap-3f2a1c9e"`);
  });

  it("says when only an earlier version was measured, or nothing yet", async () => {
    const outdated = text(
      await renderPage(<FixesPage bundle={bundle({ outdatedExperiments: [FIX_ID] })} />),
    );
    expect(outdated).toContain(
      `Only an earlier version of this fix was measured. To measure this one: shakedown verify ${FIX_ID} --check ${CHECK_ID}`,
    );
    expect(outdated).not.toContain("+75 pts");

    const untested = text(await renderPage(<FixesPage bundle={bundle({ experiments: null })} />));
    expect(untested).toContain(`Not yet. To measure it: shakedown verify ${FIX_ID}`);
  });

  it("shows why there's no fix, and each other kind of change", async () => {
    const records = fixes();
    const [first] = records.fixes;
    if (first?.status !== "proposed") throw new Error("fixture");
    records.fixes.push(
      {
        ...first,
        id: "x-agents",
        findingId: "x",
        change: { kind: "agents_file", path: "AGENTS.md", content: "# Use v3" },
      },
      {
        ...first,
        id: "y-error",
        findingId: "y",
        verifiable: false,
        change: {
          kind: "error_message",
          request: "GET /v1/air",
          current: "Not Found",
          proposed: "Use air-quality-api",
        },
      },
      {
        status: "rejected",
        findingId: "z",
        kind: "docs_patch",
        problems: ["quote not on the page"],
        model: "m",
        costUsd: 0,
        attempts: 2,
      },
      {
        status: "skipped",
        findingId: "w",
        reason: "the fix spend limit was reached",
        model: "m",
        costUsd: 0,
      },
    );
    const page = text(await renderPage(<FixesPage bundle={bundle({ fixes: records })} />));
    expect(page).toContain(
      "No fix For The check wants Fahrenheit, the prompt asks for Celsius. Task defect: The task itself is wrong",
    );
    expect(page).toContain("AGENTS.md, put in the agent's workspace before it starts");
    expect(page).toContain("# Use v3");
    expect(page).toContain("Now Not Found Proposed Use air-quality-api");
    expect(page).toContain(
      "Measured Can't be, by re-running agents: the change is in the product.",
    );
    expect(page).toContain(
      "Both of m's answers broke rules the fixer checks in code: quote not on the page",
    );
    expect(page).toContain("Not written For w the fix spend limit was reached");
  });

  it("says what to run when there are no fixes", async () => {
    const page = text(await renderPage(<FixesPage bundle={bundle({ fixes: null })} />));
    expect(page).toContain(
      `No fixes written yet. To write them, run shakedown fix --check ${CHECK_ID}`,
    );
  });
});

describe("Experiments", () => {
  it("shows both sides, the lift, whether it holds, and the runs", async () => {
    const html = await renderPage(<ExperimentsPage bundle={bundle()} />);
    const page = text(html);
    expect(page).toContain("Say that air quality has its own host. Improved: the lift holds");
    expect(page).toContain("Without the fix 1 / 4 passed");
    expect(page).toContain("With the fix 4 / 4 passed");
    expect(page).toContain("Lift +75 pts (95% interval +15 to +95)");
    expect(page).toContain("so it's an optimistic estimate");
    expect(page).toContain("Show today's air quality index 1 / 4 (25%) 4 / 4 (100%)");
    expect(page).toContain(
      "Met the fix 4 of 4 runs without it, 4 of 4 with it fetched the patched page",
    );
    expect(page).toContain("Repeats 2 per task, model and side");
    expect(page).toContain("Cost $0.0400, 3m 30s");
    expect(html).toContain(`href="${CHECK_URL}/runs/exp-fix-1"`);
    expect(html).toContain(`href="${CHECK_URL}/fixes#${FIX_ID}"`);
    expect(page).not.toContain("earlier version");
  });

  it("says when it counted only passes that didn't hit the API's error first (ADR 0079)", async () => {
    const saved = experiments();
    const [first] = saved.experiments;
    if (first?.status !== "measured") throw new Error("fixture");
    const page = text(
      await renderPage(
        <ExperimentsPage
          bundle={bundle({
            experiments: {
              ...saved,
              experiments: [{ ...first, measure: "pass_without_recovered_error" }],
            },
          })}
        />,
      ),
    );
    expect(page).toContain("With the fix 4 / 4 passed without hitting the API's error first");
  });

  it("warns when it measured an earlier version of the fix", async () => {
    const html = await renderPage(
      <ExperimentsPage bundle={bundle({ outdatedExperiments: [FIX_ID] })} />,
    );
    expect(html).toContain('role="alert"');
    expect(text(html)).toContain("This measured an earlier version of the fix");
  });

  it("shows a fix that made things worse in the accent colour", async () => {
    const b = bundle();
    const [record] = b.experiments?.experiments ?? [];
    if (record?.status !== "measured") throw new Error("fixture");
    record.outcome = "worse";
    const html = await renderPage(<ExperimentsPage bundle={b} />);
    expect(html).toMatch(/class="[^"]*border-accent text-accent[^"]*">Worse: the fix hurt/);
  });

  it("says what to run when no fix was measured", async () => {
    const page = text(await renderPage(<ExperimentsPage bundle={bundle({ experiments: null })} />));
    expect(page).toContain(
      `No fix measured yet. To measure them, run shakedown verify --check ${CHECK_ID}`,
    );
    const none = text(
      await renderPage(<ExperimentsPage bundle={bundle({ experiments: null, fixes: null })} />),
    );
    expect(none).toContain("No fix to measure yet.");
  });
});

describe("Compare", () => {
  it("lines up the headline numbers, the models and the causes, B against A", async () => {
    const page = text(await renderPage(<ComparePage a={bundle()} b={laterBundle()} />));
    expect(page).toMatch(/A open-meteo\.com\/en\/docs .* B open-meteo\.com\/en\/docs/);
    expect(page).toContain("Shakedown Score 54 90 +36 pts");
    expect(page).toContain("Pass rate 57% 83% +26 pts");
    expect(page).toContain("Runs 8 6 −2");
    expect(page).toContain("Took 1m 05s 50s −15s");
    expect(page).toContain("openrouter/openai/gpt-4.1-nano 33% not run —");
    expect(page).toContain("Docs gap 2 0 −2");
    expect(page).toContain("Task defect 1 0 −1");
  });

  it("compares a task only when both checks ran it word for word", async () => {
    const html = await renderPage(<ComparePage a={bundle()} b={laterBundle()} />);
    const page = text(html);
    expect(page).toContain("Print tomorrow's hourly temperature for Berlin 75% 100% +25 pts");
    expect(page).toContain(
      "Same id, but the prompt, checks or limits changed: not compared Show today's air quality index 33% in A, 50% in B",
    );
    expect(page).toContain("Only in B Find Berlin's coordinates 100%");
    expect(page).not.toMatch(/Show today's air quality index 33% 50%/);
    expect(page).not.toContain("Only in A");
    expect(page).toContain("1 of 3 tasks are the same in both");
    expect(html).toContain(`href="/checks/${LATER_ID}/tasks#geocode"`);
  });

  it("shows a change the wrong way in the accent colour", async () => {
    const worse = await renderPage(<ComparePage a={laterBundle()} b={bundle()} />);
    expect(worse).toMatch(/text-accent">−36 pts</);
    expect(worse).toMatch(/text-accent">\+2</); // more failed runs from a docs gap
    const better = await renderPage(<ComparePage a={bundle()} b={laterBundle()} />);
    expect(better).toMatch(/text-dim">\+36 pts</);
    // Runs and cost have no better direction.
    expect(better).toMatch(/text-dim">−2</);
  });

  it("says when causes can't be compared yet", async () => {
    const page = text(
      await renderPage(<ComparePage a={bundle({ analysis: null })} b={laterBundle()} />),
    );
    expect(page).toContain("Shown once both checks are analysed.");
  });

  it("is reached from the header, with both checks picked in the address", async () => {
    const html = await renderApp(`/compare?a=${CHECK_ID}&b=${LATER_ID}`, {
      reports: listing(),
      report: bundle(),
      others: [laterBundle()],
    });
    expect(html).toContain('href="/compare"');
    expect(html).toContain("Shakedown Score");
    expect(html).toContain(`href="/compare?a=${LATER_ID}&amp;b=${CHECK_ID}"`); // Swap
    expect(html).toMatch(/<option value="20261202-120000-open-meteo-com-0003" disabled="">/);
    expect(html).not.toContain("A and B are the same check.");
  });

  it("says when A and B are the same check", async () => {
    const html = await renderApp(`/compare?a=${CHECK_ID}&b=${CHECK_ID}`, {
      reports: listing(),
      report: bundle(),
    });
    expect(text(html)).toContain("A and B are the same check.");
  });

  it("explains what's missing when fewer than two checks can be read", async () => {
    const page = text(await renderApp("/compare", { reports: listing().slice(-2) }));
    expect(page).toContain("Nothing to compare yet");
    expect(page).toContain("shakedown check <docs url>");
  });
});

describe("Keyboard and filters", () => {
  it("marks each page's items for j and k, and the link Enter opens", async () => {
    const tasks = await renderPage(<TasksPage bundle={bundle()} />);
    expect(tasks.match(/<article id="[^"]+" data-nav="" tabindex="-1"/g)).toHaveLength(2);
    // Enter on a task opens its first run, not its first link (the docs page, in a new tab).
    expect(tasks.match(/<a data-nav-open="" [^>]*href="[^"]*\/runs\/run-[15]"/g)).toHaveLength(2);
    expect(tasks.match(/data-nav-open/g)).toHaveLength(2);

    const findings = await renderPage(<FindingsPage bundle={bundle()} />);
    expect(findings.match(/data-nav=""/g)).toHaveLength(2);
    // Enter opens a finding's first run, at its failure step.
    expect(findings).toMatch(/<a data-nav-open="" [^>]*href="[^"]*\/runs\/run-6#S\d+"/);
    expect(findings.match(/data-nav-open/g)).toHaveLength(2);

    const fixesHtml = await renderPage(<FixesPage bundle={bundle()} />);
    expect(fixesHtml).toMatch(
      /<a data-nav-open="" [^>]*href="[^"]*\/experiments#docs-gap-3f2a1c9e-patch"/,
    );

    const experimentsHtml = await renderPage(<ExperimentsPage bundle={bundle()} />);
    expect(experimentsHtml).toMatch(
      /<a data-nav-open="" [^>]*href="[^"]*\/fixes#docs-gap-3f2a1c9e-patch"/,
    );

    const overview = await renderApp(CHECK_URL, { reports: listing(), report: bundle() });
    expect(overview.match(/<tr data-nav="" tabindex="-1">/g)).toHaveLength(2);
    expect(overview.match(/<a data-nav-open="" [^>]*href="[^"]*\/tasks#/g)).toHaveLength(2);

    const run = await renderPage(<RunPage bundle={bundle()} run={runDetail()} />);
    expect(run).toMatch(/<li id="S0" data-nav="" tabindex="-1"/);
  });

  it("gives each list a filter box that / focuses, when there's more than one item", async () => {
    const tasks = await renderPage(<TasksPage bundle={bundle()} />);
    expect(tasks).toContain('type="search" data-filter="" aria-label="Filter tasks"');
    const findings = await renderPage(<FindingsPage bundle={bundle()} />);
    expect(findings).toContain('aria-label="Filter findings"');
    const run = await renderPage(<RunPage bundle={bundle()} run={runDetail()} />);
    expect(run).toContain('aria-label="Filter steps"');
    expect(await renderPage(<FixesPage bundle={bundle()} />)).toContain(
      'aria-label="Filter fixes"',
    );
    // One fix: nothing to filter.
    const all = fixes();
    const one = await renderPage(
      <FixesPage bundle={bundle({ fixes: { ...all, fixes: all.fixes.slice(0, 1) } })} />,
    );
    expect(one).not.toContain("data-filter");
  });

  it("keeps the shortcuts overlay closed until ? is pressed", async () => {
    const html = await renderApp(CHECK_URL, { reports: listing(), report: bundle() });
    expect(html).not.toContain('role="dialog"');
  });
});

describe("share pages", () => {
  const SHARED = `${SHARE_BASE}/checks/${CHECK_ID}`;

  it("say they're a shared, redacted report, and leave out the check picker and Compare", async () => {
    const html = await renderShare(SHARED, shareBundle());
    const page = text(html);
    expect(page).toContain("Shared report");
    expect(page).toMatch(/Shared 2026-12-06 \d\d:\d\d with Shakedown 0\.5\.0\./);
    expect(page).toContain("Keys, tokens, emails and local paths were redacted");
    expect(page).toContain("54 / 100");
    expect(page).toContain("Not available for a single shared check.");
    expect(html).not.toContain("<select");
    expect(page).not.toContain("Compare");
  });

  it("link within the share's folder", async () => {
    const html = await renderShare(SHARED, shareBundle());
    expect(html).toContain(`href="${SHARED}/tasks"`);
    expect(html).toContain(`href="${SHARE_BASE}/"`);
    const tasks = await renderShare(`${SHARED}/tasks`, shareBundle());
    expect(tasks).toContain(`href="${SHARED}/runs/run-6"`);
  });

  it("show a run from the bundle", async () => {
    const page = text(await renderShare(`${SHARED}/runs/run-6`, shareBundle()));
    expect(page).toContain("Show today's air quality index ✗ Failed");
    expect(page).toContain("2 requests to the model provider (openrouter.ai)");
  });

  it("never tell the reader to run a shakedown command, in any state a local page would", async () => {
    const COMMAND = /shakedown (analyze|fix|verify|check|share|view)\b/;
    const states = [
      bundle(),
      bundle({ analysis: null, fixes: null, experiments: null }),
      bundle({ fixes: null, experiments: null }),
      bundle({ experiments: null }),
      bundle({ outdatedExperiments: [FIX_ID] }),
      bundle({ analysis: analysis(undefined) }),
    ];
    const tabs = ["", "/tasks", "/findings", "/fixes", "/experiments", "/runs/run-6"];
    let named = 0;
    for (const report of states) {
      for (const tab of tabs) {
        // Each of these states does name a command locally...
        const local = text(
          await renderApp(`${CHECK_URL}${tab}`, { report, run: runDetail(), reports: listing() }),
        );
        if (COMMAND.test(local)) named++;
        // ...and never on a share page.
        const page = text(await renderShare(`${SHARED}${tab}`, shareBundle(report)));
        expect(page, `${tab} ${JSON.stringify(report.analysis === null)}`).not.toMatch(COMMAND);
        expect(page).toContain("Shared report");
      }
    }
    expect(named).toBeGreaterThanOrEqual(10);
  });

  it("explain that Compare needs two checks", async () => {
    const page = text(await renderShare(`${SHARE_BASE}/compare`, shareBundle()));
    expect(page).toContain("Compare isn't available here");
    expect(page).toContain("Go to the shared check");
  });
});
