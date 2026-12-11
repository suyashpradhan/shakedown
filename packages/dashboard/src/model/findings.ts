import type {
  ExperimentRecord,
  Finding,
  FindingCategory,
  FixRecord,
  Lift,
  ReportBundle,
} from "@shakedownhq/schemas";
import { site, when } from "./format.js";
import { categoryLabel } from "./run.js";

// What the Findings, Fixes and Experiments pages show, worked out from the
// bundle: which fix belongs to which finding, which experiment to which fix,
// and the text the copy buttons put on the clipboard.

export type ProposedFix = Extract<FixRecord, { status: "proposed" }>;

/** Categories that are about Shakedown's task or sandbox, not the docs (ADR 0038). */
const NOT_THE_DOCS: ReadonlySet<FindingCategory> = new Set(["task_defect", "environment"]);

export interface CategoryGroup {
  category: FindingCategory;
  /** True for task defects and sandbox trouble, which never count against the docs. */
  notTheDocs: boolean;
  findings: Finding[];
}

/**
 * Findings grouped by category, keeping the analysis's ranking: a category
 * comes where its first finding ranked. Categories about the docs come first.
 */
export function groupFindings(findings: readonly Finding[]): CategoryGroup[] {
  const groups = new Map<FindingCategory, CategoryGroup>();
  for (const finding of findings) {
    const group = groups.get(finding.category) ?? {
      category: finding.category,
      notTheDocs: NOT_THE_DOCS.has(finding.category),
      findings: [],
    };
    group.findings.push(finding);
    groups.set(finding.category, group);
  }
  const all = [...groups.values()];
  return [...all.filter((g) => !g.notTheDocs), ...all.filter((g) => g.notTheDocs)];
}

/** What the fixer did for a finding, if it was asked. */
export function fixForFinding(bundle: ReportBundle, findingId: string): FixRecord | undefined {
  return bundle.fixes?.fixes.find((f) => f.findingId === findingId);
}

export function findingOf(bundle: ReportBundle, findingId: string): Finding | undefined {
  return bundle.analysis?.findings.find((f) => f.id === findingId);
}

/** The anchor a fix record has on the Fixes page: its id, or its finding's when it has none. */
export function fixAnchor(fix: FixRecord): string {
  return fix.status === "proposed" ? fix.id : fix.findingId;
}

export interface FixExperiment {
  record: ExperimentRecord;
  /** The experiment ran an earlier version of the fix, or the fix is gone (the server decides). */
  outdated: boolean;
}

/** The experiment on a fix, if one was run. */
export function experimentForFix(bundle: ReportBundle, fixId: string): FixExperiment | undefined {
  const record = bundle.experiments?.experiments.find((e) => e.fixId === fixId);
  if (record === undefined) return undefined;
  return { record, outdated: bundle.outdatedExperiments.includes(fixId) };
}

/** "+40 pts (95% interval +4 to +69)". */
export function liftText(lift: Lift): string {
  return `${points(lift.lift)} pts (95% interval ${points(lift.low)} to ${points(lift.high)})`;
}

function points(share: number): string {
  const n = Math.round(share * 100);
  return n > 0 ? `+${n}` : n < 0 ? `−${Math.abs(n)}` : "0";
}

/** Where a finding's fix goes, in words. */
export function targetText(finding: Finding): string {
  switch (finding.target.kind) {
    case "docs_page":
      return finding.target.url;
    case "unlocated":
      return "no docs page named";
    case "task":
      return `the task ${finding.target.taskId}`;
    case "setup":
      // A rejected key is the project's own key, not Shakedown's (ADR 0083).
      return finding.target.rule === "rejected_key"
        ? "the project's key (rule rejected_key)"
        : `Shakedown's setup (rule ${finding.target.rule})`;
  }
}

/**
 * Where a fixer citation points: `R2.S66` is step 66 of the finding's second
 * run, as the fixer was shown them (`fix/fixer.ts`). Undefined for docs pages,
 * tasks and the reference solution, which aren't pages here.
 */
export function fixCitation(
  label: string,
  finding: Finding | undefined,
): { runId: string; step: number } | undefined {
  const match = /^R(\d+)\.S(\d+)$/.exec(label);
  if (!match || finding === undefined) return undefined;
  const run = finding.runs[Number(match[1]) - 1];
  return run === undefined ? undefined : { runId: run.runId, step: Number(match[2]) };
}

/** What "Copy patch" puts on the clipboard: the diff, the file, or the message. */
export function patchText(fix: ProposedFix): string {
  switch (fix.change.kind) {
    case "docs_patch":
      return fix.change.diff;
    case "agents_file":
      return fix.change.content;
    case "error_message":
      return fix.change.proposed;
  }
}

