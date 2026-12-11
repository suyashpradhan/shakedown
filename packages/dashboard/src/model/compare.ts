import type {
  FindingCategory,
  ReportBundle,
  ReportListing,
  ReportTask,
} from "@shakedownhq/schemas";
import { checkDurationMs, hostOf, modelRows, taskRows } from "./derive.js";

// Two checks side by side (ADR 0054): before and after a docs change, or two
// sets of models. Headline numbers and models always line up. Tasks line up
// only when both checks ran the same task: the same id and the same content.

/** A number in each check, and B minus A when both have one. */
export interface Pair {
  a: number | null;
  b: number | null;
  change: number | null;
}

/**
 * A pair of pass rates. The change is between the whole percentages shown,
 * so 33% and 67% differ by 34 points, not by the 33.3 the raw shares give.
 */
function ratePair(a: number | null | undefined, b: number | null | undefined): Pair {
  const p = pair(a, b);
  if (p.a === null || p.b === null) return p;
  return { ...p, change: (Math.round(p.b * 100) - Math.round(p.a * 100)) / 100 };
}

function pair(a: number | null | undefined, b: number | null | undefined): Pair {
  const x = a ?? null;
  const y = b ?? null;
  return { a: x, b: y, change: x !== null && y !== null ? y - x : null };
}

export interface Headline {
  score: Pair;
  passRate: Pair;
  runs: Pair;
  docsPagesRead: Pair;
  passedWithoutDocs: Pair;
  costUsd: Pair;
  durationMs: Pair;
}

export function headline(a: ReportBundle, b: ReportBundle): Headline {
  return {
    score: pair(a.analysis?.score?.value, b.analysis?.score?.value),
    passRate: ratePair(a.check.passRate, b.check.passRate),
    runs: pair(a.check.runs.length, b.check.runs.length),
    docsPagesRead: pair(a.check.docsPagesRead, b.check.docsPagesRead),
    passedWithoutDocs: pair(a.check.passedWithoutDocs, b.check.passedWithoutDocs),
    costUsd: pair(a.check.costUsd.total, b.check.costUsd.total),
    durationMs: pair(checkDurationMs(a.check), checkDurationMs(b.check)),
  };
}

export interface ModelPair {
  model: string;
  passRate: Pair;
  /** Runs of this model in each check; 0 when it wasn't one of the check's models. */
  runs: { a: number; b: number };
}

/** Every model of either check, in A's order then B's new ones. */
export function modelPairs(a: ReportBundle, b: ReportBundle): ModelPair[] {
  const left = new Map(modelRows(a).map((r) => [r.model, r]));
  const right = new Map(modelRows(b).map((r) => [r.model, r]));
  const models = [...new Set([...left.keys(), ...right.keys()])];
  return models.map((model) => {
    const x = left.get(model);
    const y = right.get(model);
    return {
      model,
      passRate: ratePair(x?.passRate, y?.passRate),
      runs: { a: x?.runs ?? 0, b: y?.runs ?? 0 },
    };
  });
}

export type TaskMatch =
  /** Both checks ran this task, word for word. */
  | { kind: "same"; taskId: string; title: string; passRate: Pair }
  /** The same id, but the prompt, checks or limits differ: not comparable. */
  | { kind: "changed"; taskId: string; title: string; passRate: Pair }
  | { kind: "only_a" | "only_b"; taskId: string; title: string; passRate: number | null };

/**
 * Each task of either check, matched by id and content. A task whose files
 * couldn't be read in either check can't be shown to be the same, so it
 * counts as changed.
 */
