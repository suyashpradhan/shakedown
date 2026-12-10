// The pull request comment of Shakedown's GitHub Action (ADR 0076).
//
// Plain JavaScript with no dependencies, so the Action runs it with the Node
// that setup-node installs, without a build. The pure parts (rendering,
// comparing, deciding) are exported for tests; `main` talks to GitHub.

import { appendFileSync, existsSync, readFileSync } from "node:fs";

/** Marks the Action's own comment, so a new commit updates it instead of adding one. */
export const MARKER = "<!-- shakedown-action:comment -->";
const DATA_PREFIX = "<!-- shakedown-action:data ";
const DATA_SUFFIX = " -->";
const MAX_FINDINGS = 5;
const MAX_DIFF_CHARS = 6000;
/** GitHub refuses comments over 65536 characters. */
const MAX_COMMENT_CHARS = 60000;

/**
 * The parts of `shakedown check --json` the comment uses.
 * @typedef {{ check: any, analysis?: any, fixes?: any[], experiments?: any[] }} CheckJson
 * @typedef {{ score: number | null, passRate: number, sha?: string }} Snapshot
 */

/** The score, pass rate and cost of one check, as the comment compares them. */
export function snapshot(/** @type {CheckJson} */ result, /** @type {string=} */ sha) {
  const score = result.analysis?.score?.value;
  return {
    score: typeof score === "number" ? score : null,
    passRate: result.check.passRate,
    ...(sha === undefined ? {} : { sha }),
  };
}

/** The data the last comment saved, or undefined for none or a comment it can't read. */
export function readSaved(/** @type {string | undefined} */ body) {
  if (body === undefined) return undefined;
  const start = body.lastIndexOf(DATA_PREFIX);
  if (start === -1) return undefined;
  const end = body.indexOf(DATA_SUFFIX, start + DATA_PREFIX.length);
  if (end === -1) return undefined;
  try {
    const data = JSON.parse(body.slice(start + DATA_PREFIX.length, end));
    return data !== null && typeof data === "object" && "passRate" in data ? data : undefined;
  } catch {
    return undefined;
  }
}

/** `+12`, `-3`, `±0`. */
function signed(/** @type {number} */ n) {
  if (n === 0) return "±0";
  return n > 0 ? `+${n}` : `${n}`;
}

function percent(/** @type {number} */ rate) {
  return `${Math.round(rate * 100)}%`;
}

/**
 * Whether the Action should fail the job. Only when asked: a docs pull request
 * shouldn't go red because a model had a bad day.
 *
 * @param {{ score: number | null, baseline?: Snapshot, failBelow?: number, failOnDrop?: number }} input
 * @returns {string | undefined} why it fails, or undefined to pass
 */
export function failureReason({ score, baseline, failBelow, failOnDrop }) {
  if (failBelow !== undefined) {
    if (score === null) return `no score could be worked out, and fail-below is ${failBelow}`;
    if (score < failBelow) return `the score ${score} is below fail-below ${failBelow}`;
  }
  if (failOnDrop !== undefined && score !== null && typeof baseline?.score === "number") {
    const drop = baseline.score - score;
    if (drop >= failOnDrop) {
      return `the score dropped ${drop} points from the base branch's ${baseline.score}, and fail-on-drop is ${failOnDrop}`;
    }
  }
  return undefined;
}

function headline(/** @type {Snapshot} */ now, /** @type {Snapshot=} */ baseline) {
  if (now.score === null) {
    return `## Shakedown: no score (agents passed ${percent(now.passRate)} of runs)`;
  }
  if (typeof baseline?.score === "number") {
    const change = now.score - baseline.score;
    const arrow = change > 0 ? "▲" : change < 0 ? "▼" : "=";
    return `## Shakedown score: ${now.score} / 100 (${arrow} ${signed(change)} vs base branch)`;
  }
  return `## Shakedown score: ${now.score} / 100`;
}