/** A code fence longer than any run of backticks in the text, so the text can't close it. */
export function fence(text: string, info = ""): string {
  const longest = Math.max(0, ...[...text.matchAll(/`+/g)].map((m) => m[0].length));
  const ticks = "`".repeat(Math.max(3, longest + 1));
  return `${ticks}${info}\n${text.replace(/\n$/, "")}\n${ticks}`;
}

/** What "Copy as GitHub issue" puts on the clipboard: a title line, a blank line, a markdown body. */
/**
 * `text` as inline code, with a run of backticks longer than any inside it,
 * and spaces when it starts or ends with one (CommonMark's rule).
 */
export function inlineCode(text: string): string {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const ticks = "`".repeat(longest + 1);
  const pad = longest > 0 ? " " : "";
  return `${ticks}${pad}${text}${pad}${ticks}`;
}

export function issueMarkdown(bundle: ReportBundle, fix: ProposedFix): string {
  const finding = findingOf(bundle, fix.findingId);
  const lines: string[] = [fix.summary, ""];
  lines.push(
    `Found by Shakedown, which runs coding agents against the docs, in a check of ${site(bundle.check.startUrl)} on ${when(bundle.check.startedAt)} (\`${bundle.checkId}\`).`,
    "",
  );
  if (finding) {
    const failed = finding.tasks.reduce((n, t) => n + t.failedRuns, 0);
    lines.push(
      "### What agents got wrong",
      "",
      `**${categoryLabel(finding.category)}:** ${finding.title}`,
      "",
    );
    lines.push(
      `${failed} failed ${failed === 1 ? "run" : "runs"} across ${finding.tasks.length} ${finding.tasks.length === 1 ? "task" : "tasks"}:`,
    );
    for (const t of finding.tasks) {
      lines.push(
        `- \`${t.taskId}\`: ${t.failedRuns}${t.totalRuns ? ` of ${t.totalRuns}` : ""} runs`,
      );
    }
    lines.push("");
  }
  lines.push("### Proposed change", "");
  switch (fix.change.kind) {
    case "docs_patch":
      lines.push(`On ${fix.change.pageUrl}:`, "", fence(fix.change.diff, "diff"));
      break;
    case "agents_file":
      lines.push(
        "An `AGENTS.md` for agents working with this API:",
        "",
        fence(fix.change.content, "markdown"),
      );
      break;
    case "error_message":
      lines.push(
        `When a request is ${inlineCode(fix.change.request)}, the API answers:`,
        "",
        fence(fix.change.current),
        "",
        "It could say:",
        "",
        fence(fix.change.proposed),
      );
      break;
  }
  lines.push("", "### Why", "", fix.rationale, "", "### Measured", "");
  lines.push(measuredText(bundle, fix));
  return `${lines.join("\n")}\n`;
}

function measuredText(bundle: ReportBundle, fix: ProposedFix): string {
  if (!fix.verifiable) return "Not measurable by re-running agents: the change is in the product.";
  const experiment = experimentForFix(bundle, fix.id);
  if (experiment === undefined || experiment.outdated) return "Not measured yet.";
  const { record } = experiment;
  if (record.status !== "measured") return `Not measured: ${record.reason}`;
  const { baseline, fix: withFix } = record;
  const result = record.lift === null ? "no lift could be computed" : liftText(record.lift);
  return `Agents passed ${baseline.passed} of ${baseline.counted} runs without the change and ${withFix.passed} of ${withFix.counted} with it: ${result}, ${record.outcome}. Measured on the tasks the fix was written from, so it's an optimistic estimate.`;
}

/**
 * How a finding's runs of one task ended, in words (ADR 0084). A finding can
 * explain passes too: a run that hit the API's error and then got it right, or
 * one that worked around wrong docs. Calling those "failed" contradicts the
 * pass rate on the same page.
 */
export function taskRunsText(
  bundle: ReportBundle,
  finding: Finding,
  task: Finding["tasks"][number],
): string {
  const status = new Map(bundle.check.runs.map((r) => [r.runId, r.status]));
  const runs = finding.runs.filter((r) => r.taskId === task.taskId);
  const failed = runs.filter((r) => status.get(r.runId) !== "pass").length;
  const passed = runs.length - failed;
  const of = task.totalRuns === undefined ? "" : ` of ${task.totalRuns}`;
  const runsWord = (n: number) => (n === 1 && of === "" ? "run" : "runs");
  const passedHow =
    finding.category === "docs_contradict_code"
      ? "passed by working around the docs"
      : "passed after wrong requests";
  if (failed === 0) return `${passed}${of} ${runsWord(passed)} ${passedHow}`;
  if (passed === 0) return `${failed}${of} ${runsWord(failed)} failed`;
  return `${failed}${of} ${runsWord(failed)} failed, ${passed} ${passedHow}`;
}

/** The distinct runs a set of findings explains, split by how they ended (ADR 0084). */
export function explainedRuns(
  bundle: ReportBundle,
  findings: readonly Finding[],
): { failed: number; passed: number } {
  const status = new Map(bundle.check.runs.map((r) => [r.runId, r.status]));
  const ids = new Set(findings.flatMap((f) => f.runs.map((r) => r.runId)));
  let failed = 0;
  for (const id of ids) if (status.get(id) !== "pass") failed++;
  return { failed, passed: ids.size - failed };
}

/** The Findings page's first line: how many findings, explaining which runs (ADR 0084). */
export function introText(bundle: ReportBundle): string {
  const findings = bundle.analysis?.findings ?? [];
  const { failed, passed } = explainedRuns(bundle, findings);
  const n = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;
  const parts = [
    ...(failed > 0 || passed === 0 ? [n(failed, "failed run", "failed runs")] : []),
    ...(passed > 0
      ? [`${n(passed, "run that passed", "runs that passed")} after wrong requests`]
      : []),
  ];
  return `${n(findings.length, "finding", "findings")} explaining ${parts.join(" and ")}, ranked by how many runs each explains.`;
}
