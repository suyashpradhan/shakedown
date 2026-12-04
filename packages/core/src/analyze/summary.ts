import {
  type CheckSpec,
  type HttpExchange,
  type RunMeta,
  ShakedownError,
  type TaskManifest,
  type TrajectoryStep,
  type Verdict,
} from "@shakedown-dev/schemas";
import { docsPageOf } from "../check-session/docs-reads.js";
import { matchesHttpCheck } from "../checks.js";
import { looksLikeSpec } from "../docs/discover.js";
import { stepLine } from "../judge/evidence.js";
import type { RunStore } from "../run-store.js";

// A run, summarized for analysis (ADR 0037). Computed in code from the run's
// files, so it costs nothing, is the same every time, and can be tested. The
// classifier (a model) reads this summary instead of the whole trajectory.
//
// Two things are worked out here that every later step needs:
// - which checks failed, split into outcome checks (the result: files, output)
//   and process checks (how: the requests made). A run that failed only
//   process checks may have done the work (see the first real check, ADR 0030);
// - the failure step: where the run went wrong, by a named rule, with the
//   steps around it as evidence.

export const SUMMARY_LIMITS = {
  /** Timeline events kept: the first quarter and the last three quarters. */
  events: 40,
  /** Characters per event or context line. */
  text: 240,
  /** Steps shown on each side of the failure step. */
  context: 3,
  /** A request this long after a step started can still be that step's. */
  skewMs: 250,
} as const;

export type CheckKind = "outcome" | "process";

/** Outcome checks look at the result; process checks look at how it was reached. */
export function checkKind(type: CheckSpec["type"]): CheckKind {
  return type === "httpRequestMade" || type === "noHttpErrorsFrom" ? "process" : "outcome";
}

export interface FailedCheck {
  checkId: string;
  type: CheckSpec["type"];
  kind: CheckKind;
  status: "fail" | "error";
  evidence: string;
}

export type EventKind =
  | "docs_read"
  | "request_failed"
  | "request_blocked"
  | "command_failed"
  | "tool_error"
  | "file_edit"
  | "agent_error"
  | "first_hit"
  | "finished";

export interface SummaryEvent {
  /** The trajectory step it happened at (`S<step>`). */
  step: number;
  kind: EventKind;
  text: string;
}

/**
 * How the failure step was chosen, most specific first:
 * - `agent_error`: the agent reported an error.
 * - `ran_out`: time or steps ran out; the first trouble after the last edit.
 * - `wrong_request`: an HTTP check failed and the agent did call that host;
 *   its last request there, the closest it came.
 * - `missing_request`: an HTTP check failed and the agent never called that host.
 * - `bad_output`: an outcome check failed; the agent's last failed run of
 *   its program, else its last edit of the file the check looks at.
 * - `process_only`: only `noHttpErrorsFrom` failed; its first failed request.
 * - `unlocated`: no rule applied (e.g. only the judge objected); the last step.
 */
export type FailureRule =
  | "agent_error"
  | "ran_out"
  | "wrong_request"
  | "missing_request"
  | "bad_output"
  | "process_only"
  | "unlocated";

export interface FailureStep {
  step: number;
  rule: FailureRule;
  why: string;
  /** The first failed request, failed command or tool error, if there was one. */
  firstTrouble?: number;
  /** `[S<n>] …` for the steps around `step`. */
  context: string[];
}

export interface RunSummary {
  runId: string;
  taskId: string;
  /** `provider/id`. */
  model: string;
  repeatIndex: number;
  status: Verdict["status"];
  exitReason?: RunMeta["exitReason"];
  durationMs?: number;
  costUsd: number;
  counts: {
    steps: number;
    toolCalls: number;
    shellCommands: number;
    failedCommands: number;
    toolErrors: number;
    fileEdits: number;
  };
  checks: {
    total: number;
    failed: FailedCheck[];
    /** Checks failed, and every one of them was a process check. */
    onlyProcessFailed: boolean;
  };
  /** The product's traffic: everything but the agent's own model calls. */
  http: {
    requests: number;
    failed: number;
    blocked: number;
    /**
     * Failed or blocked requests before the first one an `httpRequestMade`
     * check accepts: how much guessing it took to find the right call. Null
     * when the task has no such check or no request satisfied one.
     */
    failedBeforeFirstHit: number | null;
  };
  docs: { pagesRead: number; llmsTxt: boolean; openApi: boolean };
  events: SummaryEvent[];
  /** Events left out of the middle to stay within the cap. */
  omittedEvents: number;
  /** For `fail` and `incomplete` runs. */
  failure?: FailureStep;
}