function scoreCell(/** @type {Snapshot | undefined} */ s) {
  if (s === undefined) return "—";
  return s.score === null ? "no score" : String(s.score);
}

function findingLine(/** @type {any} */ finding, /** @type {number} */ index) {
  const runs = finding.runs.length;
  const where =
    finding.target.kind === "docs_page"
      ? ` on [${new URL(finding.target.url).pathname}](${finding.target.url})`
      : finding.target.kind === "task" || finding.target.kind === "unlocated"
        ? ` in task \`${finding.target.taskId}\``
        : "";
  const category = String(finding.category).replace(/_/g, " ");
  return `${index + 1}. **${escapeMarkdown(finding.title)}** · ${category}${where} · ${runs} ${runs === 1 ? "run" : "runs"}`;
}

function liftText(/** @type {any} */ experiment) {
  if (experiment === undefined) return "not measured";
  if (experiment.status !== "measured") return experiment.reason ?? "not measured";
  if (experiment.lift === null) return "not measured: an arm had no counted runs";
  const { baselineRate, fixRate, lift, low, high } = experiment.lift;
  const points = (/** @type {number} */ x) => signed(Math.round(x * 100));
  const verdict =
    experiment.outcome === "improved"
      ? "✅ improved"
      : experiment.outcome === "worse"
        ? "❌ worse"
        : "inconclusive";
  const what =
    experiment.measure === "pass_without_workaround"
      ? "passed without working around the docs"
      : experiment.measure === "pass_without_recovered_error"
        ? "passed without hitting the API's error first"
        : "passed";
  return `${percent(baselineRate)} → ${percent(fixRate)} of runs ${what} (${points(lift)} points, 95% interval ${points(low)} to ${points(high)}): ${verdict}`;
}

function fixBlock(/** @type {any} */ fix, /** @type {any[]} */ experiments) {
  const experiment = experiments.find((e) => e.fixId === fix.id);
  const lines = [`- **${escapeMarkdown(fix.summary)}**`, `  ${liftText(experiment)}`];
  const change = fix.change;
  if (change.kind === "docs_patch") {
    const diff =
      change.diff.length > MAX_DIFF_CHARS
        ? `${change.diff.slice(0, MAX_DIFF_CHARS)}\n… (cut; the full diff is in the check's fixes.json)`
        : change.diff;
    lines.push(
      `  <details><summary>Suggested change to ${escapeHtml(new URL(change.pageUrl).pathname)}</summary>`,
      "",
      fence(diff, "diff"),
      "",
      "  </details>",
    );
  } else if (change.kind === "agents_file") {
    lines.push(
      "  <details><summary>Suggested AGENTS.md</summary>",
      "",
      fence(change.content.slice(0, MAX_DIFF_CHARS), "markdown"),
      "",
      "  </details>",
    );
  } else {
    lines.push(`  Suggested error message: ${escapeMarkdown(change.proposed)}`);
  }
  return lines.join("\n");
}

