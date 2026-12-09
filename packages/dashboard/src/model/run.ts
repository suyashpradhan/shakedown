import type {
  CheckRun,
  FindingCategory,
  HttpExchange,
  ReportBundle,
  RunClassification,
  RunDetail,
  RunMeta,
  TrajectoryStep,
} from "@shakedownhq/schemas";

// What the Run detail page shows, worked out from a run's saved files. The
// labels match what the judge and the classifier cite: `S<index>` for a step,
// `H<n>` for the n-th request that wasn't to the agent's model provider.

export type TimelineStep = Exclude<TrajectoryStep, { kind: "usage" }>;

/** The steps a reader follows, in index order. Usage lines are summed in the header instead. */
export function timeline(trajectory: readonly TrajectoryStep[]): TimelineStep[] {
  return trajectory
    .filter((s): s is TimelineStep => s.kind !== "usage")
    .sort((a, b) => a.index - b.index);
}

/** A step's words, for the filter: what it said, ran, called, edited or got back. */
export function stepText(step: TimelineStep): string {
  switch (step.kind) {
    case "message":
    case "reasoning":
      return step.text;
    case "tool_call":
      return `${step.tool} ${JSON.stringify(step.input)}`;
    case "tool_result":
      return step.output.text;
    case "shell":
      return `${step.command} ${step.output?.text ?? ""}`;
    case "file_edit":
      return `${step.operation} ${step.path}`;
    case "http":
      return step.exchangeId;
    case "error":
      return `${step.source} ${step.message}`;
  }
}

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  /** Null when no step reported a cost. */
  costUsd: number | null;
}

/** Tokens and cost the agent reported, over the whole run. */
export function usage(trajectory: readonly TrajectoryStep[]): Usage {
  let inputTokens = 0;
  let outputTokens = 0;
  let costUsd: number | null = null;
  for (const s of trajectory) {
    if (s.kind !== "usage") continue;
    inputTokens += s.inputTokens;
    outputTokens += s.outputTokens;
    if (s.costUsd !== undefined) costUsd = (costUsd ?? 0) + s.costUsd;
  }
  return { inputTokens, outputTokens, costUsd };
}

export interface LabelledExchange {
  /** `H1`, `H2`…: the judge's numbering. */
  label: string;
  exchange: HttpExchange;
}

export interface Requests {
  /** Requests to the product, its docs and anything else: the evidence. */
  product: LabelledExchange[];
  /** The agent's calls to its own model provider. */
  model: HttpExchange[];
}

/** The run's requests, split the way the judge splits them (`judge/evidence.ts`). */
export function requests(http: readonly HttpExchange[]): Requests {
  const product: LabelledExchange[] = [];
  const model: HttpExchange[] = [];
  for (const exchange of http) {
    if (exchange.category === "llm") model.push(exchange);
    else product.push({ label: `H${product.length + 1}`, exchange });
  }
  return { product, model };
}

/** Whether a request went wrong: refused, failed, or answered with an error status. */
export function exchangeFailed(exchange: HttpExchange): boolean {
  return (
    exchange.blocked !== undefined ||
    exchange.error !== undefined ||
    exchange.response === undefined ||
    exchange.response.status >= 400
  );
}

/**
 * The anchor a citation points at on the page, or undefined when the run has
 * no such step or request (the judge and classifier can cite labels that don't exist).
 */
export function citationAnchor(label: string, run: RunDetail): string | undefined {
  const match = /^([SH])(\d+)$/.exec(label);
  if (!match) return undefined;
  const n = Number(match[2]);
  if (match[1] === "S") {
    return run.trajectory.some((s) => s.index === n && s.kind !== "usage") ? label : undefined;
  }
  return n >= 1 && n <= requests(run.http).product.length ? label : undefined;
}

/** Why the analysis says this run failed, if it was analysed. */
export function classificationOf(
  bundle: ReportBundle,
  runId: string,
): RunClassification | undefined {
  return bundle.analysis?.classifications.find((c) => c.runId === runId);
}

/** The check's record of this run, or undefined for a run that isn't one of the check's own. */
export function checkRunOf(bundle: ReportBundle, runId: string): CheckRun | undefined {
  return bundle.check.runs.find((r) => r.runId === runId);
}

/** A task's runs, in the order the check made them. */
export function runsOfTask(bundle: ReportBundle, taskId: string): CheckRun[] {
  return bundle.check.runs.filter((r) => r.taskId === taskId);
}

/** Start to end; null while the run had no end. */
export function runDurationMs(meta: RunMeta): number | null {
  return meta.endedAt === undefined ? null : Date.parse(meta.endedAt) - Date.parse(meta.startedAt);
}

/** "+1:05" from the run's start. */
export function offset(meta: RunMeta, at: string): string {
  const seconds = Math.max(0, Math.round((Date.parse(at) - Date.parse(meta.startedAt)) / 1000));
  return `+${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export type DiffLineKind = "file" | "hunk" | "add" | "remove" | "context";

/** A unified diff, line by line, with what each line is. */
export function diffLines(diff: string): Array<{ kind: DiffLineKind; text: string }> {
  if (diff.trim() === "") return [];
  return diff
    .replace(/\n$/, "")
    .split("\n")
    .map((text) => ({ kind: diffKind(text), text }));
}

function diffKind(line: string): DiffLineKind {
  if (/^(diff --git|index |new file|deleted file|similarity|rename |--- |\+\+\+ )/.test(line)) {
    return "file";
  }
  if (line.startsWith("@@")) return "hunk";
  if (line.startsWith("+")) return "add";
  if (line.startsWith("-")) return "remove";
  return "context";
}

const CATEGORY_LABELS: Record<FindingCategory, string> = {
  docs_gap: "Docs gap",
  stale_example: "Stale example",
  misleading_error: "Misleading error",
  sdk_bug: "SDK bug",
  missing_capability: "Missing capability",
  agent_limitation: "Agent limitation",
  environment: "Shakedown's setup",
  task_defect: "Task defect",
  unknown: "Unknown cause",
  docs_contradict_code: "Docs contradict the code",
};

/** A failure category as a reader sees it. */
export function categoryLabel(category: FindingCategory): string {
  return CATEGORY_LABELS[category];
}