export interface SummarizeInput {
  meta: RunMeta;
  verdict: Verdict;
  manifest: TaskManifest;
  steps: readonly TrajectoryStep[];
  http: readonly HttpExchange[];
}

export function summarizeRun(input: SummarizeInput): RunSummary {
  const { meta, verdict, manifest, steps } = input;
  const target = [...input.http]
    .filter((h) => h.category !== "llm")
    .sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  const stepOf = requestSteps(steps, target);

  const specs = new Map(manifest.checks.map((c) => [c.id, c]));
  const failed: FailedCheck[] = verdict.checks.flatMap((r) => {
    const spec = specs.get(r.checkId);
    if (r.status === "pass" || spec === undefined) return [];
    return [
      {
        checkId: r.checkId,
        type: spec.type,
        kind: checkKind(spec.type),
        status: r.status,
        evidence: r.evidence,
      },
    ];
  });

  const docsPages = new Set<string>();
  let llmsTxt = false;
  let openApi = false;
  for (const h of target) {
    const page = docsPageOf(h, manifest.target.docsUrl);
    if (page === undefined) continue;
    docsPages.add(page);
    if (/\/llms(-full)?\.txt$/.test(page)) llmsTxt = true;
    if (looksLikeSpec(h.request.url)) openApi = true;
  }

  const events = timeline(steps, target, stepOf, manifest);
  const kept = keepEnds(events, SUMMARY_LIMITS.events);
  const startedAt = Date.parse(meta.startedAt);
  const endedAt = meta.endedAt === undefined ? Number.NaN : Date.parse(meta.endedAt);

  const summary: RunSummary = {
    runId: meta.runId,
    taskId: meta.taskId,
    model: `${meta.model.provider}/${meta.model.id}`,
    repeatIndex: meta.repeatIndex,
    status: verdict.status,
    ...(meta.exitReason === undefined ? {} : { exitReason: meta.exitReason }),
    ...(Number.isFinite(endedAt - startedAt) ? { durationMs: endedAt - startedAt } : {}),
    costUsd: steps.reduce((sum, s) => sum + (s.kind === "usage" ? (s.costUsd ?? 0) : 0), 0),
    counts: {
      steps: steps.length,
      toolCalls: steps.filter((s) => s.kind === "tool_call" || s.kind === "shell").length,
      shellCommands: steps.filter((s) => s.kind === "shell").length,
      failedCommands: steps.filter(failedCommand).length,
      toolErrors: steps.filter((s) => s.kind === "tool_result" && s.isError).length,
      fileEdits: steps.filter((s) => s.kind === "file_edit").length,
    },
    checks: {
      total: verdict.checks.length,
      failed,
      onlyProcessFailed: failed.length > 0 && failed.every((c) => c.kind === "process"),
    },
    http: {
      requests: target.length,
      failed: target.filter(failedRequest).length,
      blocked: target.filter((h) => h.blocked !== undefined).length,
      failedBeforeFirstHit: failedBeforeFirstHit(target, manifest.checks),
    },
    docs: { pagesRead: docsPages.size, llmsTxt, openApi },
    events: kept.events,
    omittedEvents: kept.omitted,
  };
  if (verdict.status === "fail" || verdict.status === "incomplete") {
    summary.failure = locateFailure(input, failed, target, stepOf, events);
  }
  return summary;
}

/**
 * Reads a run from the store and summarizes it.
 *
 * @throws ShakedownError `RUN_UNREADABLE`, also for a run with no verdict yet
 */
export function loadRunSummary(store: RunStore, runId: string, manifest: TaskManifest): RunSummary {
  const { meta, verdict } = store.read(runId);
  if (verdict === undefined) {
    throw new ShakedownError(
      "RUN_UNREADABLE",
      `run ${runId} has no verdict yet: it's still running, or it stopped before finishing`,
    );
  }
  return summarizeRun({
    meta,
    verdict,
    manifest,
    steps: store.readTrajectory(runId),
    http: store.readHttp(runId),
  });
}

