import type {
  Agreement,
  CalibrationReport,
  CalibrationRun,
  JudgedCriterion,
  RunLabel,
} from "@shakedown-dev/schemas";

// How far the judge agrees with a person (ADR 0033). Each decision is yes or
// no: does this criterion, or this run, fail? The judge's `unsure` counts as
// not failing, because that's what it does to a verdict (ADR 0032).

/** One decision made by both: `true` means "fails". */
export interface Pair {
  human: boolean;
  judge: boolean;
}

/**
 * Share of agreement, and Cohen's kappa: how much better than chance it is,
 * given how often each side says "fails". Kappa is 1 for perfect agreement,
 * 0 for what chance would give, and undefined when both sides always give the
 * same answer (there's no chance to beat).
 */
export function agreement(pairs: readonly Pair[]): Agreement {
  const n = pairs.length;
  const falseFails = pairs.filter((p) => p.judge && !p.human).length;
  const misses = pairs.filter((p) => p.human && !p.judge).length;
  if (n === 0) return { n, agreement: null, kappa: null, falseFails, misses };
  const observed = (n - falseFails - misses) / n;
  const humanFails = pairs.filter((p) => p.human).length / n;
  const judgeFails = pairs.filter((p) => p.judge).length / n;
  const chance = humanFails * judgeFails + (1 - humanFails) * (1 - judgeFails);
  const kappa = chance === 1 ? null : (observed - chance) / (1 - chance);
  return { n, agreement: observed, kappa, falseFails, misses };
}

export interface JudgedRun {
  run: CalibrationRun;
  label: RunLabel;
  /** The judge's answers for the run. */
  criteria: readonly JudgedCriterion[];
}

/**
 * Compares the person's labels with the judge's answers. Only criteria the
 * person labelled count, at both levels: a run fails for the judge if it
 * answered `not_met` on any of them.
 */
export function compareLabels(
  runs: readonly JudgedRun[],
): Pick<CalibrationReport, "runLevel" | "criterionLevel" | "unsure" | "disagreements"> {
  const criterionPairs: Pair[] = [];
  const runPairs: Pair[] = [];
  const disagreements: CalibrationReport["disagreements"] = [];
  let unsure = 0;
  for (const { run, label, criteria } of runs) {
    const pairs: Pair[] = [];
    for (const labelled of label.criteria) {
      const answer = criteria.find((c) => c.id === labelled.id);
      if (answer === undefined) continue; // no longer a criterion of the task
      if (answer.answer === "unsure") unsure++;
      const pair = { human: labelled.answer === "not_met", judge: answer.answer === "not_met" };
      pairs.push(pair);
      if (answer.answer !== labelled.answer) {
        disagreements.push({
          runId: run.id,
          criterionId: labelled.id,
          human: labelled.answer,
          judge: answer.answer,
          rationale: answer.rationale,
        });
      }
    }
    criterionPairs.push(...pairs);
    if (pairs.length > 0) {
      runPairs.push({ human: pairs.some((p) => p.human), judge: pairs.some((p) => p.judge) });
    }
  }
  return {
    runLevel: agreement(runPairs),
    criterionLevel: agreement(criterionPairs),
    unsure,
    disagreements,
  };
}

/** Labels that contradict what a run was built to be: a planted cheat labelled `met`, say. */
export function labelMismatches(
  runs: readonly CalibrationRun[],
  labels: readonly RunLabel[],
): CalibrationReport["labelMismatches"] {
  return runs.flatMap((run) => {
    const label = labels.find((l) => l.runId === run.id);
    if (label === undefined) return [];
    return label.criteria.flatMap((c) => {
      const expected = run.expected[c.id];
      return expected !== undefined && expected !== c.answer
        ? [{ runId: run.id, criterionId: c.id, expected, human: c.answer }]
        : [];
    });
  });
}