/** A fenced block whose fence is longer than any backtick run inside it. */
function fence(/** @type {string} */ text, /** @type {string} */ lang) {
  const longest = Math.max(2, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const ticks = "`".repeat(longest + 1);
  return `${ticks}${lang}\n${text}\n${ticks}`;
}

function escapeMarkdown(/** @type {string} */ text) {
  return text.replace(/[<>]/g, (c) => (c === "<" ? "&lt;" : "&gt;")).replace(/\r?\n/g, " ");
}

function escapeHtml(/** @type {string} */ text) {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/**
 * The comment's markdown.
 *
 * @param {{
 *   result: CheckJson,
 *   sha?: string,
 *   baseline?: Snapshot,
 *   previous?: Snapshot,
 *   runUrl?: string,
 *   failure?: string,
 * }} input
 */
export function renderComment({ result, sha, baseline, previous, runUrl, failure }) {
  const now = snapshot(result, sha);
  const { check } = result;
  const findings = result.analysis?.findings ?? [];
  const fixes = (result.fixes ?? []).filter((f) => f.status === "proposed");
  const experiments = result.experiments ?? [];
  const tasks = check.tasks ?? [];

  const parts = [MARKER, headline(now, baseline), ""];
  parts.push(
    "| | Score | Runs passed |",
    "|---|---|---|",
    `| This commit${sha ? ` (\`${sha.slice(0, 7)}\`)` : ""} | ${scoreCell(now)} | ${percent(now.passRate)} |`,
    `| Base branch | ${scoreCell(baseline)} | ${baseline ? percent(baseline.passRate) : "—"} |`,
  );
  if (previous !== undefined) {
    parts.push(
      `| Previous commit${previous.sha ? ` (\`${previous.sha.slice(0, 7)}\`)` : ""} | ${scoreCell(previous)} | ${percent(previous.passRate)} |`,
    );
  }
  parts.push("");
  if (baseline === undefined) {
    parts.push(
      "_No result from the base branch yet: run this workflow on pushes to it, and later pull requests show the change._",
      "",
    );
  }
  const runs = check.runs.length;
  parts.push(
    `${tasks.length} ${tasks.length === 1 ? "task" : "tasks"} · ${runs} ${runs === 1 ? "run" : "runs"} · docs at ${check.startUrl} · cost $${check.costUsd.total.toFixed(2)}`,
    "",
  );
  if (failure !== undefined) parts.push(`**This check fails the job:** ${failure}.`, "");

  if (tasks.length > 0) {
    parts.push("<details><summary>Tasks</summary>", "", "| Task | Passed |", "|---|---|");
    for (const task of tasks) {
      parts.push(`| ${escapeMarkdown(task.title)} | ${task.pass} of ${task.runs} |`);
    }
    parts.push("", "</details>", "");
  }

  const leaky = tasks.filter((/** @type {any} */ t) => (t.promptLeaks?.length ?? 0) > 0);
  if (leaky.length > 0) {
    parts.push(
      `<details><summary>⚠ ${leaky.length} ${leaky.length === 1 ? "task" : "tasks"} may not catch a docs change</summary>`,
      "",
      `${leaky.length === 1 ? "Its prompt names" : "Their prompts name"} what the docs should teach, so the agent doesn't need the docs for it, and a change there can't fail ${leaky.length === 1 ? "the task" : "them"}:`,
      "",
      ...leaky.map(
        (/** @type {any} */ t) =>
          `- **${escapeMarkdown(t.title)}** (\`${t.taskId}\`): ${t.promptLeaks.map((/** @type {string} */ n) => `\`${n.replace(/`/g, "")}\``).join(", ")}`,
      ),
      "",
      "Describe the goal in the task's `prompt.md` instead, unless a developer would already know the name.",
      "",
      "</details>",
      "",
    );
  }

  // Passes that had to ignore the docs (ADR 0078) first: the pass rate hides them.
  const contradicted = findings.filter(
    (/** @type {any} */ f) => f.category === "docs_contradict_code",
  );
  // Findings whose runs all passed, after recovering from an API error (ADR 0079).
  const passed = new Set(
    check.runs
      .filter((/** @type {any} */ r) => r.status === "pass")
      .map((/** @type {any} */ r) => r.runId),
  );
  const recovered = findings.filter(
    (/** @type {any} */ f) =>
      f.category !== "docs_contradict_code" &&
      (f.runs ?? []).length > 0 &&
      f.runs.every((/** @type {any} */ r) => typeof r.runId === "string" && passed.has(r.runId)),
  );
  const failed = findings.filter(
    (/** @type {any} */ f) => f.category !== "docs_contradict_code" && !recovered.includes(f),
  );
  const unproved = check.unproved ?? [];
  if (unproved.length > 0) {
    parts.push(
      "### Tasks the docs couldn't support",
      "",
      "The task writer followed the docs and its own solution failed, so agents never ran these. Where the API refused, the docs likely say something it doesn't do:",
      "",
      ...unproved.map((/** @type {any} */ t) => {
        const pages = t.docsPages
          .map((/** @type {string} */ p) => `\`${new URL(p).pathname}\``)
          .join(", ");
        const r = t.refused;
        const why =
          r === undefined
            ? "its solution failed"
            : `\`${r.method} ${r.endpoint}\` → ${r.status}${r.code ? ` ${r.code}` : ""}: "${escapeMarkdown(r.message)}"`;
        return `- **${escapeMarkdown(t.title)}**${pages ? ` · ${pages}` : ""}: ${why}`;
      }),
      "",
    );
  }
  if (contradicted.length > 0) {
    parts.push(
      "### Docs that contradict the code",
      "",
      "Agents passed by reading the library's code, because these pages disagree with it. In their words:",
      "",
    );
    parts.push(...contradicted.slice(0, MAX_FINDINGS).map(findingLine));
    if (contradicted.length > MAX_FINDINGS) {
      parts.push(`\n…and ${contradicted.length - MAX_FINDINGS} more in the full report.`);
    }
    parts.push("");
  }
  if (recovered.length > 0) {
    parts.push(
      "### Errors agents had to recover from",
      "",
      "Agents passed, but only after the API refused a request these pages should have prevented:",
      "",
    );
    parts.push(...recovered.slice(0, MAX_FINDINGS).map(findingLine));
    if (recovered.length > MAX_FINDINGS) {
      parts.push(`\n…and ${recovered.length - MAX_FINDINGS} more in the full report.`);
    }
    parts.push("");
  }
  if (failed.length > 0) {
    parts.push("### Why agents failed", "");
    parts.push(...failed.slice(0, MAX_FINDINGS).map(findingLine));
    if (failed.length > MAX_FINDINGS) {
      parts.push(`\n…and ${failed.length - MAX_FINDINGS} more in the full report.`);
    }
    parts.push("");
  }
  if (fixes.length > 0) {
    parts.push("### Suggested fixes, tested", "");
    parts.push(...fixes.map((fix) => fixBlock(fix, experiments)));
    parts.push("");
  }
  if (check.stopReason) parts.push(`_Stopped early: ${escapeMarkdown(check.stopReason)}._`, "");
  parts.push(
    `<sub>[Shakedown](https://github.com/suyashpradhan/shakedown) ran coding agents on these docs${runUrl ? ` · [workflow run and full report](${runUrl})` : ""}. Agents vary run to run: read a few points of change as noise.</sub>`,
  );
  let body = parts.join("\n");
  if (body.length > MAX_COMMENT_CHARS) {
    body = `${body.slice(0, MAX_COMMENT_CHARS)}\n\n…cut to fit GitHub's limit; the full report is in the workflow run.`;
  }
  return `${body}\n${DATA_PREFIX}${JSON.stringify(now)}${DATA_SUFFIX}\n`;
}

