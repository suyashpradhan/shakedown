import {
  type Finding,
  type FindingCategory,
  FindingCategorySchema,
  type FindingRun,
  type FixTarget,
  type RunClassification,
} from "@shakedownhq/schemas";
import { sha256Hex } from "../hash.js";
import { pageKey } from "./page-key.js";
import { codeNames } from "./worked-around.js";

// Clustering (ADR 0039): classified runs become findings by where their fix
// would go, decided in code. One finding is one fix target, so one fix and one
// experiment. Free and repeatable; no model call.

type Classified = Extract<RunClassification, { status: "classified" }>;
type Skipped = Extract<RunClassification, { status: "skipped" }>;

export interface ClusterOptions {
  /** Every run per task, failed or not, to show "3 of 3 runs" in each finding. */
  runsPerTask?: Readonly<Record<string, number>>;
}

export interface Clustered {
  /** Most runs first, then most tasks, then category order, then id. */
  findings: Finding[];
  /** Runs the classifier couldn't classify (a failed call or a spent budget). */
  unclassified: Skipped[];
}

export function clusterFindings(
  classifications: readonly RunClassification[],
  options: ClusterOptions = {},
): Clustered {
  const groups = new Map<
    string,
    { category: FindingCategory; target: FixTarget; members: Classified[] }
  >();
  const unclassified: Skipped[] = [];
  for (const c of classifications) {
    if (c.status === "skipped") {
      unclassified.push(c);
      continue;
    }
    const { key, target } = groupOf(c);
    const group = groups.get(key);
    if (group) group.members.push(c);
    else groups.set(key, { category: c.category, target, members: [c] });
  }

  const findings = [...groups.entries()].map(([key, group]) => toFinding(key, group, options));
  const order = FindingCategorySchema.options;
  findings.sort(
    (a, b) =>
      b.runs.length - a.runs.length ||
      b.tasks.length - a.tasks.length ||
      order.indexOf(a.category) - order.indexOf(b.category) ||
      a.id.localeCompare(b.id),
  );
  return { findings, unclassified };
}

/** The grouping key and fix target of one classified run. */
export function groupOf(c: Classified): { key: string; target: FixTarget } {
  if (c.category === "task_defect") {
    return { key: `task_defect|task|${c.taskId}`, target: { kind: "task", taskId: c.taskId } };
  }
  if (c.category === "environment") {
    const rule = c.source === "rule" && c.rule !== undefined ? c.rule : "model";
    return { key: `environment|setup|${rule}`, target: { kind: "setup", rule } };
  }
  if (c.docsPage !== undefined) {
    return {
      key: `${c.category}|page|${pageKey(c.docsPage)}`,
      target: { kind: "docs_page", url: c.docsPage },
    };
  }
  return {
    key: `${c.category}|unlocated|${c.taskId}`,
    target: { kind: "unlocated", taskId: c.taskId },
  };
}

function toFinding(
  key: string,
  group: { category: FindingCategory; target: FixTarget; members: Classified[] },
  { runsPerTask }: ClusterOptions,
): Finding {
  const { category, target, members } = group;
  const runs: FindingRun[] = perRun(members).sort(
    (a, b) => a.taskId.localeCompare(b.taskId) || a.runId.localeCompare(b.runId),
  );

  // Every cause is kept, from every classification, each with its runs once.
  const causes = new Map<string, string[]>();
  for (const c of members) {
    const ids = causes.get(c.rootCause) ?? [];
    if (!ids.includes(c.runId)) causes.set(c.rootCause, [...ids, c.runId]);
  }
  const rootCauses = [...causes.entries()]
    .map(([text, runIds]) => ({ text, runIds }))
    .sort((a, b) => b.runIds.length - a.runIds.length || a.text.localeCompare(b.text));

  const failedPerTask = new Map<string, number>();
  for (const r of runs) failedPerTask.set(r.taskId, (failedPerTask.get(r.taskId) ?? 0) + 1);
  const tasks = [...failedPerTask.entries()]
    .map(([taskId, failedRuns]) => {
      const total = runsPerTask?.[taskId];
      return { taskId, failedRuns, ...(total === undefined ? {} : { totalRuns: total }) };
    })
    .sort((a, b) => b.failedRuns - a.failedRuns || a.taskId.localeCompare(b.taskId));

  const count = (level: Classified["confidence"]) =>
    runs.filter((r) => r.confidence === level).length;

  return {
    id: `${category.replace(/_/g, "-")}-${sha256Hex(key).slice(0, 8)}`,
    category,
    target: target.kind === "docs_page" ? { kind: "docs_page", url: commonUrl(members) } : target,
    title: titleOf(category, rootCauses),
    rootCauses,
    runs,
    tasks,
    confidence: { high: count("high"), medium: count("medium"), low: count("low") },
    costUsd: members.reduce((sum, c) => sum + c.costUsd, 0),
  };
}

/**
 * One entry per run (ADR 0080). A passing run can hit several recovered errors
 * fixed on the same page, so one run can bring several classifications here.
 * Its earliest one leads, and the others' evidence is kept with it, so counts
 * ("2/2 runs") stay counts of runs.
 */
function perRun(members: readonly Classified[]): FindingRun[] {
  const byRun = new Map<string, Classified[]>();
  for (const c of members) byRun.set(c.runId, [...(byRun.get(c.runId) ?? []), c]);
  return [...byRun.values()].map((own) => {
    const sorted = [...own].sort(
      (a, b) => (a.failureStep ?? Infinity) - (b.failureStep ?? Infinity),
    );
    const first = sorted[0] as Classified;
    const evidence =
      sorted.length === 1 ? first.evidence : [...new Set(sorted.flatMap((c) => c.evidence))];
    return {
      runId: first.runId,
      taskId: first.taskId,
      confidence: first.confidence,
      source: first.source,
      ...(first.rule === undefined ? {} : { rule: first.rule }),
      rootCause: first.rootCause,
      ...(first.failureStep === undefined ? {} : { failureStep: first.failureStep }),
      evidence,
    };
  });
}

/**
 * The most common root cause. For docs that contradict the code, each root
 * cause is an agent's own sentence, worded differently every run, so the one
 * naming the most code (`variant`, `data-tone`) says the most; ties go to the
 * most common (ADR 0078).
 */
function titleOf(
  category: FindingCategory,
  rootCauses: ReadonlyArray<{ text: string; runIds: string[] }>,
): string {
  if (category !== "docs_contradict_code") return rootCauses[0]?.text ?? "";
  const [best] = [...rootCauses].sort(
    (a, b) => codeNames(b.text).length - codeNames(a.text).length,
  );
  return best?.text ?? "";
}

/** The URL most runs named for the page (they may differ by `.md` or a slash). */
function commonUrl(members: readonly Classified[]): string {
  const counts = new Map<string, number>();
  for (const c of members) {
    if (c.docsPage !== undefined) counts.set(c.docsPage, (counts.get(c.docsPage) ?? 0) + 1);
  }
  const [best] = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  return best?.[0] ?? "";
}
