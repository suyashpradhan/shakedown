import { describe, expect, it } from "vitest";
import { analysis, bundle, CHECK_ID, listing, SCORE } from "../testing/fixtures.js";
import { renderApp, renderPage, text } from "../testing/render.js";
import { OverviewPage } from "./Overview.js";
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
    expect(page).toContain("Passed without docs 1: the model may already know this API");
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