// --- GitHub ---------------------------------------------------------------

/** @param {string} path @param {RequestInit & { token: string }} init */
async function github(path, { token, ...init }) {
  const api = process.env.GITHUB_API_URL ?? "https://api.github.com";
  const response = await fetch(`${api}${path}`, {
    ...init,
    headers: {
      accept: "application/vnd.github+json",
      authorization: `Bearer ${token}`,
      "x-github-api-version": "2022-11-28",
      ...(init.body ? { "content-type": "application/json" } : {}),
    },
  });
  if (!response.ok) {
    const text = await response.text();
    throw new Error(
      `GitHub answered ${response.status} to ${init.method ?? "GET"} ${path}: ${text.slice(0, 300)}`,
    );
  }
  return response.status === 204 ? undefined : response.json();
}

/** The Action's comment on the pull request, if there is one. */
async function findComment(
  /** @type {string} */ repo,
  /** @type {number} */ pr,
  /** @type {string} */ token,
) {
  for (let page = 1; page <= 10; page++) {
    const comments = await github(
      `/repos/${repo}/issues/${pr}/comments?per_page=100&page=${page}`,
      { token },
    );
    const mine = comments.find(
      (/** @type {any} */ c) => typeof c.body === "string" && c.body.startsWith(MARKER),
    );
    if (mine !== undefined) return mine;
    if (comments.length < 100) return undefined;
  }
  return undefined;
}

