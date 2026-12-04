import type { RunLabel } from "@shakedown-dev/schemas";
import { buildEvidence } from "../judge/evidence.js";
import { criteriaFor, judgePrompt } from "../judge/judge.js";
import { RunStore } from "../run-store.js";
import {
  calibrationTask,
  judgeInputFor,
  readCalibrationSet,
  readLabels,
  writeLabels,
} from "./set.js";

// `shakedown label` (ADR 0033): a person answers, run by run and criterion by
// criterion, the questions the judge answers. They see exactly what the judge
// sees, and never the judge's answer or where the run came from.

export interface LabelIo {
  /** One line of input; `undefined` when input has ended (Ctrl+D). */
  ask: (question: string) => Promise<string | undefined>;
  print: (text: string) => void;
}

export interface LabelOptions {
  dir: string;
  io: LabelIo;
  /** Label runs that already have labels again. Default: only unlabelled runs. */
  relabel?: boolean;
}

export interface LabelOutcome {
  /** Runs labelled in this session. */
  labelled: number;
  /** Runs in the set still without a label. */
  remaining: number;
  /** The person quit before the end. */
  stopped: boolean;
}

const ANSWERS: Record<string, "met" | "not_met" | "skip" | "quit"> = {
  m: "met",
  met: "met",
  n: "not_met",
  "not met": "not_met",
  s: "skip",
  skip: "skip",
  q: "quit",
  quit: "quit",
};

/** Asks for labels and saves them after every run, so quitting keeps the work done. */
export async function labelRuns(options: LabelOptions): Promise<LabelOutcome> {
  const { dir, io } = options;
  const set = readCalibrationSet(dir);
  const labels = readLabels(dir);
  const isLabelled = (id: string) => labels.labels.some((l) => l.runId === id);
  const todo = set.runs.filter((run) => options.relabel === true || !isLabelled(run.id));
  const remaining = () => set.runs.filter((run) => !isLabelled(run.id)).length;

  let labelled = 0;
  for (const [i, run] of todo.entries()) {
    const task = calibrationTask(dir, run.taskId);
    const input = judgeInputFor(dir, run.id, task);
    io.print(
      `\n━━━ Run ${run.id} (${i + 1} of ${todo.length}) · task ${run.taskId}\n` +
        `Folder: ${new RunStore(dir).runDir(run.id)}\n\n` +
        `${judgePrompt(input, buildEvidence({ ...input, checks: task.manifest.checks }))}\n\n`,
    );

    const criteria: RunLabel["criteria"] = [];
    for (const criterion of criteriaFor(task.manifest)) {
      io.print(`${criterion.id}: ${criterion.criterion}\n`);
      const answer = await askAnswer(io);
      if (answer === "quit") return { labelled, remaining: remaining(), stopped: true };
      if (answer === "skip") continue;
      const note = (await io.ask("  Note (Enter for none): "))?.trim() ?? "";
      criteria.push({ id: criterion.id, answer, ...(note === "" ? {} : { note }) });
    }

    const label: RunLabel = { runId: run.id, labelledAt: new Date().toISOString(), criteria };
    labels.labels = [...labels.labels.filter((l) => l.runId !== run.id), label];
    writeLabels(dir, labels);
    labelled++;
  }
  return { labelled, remaining: remaining(), stopped: false };
}

async function askAnswer(io: LabelIo): Promise<"met" | "not_met" | "skip" | "quit"> {
  for (;;) {
    const line = await io.ask("  Met, not met, skip or quit? [m/n/s/q] ");
    if (line === undefined) return "quit";
    const answer = ANSWERS[line.trim().toLowerCase()];
    if (answer !== undefined) return answer;
    io.print("  Type m, n, s or q.\n");
  }
}
