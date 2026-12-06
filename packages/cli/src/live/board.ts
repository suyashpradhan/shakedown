import type { PlannedRun, RunEvent, VerdictStatus } from "@shakedown-dev/core";
import { duration, painter, VERDICT_MARKS } from "../format.js";

// The live view's state (ADR 0049): one row per task (and per experiment arm),
// one mark per planned run, the last thing a running agent did, elapsed time
// and running cost. Pure: it takes run events and returns lines of text, so
// it's tested without a terminal. The Ink component only draws the lines.

export type RunMark = "pending" | "running" | "judging" | VerdictStatus;

interface Entry {
  row: number;
  mark: RunMark;
  /** The agent's cost so far; the agent's and judge's cost once finished. */
  costUsd: number;
  activity?: string;
  /** When it last changed, in event order: the row shows its newest running run. */
  touched: number;
}

const LABEL_MAX = 40;

export class LiveBoard {
  readonly title: string;
  readonly startedAt: number;
  private readonly labels: string[] = [];
  private readonly entries: Entry[] = [];
  private readonly runIds = new Map<string, number>();
  private clock = 0;

  constructor(runs: readonly PlannedRun[], startedAt: number) {
    this.startedAt = startedAt;
    this.title = title(runs);
    for (const run of runs) {
      const label = rowLabel(run);
      let row = this.labels.indexOf(label);
      if (row === -1) row = this.labels.push(label) - 1;
      this.entries.push({ row, mark: "pending", costUsd: 0, touched: 0 });
    }
  }

  get total(): number {
    return this.entries.length;
  }

  apply(event: RunEvent): void {
    if (event.type === "started") {
      // `position` is the run's place in the plan, counted from 1.
      const index = event.position - 1;
      const entry = this.entries[index];
      if (entry === undefined) return;
      this.runIds.set(event.runId, index);
      this.touch(entry, { mark: "running" });
    } else if (event.type === "progress") {
      const entry = this.entry(event.runId);
      if (entry === undefined) return;
      this.touch(entry, {
        costUsd: event.costUsd,
        ...(event.activity === undefined ? {} : { activity: event.activity }),
      });
    } else if (event.type === "judging") {
      const entry = this.entry(event.runId);
      if (entry !== undefined)
        this.touch(entry, { mark: "judging", activity: "the judge is reading the run" });
    } else if (event.type === "finished") {
      const entry = this.entry(event.runId);
      if (entry !== undefined) {
        this.touch(entry, {
          mark: event.verdict.status,
          costUsd: event.costUsd + event.judgeCostUsd,
        });
      }
    }
  }

  /** The title, a line per row, and the totals. */
  lines(now: number, color: boolean): string[] {
    const paint = painter(color);
    const width = Math.min(LABEL_MAX, Math.max(0, ...this.labels.map((l) => l.length)));
    const rows = this.labels.map((label, row) => {
      const entries = this.entries.filter((e) => e.row === row);
      const marks = entries.map((e) => markText(e.mark, paint)).join("");
      const busy = entries
        .filter((e) => e.mark === "running" || e.mark === "judging")
        .sort((a, b) => b.touched - a.touched)[0];
      const activity = busy === undefined ? "" : `  ${paint("dim", busy.activity ?? "starting")}`;
      return `  ${fit(label, width)}  ${marks}${activity}`;
    });
    const done = this.entries.filter((e) => isFinished(e.mark)).length;
    const running = this.entries.filter((e) => e.mark === "running" || e.mark === "judging").length;
    const cost = this.entries.reduce((sum, e) => sum + e.costUsd, 0);
    const totals = [
      `${done} of ${this.total} ${this.total === 1 ? "run" : "runs"} done`,
      ...(running > 0 ? [`${running} running`] : []),
      duration(now - this.startedAt),
      `$${cost.toFixed(4)}`,
    ].join(" · ");
    return [paint("bold", this.title), ...rows, paint("dim", totals)];
  }

  private entry(runId: string): Entry | undefined {
    const index = this.runIds.get(runId);
    return index === undefined ? undefined : this.entries[index];
  }

  private touch(entry: Entry, change: Partial<Omit<Entry, "row" | "touched">>): void {
    Object.assign(entry, change);
    this.clock += 1;
    entry.touched = this.clock;
  }
}

function isFinished(mark: RunMark): mark is VerdictStatus {
  return mark in VERDICT_MARKS;
}

function markText(mark: RunMark, paint: ReturnType<typeof painter>): string {
  if (mark === "pending") return paint("dim", "·");
  if (mark === "running") return "●";
  if (mark === "judging") return "◐";
  const { mark: text, style } = VERDICT_MARKS[mark];
  return paint(style, text);
}

/** A task's row; an experiment's two arms get a row each. */
function rowLabel(run: PlannedRun): string {
  const id = run.task.manifest.id;
  return run.arm === undefined ? id : `${id} · ${run.arm.experiment.arm}`;
}

function title(runs: readonly PlannedRun[]): string {
  const tasks = new Set(runs.map((r) => r.task.manifest.id)).size;
  const counts = `${tasks} ${tasks === 1 ? "task" : "tasks"} · ${runs.length} ${runs.length === 1 ? "run" : "runs"}`;
  const fixId = runs.find((r) => r.arm !== undefined)?.arm?.experiment.fixId;
  return fixId === undefined
    ? `Running agents · ${counts}`
    : `Measuring ${fixId}: its tasks as read and with the fix · ${counts}`;
}

function fit(text: string, width: number): string {
  return text.length > width ? `${text.slice(0, width - 1)}…` : text.padEnd(width);
}