export function taskMatches(a: ReportBundle, b: ReportBundle): TaskMatch[] {
  const left = new Map(taskRows(a).map((r) => [r.taskId, r]));
  const right = new Map(taskRows(b).map((r) => [r.taskId, r]));
  const ids = [...new Set([...left.keys(), ...right.keys()])];
  return ids.map((taskId): TaskMatch => {
    const x = left.get(taskId);
    const y = right.get(taskId);
    if (x && y) {
      const same = x.task !== undefined && y.task !== undefined && sameTask(x.task, y.task);
      return {
        kind: same ? "same" : "changed",
        taskId,
        title: y.title,
        passRate: ratePair(x.passRate, y.passRate),
      };
    }
    const row = (x ?? y) as NonNullable<typeof x>;
    return { kind: x ? "only_a" : "only_b", taskId, title: row.title, passRate: row.passRate };
  });
}

/** The same prompt, checks, limits and rubric: a run of one says something about the other. */
export function sameTask(x: ReportTask, y: ReportTask): boolean {
  return x.prompt === y.prompt && canonical(x.manifest) === canonical(y.manifest);
}

/** JSON with object keys sorted, so key order can't make equal manifests differ. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    v !== null && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([p], [q]) => p.localeCompare(q)))
      : v,
  );
}

export interface CategoryPair {
  category: FindingCategory;
  /**
   * Runs the category's findings explain in each check, each run once. They
   * include passes that hit the API's error first (ADR 0084).
   */
  runs: { a: number; b: number };
}

/** Runs by cause in each check, for categories either has. */
export function categoryPairs(a: ReportBundle, b: ReportBundle): CategoryPair[] {
  const count = (bundle: ReportBundle) => {
    const runs = new Map<FindingCategory, Set<string>>();
    for (const f of bundle.analysis?.findings ?? []) {
      const ids = runs.get(f.category) ?? new Set<string>();
      for (const r of f.runs) ids.add(r.runId);
      runs.set(f.category, ids);
    }
    return new Map([...runs].map(([category, ids]) => [category, ids.size]));
  };
  const left = count(a);
  const right = count(b);
  const categories = [...new Set([...left.keys(), ...right.keys()])];
  return categories.map((category) => ({
    category,
    runs: { a: left.get(category) ?? 0, b: right.get(category) ?? 0 },
  }));
}

/** What makes the comparison less than like for like, in words. */
export function differences(a: ReportBundle, b: ReportBundle): string[] {
  const notes: string[] = [];
  if (hostOf(a.check.startUrl) !== hostOf(b.check.startUrl)) {
    notes.push("They check different sites, so their numbers measure different docs.");
  }
  const models = (x: ReportBundle) => x.check.models.map((m) => m.id).join(", ");
  if (models(a) !== models(b))
    notes.push(`Different models: ${models(a)} in A, ${models(b)} in B.`);
  if (a.check.repeats !== b.check.repeats) {
    notes.push(`Different repeats: ${a.check.repeats} in A, ${b.check.repeats} in B.`);
  }
  if (a.check.judge !== b.check.judge) {
    notes.push(
      `The judge was ${a.check.judge ? "on" : "off"} in A and ${b.check.judge ? "on" : "off"} in B.`,
    );
  }
  const matches = taskMatches(a, b);
  const same = matches.filter((m) => m.kind === "same").length;
  if (same < matches.length) {
    notes.push(
      `${same} of ${matches.length} tasks are the same in both; pass rates over different tasks don't compare closely.`,
    );
  }
  return notes;
}

/**
 * What Compare opens with when the address names no checks: the newest
 * readable check as B, and as A the check of the same site before it, or else
 * the next newest. Undefined when fewer than two checks can be read.
 */
export function defaultPair(
  listing: readonly ReportListing[],
): { a: string; b: string } | undefined {
  const readable = listing.filter((l) => l.problem === undefined);
  const [newest, ...rest] = readable;
  if (newest === undefined || rest.length === 0) return undefined;
  const host = newest.startUrl === undefined ? undefined : hostOf(newest.startUrl);
  const before =
    rest.find((l) => l.startUrl !== undefined && hostOf(l.startUrl) === host) ?? rest[0];
  return before === undefined ? undefined : { a: before.checkId, b: newest.checkId };
}