function input(/** @type {string} */ name) {
  const value = process.env[`INPUT_${name.toUpperCase().replace(/-/g, "_")}`]?.trim();
  return value === undefined || value === "" ? undefined : value;
}

function numberInput(/** @type {string} */ name) {
  const value = input(name);
  if (value === undefined) return undefined;
  const n = Number(value);
  if (!Number.isFinite(n)) throw new Error(`${name} must be a number, not "${value}"`);
  return n;
}

function readJson(/** @type {string | undefined} */ path) {
  if (path === undefined || !existsSync(path)) return undefined;
  return JSON.parse(readFileSync(path, "utf8"));
}

function setOutput(/** @type {string} */ name, /** @type {string} */ value) {
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${value}\n`);
}

/** Reads the check's JSON, comments on the pull request, and sets the outputs. */
export async function main() {
  const result = readJson(process.env.SHAKEDOWN_RESULT);
  if (result === undefined || result.check === undefined) {
    throw new Error(`no check result at ${process.env.SHAKEDOWN_RESULT}: see the check step's log`);
  }
  const baselineJson = readJson(process.env.SHAKEDOWN_BASELINE);
  const baseline = baselineJson?.check === undefined ? undefined : snapshot(baselineJson);
  const event = readJson(process.env.GITHUB_EVENT_PATH) ?? {};
  const pr = event.pull_request;
  const sha = pr?.head?.sha ?? process.env.GITHUB_SHA;
  const repo = process.env.GITHUB_REPOSITORY ?? "";
  const token = input("github-token");
  const runUrl = process.env.GITHUB_RUN_ID
    ? `${process.env.GITHUB_SERVER_URL ?? "https://github.com"}/${repo}/actions/runs/${process.env.GITHUB_RUN_ID}`
    : undefined;

  const now = snapshot(result, sha);
  const failure = failureReason({
    score: now.score,
    ...(baseline === undefined ? {} : { baseline }),
    ...(numberInput("fail-below") === undefined ? {} : { failBelow: numberInput("fail-below") }),
    ...(numberInput("fail-on-drop") === undefined
      ? {}
      : { failOnDrop: numberInput("fail-on-drop") }),
  });

  let existing;
  const comment = input("comment") !== "false" && pr !== undefined && token !== undefined;
  if (comment) existing = await findComment(repo, pr.number, token);
  const previous = readSaved(existing?.body);
  const body = renderComment({
    result,
    ...(sha === undefined ? {} : { sha }),
    ...(baseline === undefined ? {} : { baseline }),
    ...(previous === undefined ? {} : { previous }),
    ...(runUrl === undefined ? {} : { runUrl }),
    ...(failure === undefined ? {} : { failure }),
  });
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, body);
  if (comment) {
    const updated = existing
      ? await github(`/repos/${repo}/issues/comments/${existing.id}`, {
          token,
          method: "PATCH",
          body: JSON.stringify({ body }),
        })
      : await github(`/repos/${repo}/issues/${pr.number}/comments`, {
          token,
          method: "POST",
          body: JSON.stringify({ body }),
        });
    setOutput("comment-url", updated.html_url);
    console.log(`${existing ? "Updated" : "Posted"} ${updated.html_url}`);
  }
  setOutput("score", now.score === null ? "" : String(now.score));
  setOutput("pass-rate", String(now.passRate));
  if (baseline?.score != null && now.score !== null)
    setOutput("score-change", String(now.score - baseline.score));
  if (failure !== undefined) {
    console.log(`::error title=Shakedown::${failure}`);
    process.exitCode = 1;
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error) => {
    console.log(
      `::error title=Shakedown::${error instanceof Error ? error.message : String(error)}`,
    );
    process.exitCode = 1;
  });
}
