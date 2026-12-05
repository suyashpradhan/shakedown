import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  type CheckAnalysis,
  CheckAnalysisSchema,
  type CheckFixes,
  CheckFixesSchema,
  type CheckSession,
  type Finding,
  type FixRecord,
  type PageMap,
  PageMapSchema,
  parseOrThrow,
  type ReferenceSolution,
  ReferenceSolutionSchema,
  SCHEMA_VERSION,
  ShakedownError,
} from "@shakedown-dev/schemas";
import { ANALYSIS_FILE } from "../analyze/analysis.js";
import { writeAtomic } from "../atomic-write.js";
import { GENERATED_DIR, PAGES_FILE } from "../generate/generation.js";
import { readGeneration } from "../generate/review.js";
import { mapLimit } from "../map-limit.js";
import { loadTask } from "../tasks.js";
import { type Fixer, type FixTaskContext, planFix } from "./fixer.js";

// `shakedown fix` (ADR 0041): fixes for a check's findings, saved as
//
//   <outDir>/checks/<checkId>/fixes.json
//
// One record per finding. Fixing again replaces the records of the findings
// it was asked about and keeps the rest; records of findings a newer analysis
// no longer has are dropped.

export const FIXES_FILE = "fixes.json";
/** Fixer calls at the same time. */
export const FIX_CONCURRENCY = 3;

export type FixEvent =
  | { type: "fixing"; findings: number; fixable: number }
  | { type: "fixed"; record: FixRecord; done: number; of: number };

export interface FixCheckOptions {
  /** Where runs, generations and checks live: `.shakedown`. */
  outDir: string;
  /** `<outDir>/checks/<checkId>/` */
  checkDir: string;
  check: CheckSession;
  analysis: CheckAnalysis;
  fix: Fixer;
  /** Only these findings. Default: every finding. */
  findingIds?: readonly string[];
  /** At most this many fixable findings, best first. Findings with no fix ranked above them are recorded too. */
  limit?: number;
  now?: () => Date;
  onEvent?: (event: FixEvent) => void;
}

export interface CheckFixesResult {
  fixes: CheckFixes;
  /** The records written this time, in finding order. */
  records: FixRecord[];
  path: string;
}

/**
 * Writes fixes for the check's findings and saves them to `fixes.json`.
 *
 * @throws ShakedownError `INVALID_ARGUMENT` for a finding id the analysis doesn't have;
 *   `RUN_UNREADABLE` when the page map or an earlier `fixes.json` can't be parsed
 */
export async function fixCheck(options: FixCheckOptions): Promise<CheckFixesResult> {
  const { outDir, checkDir, check, analysis } = options;
  const now = options.now ?? (() => new Date());
  const emit = options.onEvent ?? (() => {});
  const generationDir = join(outDir, GENERATED_DIR, check.generationId);
  const pageMap = readPageMap(join(generationDir, PAGES_FILE));

  const findings = selectFindings(analysis, pageMap, options.findingIds, options.limit);
  const fixable = findings.filter(
    (f) => planFix(f, pageMap, analysis.summaries).kind !== "none",
  ).length;
  emit({ type: "fixing", findings: findings.length, fixable });

  const generation = existsSync(join(generationDir, "generation.json"))
    ? readGeneration(generationDir)
    : undefined;
  const contexts = new Map<string, FixTaskContext | undefined>();
  const contextOf = (taskId: string): FixTaskContext | undefined => {
    if (!contexts.has(taskId)) {
      contexts.set(taskId, loadContext(checkDir, generationDir, taskId, generation));
    }
    return contexts.get(taskId);
  };

  let done = 0;
  const records = await mapLimit(findings, FIX_CONCURRENCY, async (finding) => {
    const runIds = new Set(finding.runs.map((r) => r.runId));
    const record = await options.fix({
      finding,
      summaries: analysis.summaries.filter((s) => runIds.has(s.runId)),
      tasks: finding.tasks.flatMap((t) => {
        const context = contextOf(t.taskId);
        return context === undefined ? [] : [context];
      }),
      ...(pageMap === undefined ? {} : { pageMap }),
    });
    done += 1;
    emit({ type: "fixed", record, done, of: findings.length });
    return record;
  });

  const path = join(checkDir, FIXES_FILE);
  const earlier = readFixes(checkDir);
  const byFinding = new Map(earlier?.fixes.map((r) => [r.findingId, r]));
  for (const record of records) byFinding.set(record.findingId, record);
  const fixes = CheckFixesSchema.parse({
    schemaVersion: SCHEMA_VERSION,
    checkId: check.checkId,
    updatedAt: now().toISOString(),
    // In finding order; records for findings the analysis no longer has are dropped.
    fixes: analysis.findings.flatMap((f) => {
      const record = byFinding.get(f.id);
      return record === undefined ? [] : [record];
    }),
  });
  writeAtomic(path, `${JSON.stringify(fixes, null, 2)}\n`);
  return { fixes, records, path };
}