// --- Requests and steps ---------------------------------------------------------------

/**
 * The step each request was made in, by exchange id. The proxy's records
 * aren't in the trajectory, so they're placed by time: the latest tool call or
 * shell command that started before the request and hadn't finished. A tool
 * call whose result came back before the request can't have made it, even if
 * it named the same URL; the agent's program re-requesting a URL it fetched
 * earlier belongs to the shell step that ran it. When several calls were
 * running (calls in parallel), the one whose input names the request's URL wins.
 */
export function requestSteps(
  steps: readonly TrajectoryStep[],
  requests: readonly HttpExchange[],
): Map<string, number> {
  const ended = new Map<string, number>();
  for (const s of steps) {
    if (s.kind === "tool_result" && !ended.has(s.callId)) ended.set(s.callId, Date.parse(s.at));
  }
  const calls = steps
    .filter((s) => s.kind === "tool_call" || s.kind === "shell")
    .map((s) => ({
      index: s.index,
      at: Date.parse(s.at),
      // Shell steps are recorded once, at their start: their end isn't known.
      endedAt: s.kind === "tool_call" ? ended.get(s.callId) : undefined,
      text: (s.kind === "shell" ? s.command : (JSON.stringify(s.input) ?? "")).toLowerCase(),
    }))
    .sort((a, b) => a.at - b.at || a.index - b.index);
  const placed = new Map<string, number>();
  for (const request of requests) {
    const at = Date.parse(request.startedAt);
    const started = calls.filter((c) => c.at <= at + SUMMARY_LIMITS.skewMs);
    const running = started.filter(
      (c) => c.endedAt === undefined || c.endedAt >= at - SUMMARY_LIMITS.skewMs,
    );
    // If every call had finished, the latest one is still the best guess.
    const before = running.length > 0 ? running : started;
    const latest = before.at(-1);
    if (latest === undefined) continue;
    const named = urlPattern(request.request.url);
    // Parallel calls start within moments of each other; look back a little.
    const naming = named
      ? before.filter((c) => latest.at - c.at <= 5_000 && named.test(c.text)).at(-1)
      : undefined;
    placed.set(request.id, (naming ?? latest).index);
  }
  return placed;
}

/** Matches the URL's host, path and query in text, not as the prefix of a longer path. */
function urlPattern(url: string): RegExp | undefined {
  try {
    const u = new URL(url);
    const path = u.pathname.replace(/\/+$/, "");
    const key = `${u.host}${path}${u.search}`.toLowerCase();
    const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`${escaped}/?(?![\\w\\-.~%/])`);
  } catch {
    return undefined;
  }
}

function failedRequest(h: HttpExchange): boolean {
  return h.blocked !== undefined || h.response === undefined || h.response.status >= 400;
}

function failedCommand(s: TrajectoryStep): boolean {
  return s.kind === "shell" && s.exitCode !== undefined && s.exitCode !== 0;
}

function failedBeforeFirstHit(
  requests: readonly HttpExchange[],
  checks: readonly CheckSpec[],
): number | null {
  const http = checks.filter(
    (c): c is Extract<CheckSpec, { type: "httpRequestMade" }> => c.type === "httpRequestMade",
  );
  if (http.length === 0) return null;
  const hit = requests.findIndex((r) => http.some((c) => matchesHttpCheck(r, c)));
  return hit === -1 ? null : requests.slice(0, hit).filter(failedRequest).length;
}

// --- Timeline -------------------------------------------------------------------------

