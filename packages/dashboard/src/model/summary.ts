import type { CheckAnalysis, Finding, Lift, ReportBundle } from "@shakedown-dev/schemas";
import type { CostLine } from "./derive.js";
import { experimentForFix, type ProposedFix } from "./findings.js";

// What a check found, and what was spent on it after `check` (ADR 0056):
// the Overview's "What it found" panel, the Findings page's count, and the
// cost panel's later spend.

/** Failed runs the analysis explained, and those it couldn't (budget ran out, a call failed). */
export function classifiedCounts(analysis: CheckAnalysis): { classified: number; skipped: number } {
  const skipped = analysis.classifications.filter((c) => c.status === "skipped").length;
  return { classified: analysis.classifications.length - skipped, skipped };
}

export interface BestLift {
  fix: ProposedFix;
  lift: Lift;
  outcome: "improved" | "worse" | "inconclusive";
}

export interface FoundSummary {
  /** The top findings, in the analysis's ranking. */
  top: Finding[];
  findings: number;
  /** Fixes proposed (not rejected, skipped or not fixable). */
  proposed: number;
  /** Proposed fixes measured as they are now (not an earlier version). */
  measured: number;
  /** The measured fix with the largest lift, if any has one. */
  best: BestLift | undefined;
  /** What to run next, when a stage is left: analyse, fix or verify. */
  next: { command: string; why: string } | undefined;
}

const TOP = 3;

/** What the check found, fixed and proved, for the Overview. */
export function foundSummary(bundle: ReportBundle): FoundSummary {
  const findings = bundle.analysis?.findings ?? [];
  const proposedFixes = (bundle.fixes?.fixes ?? []).filter(
    (f): f is ProposedFix => f.status === "proposed",
  );
  let measured = 0;
  let best: BestLift | undefined;
  for (const fix of proposedFixes) {
    const experiment = experimentForFix(bundle, fix.id);
    if (experiment === undefined || experiment.outdated) continue;
    const { record } = experiment;
    if (record.status !== "measured") continue;
    measured += 1;
    if (record.lift !== null && (best === undefined || record.lift.lift > best.lift.lift)) {
      best = { fix, lift: record.lift, outcome: record.outcome };
    }
  }
  return {
    top: findings.slice(0, TOP),
    findings: findings.length,
    proposed: proposedFixes.length,
    measured,
    best,
    next: nextStep(bundle, proposedFixes),
  };
}

function nextStep(bundle: ReportBundle, proposed: readonly ProposedFix[]): FoundSummary["next"] {
  const id = bundle.checkId;
  const failed = bundle.check.runs.some((r) => r.status === "fail" || r.status === "incomplete");
  if (bundle.analysis === null) {
    return failed
      ? { command: `shakedown analyze ${id}`, why: "To find out why runs failed" }
      : undefined;
  }
  const { skipped } = classifiedCounts(bundle.analysis);
  if (skipped > 0) {
    return {
      command: `shakedown analyze ${id} --budget 2`,
      why: `${skipped} failed ${skipped === 1 ? "run wasn't" : "runs weren't"} classified. To try again with a bigger budget`,
    };
  }
  const asked = new Set((bundle.fixes?.fixes ?? []).map((f) => f.findingId));
  if (bundle.analysis.findings.some((f) => !asked.has(f.id))) {
    return { command: `shakedown fix --check ${id}`, why: "To write fixes for the findings" };
  }
  const unmeasured = proposed.filter((f) => {
    if (!f.verifiable) return false;
    const experiment = experimentForFix(bundle, f.id);
    return experiment === undefined || experiment.outdated;
  });
  if (unmeasured.length > 0) {
    return {
      command: `shakedown verify --check ${id}`,
      why: `To measure ${unmeasured.length === 1 ? "the fix" : `the ${unmeasured.length} fixes`} not measured yet`,
    };
  }
  return undefined;
}

/**
 * Spend after `check`: `shakedown analyze`, `fix` or `verify` run on their
 * own. They don't touch `check.json`, whose total is only what `check` spent,
 * so what the files hold beyond `check.json`'s figure for the stage is later
 * spend. An analysis whose cost differs from the check's is a later one, and
 * all of it is new. Fixes and experiments written again replace earlier
 * records, so for them this is an estimate, never below zero.
 */
export function laterCosts(bundle: ReportBundle): CostLine[] {
  const own = bundle.check.costUsd;
  const lines: CostLine[] = [];
  const { analysis, fixes, experiments } = bundle;
  if (analysis !== null && analysis.costUsd !== own.analysis) {
    lines.push({ label: "Explaining failures", usd: analysis.costUsd });
  }
  const fixSpend = (fixes?.fixes ?? []).reduce(
    (sum, f) => sum + ("costUsd" in f ? f.costUsd : 0),
    0,
  );
  const laterFixes = fixSpend - (own.fixes ?? 0);
  if (laterFixes > 0) lines.push({ label: "Writing fixes", usd: laterFixes });
  const verifySpend = (experiments?.experiments ?? []).reduce(
    (sum, e) => sum + (e.status === "measured" ? e.costUsd : 0),
    0,
  );
  const laterVerify = verifySpend - (own.verify ?? 0);
  if (laterVerify > 0) lines.push({ label: "Testing fixes", usd: laterVerify });
  return lines;
}