/** The findings to fix: those named, or the first `limit` fixable ones and any unfixable ranked above them. */
export function selectFindings(
  analysis: CheckAnalysis,
  pageMap: PageMap | undefined,
  findingIds?: readonly string[],
  limit?: number,
): Finding[] {
  if (findingIds !== undefined) {
    return findingIds.map((id) => {
      const finding = analysis.findings.find((f) => f.id === id);
      if (finding === undefined) {
        const known = analysis.findings.map((f) => f.id).join(", ") || "none";
        throw new ShakedownError(
          "INVALID_ARGUMENT",
          `no finding ${id} in check ${analysis.checkId}`,
          {
            hint: `Its findings: ${known}.`,
          },
        );
      }
      return finding;
    });
  }
  if (limit === undefined) return [...analysis.findings];
  const chosen: Finding[] = [];
  let fixable = 0;
  for (const finding of analysis.findings) {
    if (fixable >= limit) break;
    chosen.push(finding);
    if (planFix(finding, pageMap, analysis.summaries).kind !== "none") fixable += 1;
  }
  return chosen;
}

function loadContext(
  checkDir: string,
  generationDir: string,
  taskId: string,
  generation: ReturnType<typeof readGeneration> | undefined,
): FixTaskContext | undefined {
  let task: ReturnType<typeof loadTask>;
  try {
    task = loadTask(join(checkDir, "tasks", taskId));
  } catch (error) {
    if (error instanceof ShakedownError && error.category !== "internal") return undefined;
    throw error;
  }
  const why = generation?.tasks.find((t) => t.taskId === taskId)?.whyDocsNeeded;
  const solution = readSolution(generationDir, taskId);
  return {
    taskId,
    prompt: task.prompt,
    docsPages: task.manifest.docsPages,
    ...(why === undefined ? {} : { whyDocsNeeded: why }),
    ...(solution === undefined ? {} : { solution }),
  };
}

/** The task's reference solution from the latest attempt that has one, if it can be read. */
export function readSolution(generationDir: string, taskId: string): ReferenceSolution | undefined {
  if (!existsSync(generationDir)) return undefined;
  const attempts = readdirSync(generationDir, { withFileTypes: true })
    .flatMap((e) => {
      const n = /^attempt-(\d+)$/.exec(e.name)?.[1];
      return e.isDirectory() && n !== undefined ? [Number(n)] : [];
    })
    .sort((a, b) => b - a);
  for (const n of attempts) {
    const path = join(generationDir, `attempt-${n}`, "solutions", `${taskId}.json`);
    if (!existsSync(path)) continue;
    try {
      const parsed = ReferenceSolutionSchema.safeParse(JSON.parse(readFileSync(path, "utf8")));
      return parsed.success ? parsed.data : undefined;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new ShakedownError("RUN_UNREADABLE", `${path} is not valid JSON`, { cause: error });
  }
}

function readPageMap(path: string): PageMap | undefined {
  if (!existsSync(path)) return undefined;
  return parseOrThrow(PageMapSchema, readJson(path), { code: "RUN_UNREADABLE", source: path });
}

/**
 * The check's `analysis.json`.
 *
 * @throws ShakedownError `INVALID_ARGUMENT` when the check hasn't been analysed;
 *   `RUN_UNREADABLE` when the file can't be parsed
 */
export function readAnalysis(checkDir: string): CheckAnalysis {
  const path = join(checkDir, ANALYSIS_FILE);
  if (!existsSync(path)) {
    throw new ShakedownError("INVALID_ARGUMENT", `${checkDir} has no ${ANALYSIS_FILE}`, {
      hint: "Analyse the check first: shakedown analyze",
    });
  }
  return parseOrThrow(CheckAnalysisSchema, readJson(path), {
    code: "RUN_UNREADABLE",
    source: path,
  });
}

/** The check's `fixes.json`, if it has one. */
export function readFixes(checkDir: string): CheckFixes | undefined {
  const path = join(checkDir, FIXES_FILE);
  if (!existsSync(path)) return undefined;
  return parseOrThrow(CheckFixesSchema, readJson(path), { code: "RUN_UNREADABLE", source: path });
}