function timeline(
  steps: readonly TrajectoryStep[],
  requests: readonly HttpExchange[],
  stepOf: ReadonlyMap<string, number>,
  manifest: TaskManifest,
): SummaryEvent[] {
  const docsUrl = manifest.target.docsUrl;
  const events: SummaryEvent[] = [];
  for (const s of steps) {
    if (failedCommand(s) && s.kind === "shell") {
      events.push({
        step: s.index,
        kind: "command_failed",
        text: `$ ${s.command} → exit ${s.exitCode}`,
      });
    } else if (s.kind === "tool_result" && s.isError) {
      events.push({ step: s.index, kind: "tool_error", text: s.output.text });
    } else if (s.kind === "file_edit") {
      events.push({ step: s.index, kind: "file_edit", text: `${s.operation} ${s.path}` });
    } else if (s.kind === "error") {
      events.push({ step: s.index, kind: "agent_error", text: `${s.source}: ${s.message}` });
    }
  }
  for (const h of requests) {
    const step = stepOf.get(h.id) ?? 0;
    if (h.blocked !== undefined) {
      events.push({
        step,
        kind: "request_blocked",
        text: `${requestLine(h)} blocked: ${h.blocked.reason}`,
      });
    } else if (failedRequest(h)) {
      events.push({
        step,
        kind: "request_failed",
        text: `${requestLine(h)} → ${h.response?.status ?? h.error ?? "no response"}`,
      });
    } else if (docsPageOf(h, docsUrl) !== undefined) {
      events.push({ step, kind: "docs_read", text: requestLine(h) });
    }
  }
  // When the agent found the call each HTTP check looks for.
  for (const check of manifest.checks) {
    if (check.type !== "httpRequestMade") continue;
    const hit = requests.find((r) => matchesHttpCheck(r, check));
    if (hit !== undefined) {
      events.push({
        step: stepOf.get(hit.id) ?? 0,
        kind: "first_hit",
        text: `${requestLine(hit)} → ${hit.response?.status ?? "no response"} (satisfies ${check.id})`,
      });
    }
  }
  const last = [...steps].reverse().find((s) => s.kind === "message" && s.role === "assistant");
  if (last?.kind === "message") {
    events.push({ step: last.index, kind: "finished", text: last.text });
  }
  return events
    .map((e) => ({ ...e, text: cut(oneLine(e.text), SUMMARY_LIMITS.text) }))
    .sort((a, b) => a.step - b.step);
}

function requestLine(h: HttpExchange): string {
  try {
    const u = new URL(h.request.url);
    return `${h.request.method} ${u.host}${u.pathname}${u.search}`;
  } catch {
    return `${h.request.method} ${h.request.url}`;
  }
}

function keepEnds(
  events: SummaryEvent[],
  max: number,
): { events: SummaryEvent[]; omitted: number } {
  if (events.length <= max) return { events, omitted: 0 };
  const head = Math.floor(max / 4);
  return {
    events: [...events.slice(0, head), ...events.slice(events.length - (max - head))],
    omitted: events.length - max,
  };
}

// --- Failure step ---------------------------------------------------------------------

const TROUBLE: ReadonlySet<EventKind> = new Set([
  "request_failed",
  "request_blocked",
  "command_failed",
  "tool_error",
  "agent_error",
]);

function locateFailure(
  input: SummarizeInput,
  failed: readonly FailedCheck[],
  requests: readonly HttpExchange[],
  stepOf: ReadonlyMap<string, number>,
  events: readonly SummaryEvent[],
): FailureStep {
  const { steps, meta, manifest } = input;
  const lastStep = steps.at(-1)?.index ?? 0;
  const finished = events.find((e) => e.kind === "finished")?.step ?? lastStep;
  const firstTrouble = events.find((e) => TROUBLE.has(e.kind))?.step;
  const found = (step: number, rule: FailureRule, why: string): FailureStep => ({
    step,
    rule,
    why,
    ...(firstTrouble === undefined ? {} : { firstTrouble }),
    context: contextAround(steps, step),
  });
  const spec = (id: string) => manifest.checks.find((c) => c.id === id);

  const agentError = steps.find((s) => s.kind === "error" && s.source === "agent");
  if (agentError?.kind === "error") {
    return found(
      agentError.index,
      "agent_error",
      `the agent reported an error: ${cut(agentError.message, 160)}`,
    );
  }

  if (meta.exitReason === "timeout" || meta.exitReason === "max_steps") {
    const lastEdit = [...events].reverse().find((e) => e.kind === "file_edit")?.step ?? -1;
    const trouble = events.find((e) => TROUBLE.has(e.kind) && e.step > lastEdit);
    const limit = meta.exitReason === "timeout" ? "time" : "steps";
    return trouble
      ? found(trouble.step, "ran_out", `ran out of ${limit}; stuck since: ${trouble.text}`)
      : found(lastStep, "ran_out", `ran out of ${limit} with no error along the way`);
  }

  for (const check of failed) {
    const s = spec(check.checkId);
    if (s?.type !== "httpRequestMade") continue;
    const toHost = requests.filter((r) => r.request.host.toLowerCase() === s.host);
    const sent = toHost.filter((r) => r.blocked === undefined);
    const last = sent.at(-1);
    if (last !== undefined) {
      return found(
        stepOf.get(last.id) ?? finished,
        "wrong_request",
        `${check.checkId} failed; the last request to ${s.host} was ${requestLine(last)} → ${last.response?.status ?? "no response"}`,
      );
    }
    const blocked = toHost[0];
    return blocked !== undefined
      ? found(
          stepOf.get(blocked.id) ?? finished,
          "missing_request",
          `${check.checkId} failed; every request to ${s.host} was blocked`,
        )
      : found(
          finished,
          "missing_request",
          `${check.checkId} failed; the agent never called ${s.host}`,
        );
  }

  const outcome = failed.find((c) => c.kind === "outcome");
  if (outcome !== undefined) {
    const lastEdit = [...steps].reverse().find((s) => s.kind === "file_edit");
    const lastRun = [...steps]
      .reverse()
      .find((s) => s.kind === "shell" && s.index > (lastEdit?.index ?? -1));
    if (lastRun?.kind === "shell" && failedCommand(lastRun)) {
      return found(
        lastRun.index,
        "bad_output",
        `${outcome.checkId} failed; the agent's last command failed: $ ${cut(lastRun.command, 120)} → exit ${lastRun.exitCode}`,
      );
    }
    const file = fileOf(spec(outcome.checkId));
    const edit = [...steps]
      .reverse()
      .find((s) => s.kind === "file_edit" && (file === undefined || s.path.endsWith(file)));
    if (edit?.kind === "file_edit") {
      return found(
        edit.index,
        "bad_output",
        `${outcome.checkId} failed; the last change to ${edit.path} before the checks ran`,
      );
    }
    return found(
      finished,
      "bad_output",
      `${outcome.checkId} failed; the agent never wrote ${file ?? "a file"}`,
    );
  }

  const process = failed.find((c) => c.type === "noHttpErrorsFrom");
  const host = process === undefined ? undefined : spec(process.checkId);
  if (host?.type === "noHttpErrorsFrom") {
    const first = requests.find(
      (r) => r.request.host.toLowerCase() === host.host && failedRequest(r),
    );
    if (first !== undefined) {
      return found(
        stepOf.get(first.id) ?? finished,
        "process_only",
        `only ${host.id} failed: ${requestLine(first)} → ${first.response?.status ?? "no response"}`,
      );
    }
  }

  return found(
    lastStep,
    "unlocated",
    failed.length === 0
      ? "every check passed; the judge found a criterion unmet"
      : "no rule matched the failed checks",
  );
}

/** The file a check is about: its path, or the first file named in its command. */
function fileOf(check: CheckSpec | undefined): string | undefined {
  if (check === undefined) return undefined;
  if (check.type === "fileExists" || check.type === "fileContains") return check.path;
  if (check.type === "commandSucceeds" || check.type === "commandOutputMatches") {
    return /[\w./-]+\.(?:m?js|cjs|ts|py|sh|json|txt|csv)\b/.exec(check.command)?.[0];
  }
  return undefined;
}

function contextAround(steps: readonly TrajectoryStep[], index: number): string[] {
  const at = steps.findIndex((s) => s.index === index);
  if (at === -1) return [];
  const lines: string[] = [];
  // Look a little wider than the window so silent steps (usage) don't eat it.
  for (
    let i = Math.max(0, at - SUMMARY_LIMITS.context * 3);
    i <= Math.min(steps.length - 1, at + SUMMARY_LIMITS.context * 3);
    i++
  ) {
    const step = steps[i];
    if (step === undefined) continue;
    const line = stepLine(step);
    if (line !== undefined)
      lines.push(`[S${step.index}] ${cut(oneLine(line), SUMMARY_LIMITS.text)}`);
  }
  const centre = lines.findIndex((l) => l.startsWith(`[S${index}] `));
  if (centre === -1) return lines.slice(0, SUMMARY_LIMITS.context * 2 + 1);
  return lines.slice(
    Math.max(0, centre - SUMMARY_LIMITS.context),
    centre + SUMMARY_LIMITS.context + 1,
  );
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function cut(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}[…]` : text;
}
