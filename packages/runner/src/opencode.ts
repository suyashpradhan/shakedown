import type { ExitReason, TrajectoryStep } from "@shakedownhq/schemas";
import { z } from "zod";
import { DEFAULT_PREVIEW_BYTES, textPreview } from "./preview.js";
import type { ExecOptions, ExecResult } from "./run-environment.js";
import { OPENCODE_VERSION, SANDBOX_WORKDIR } from "./sandbox.js";

// The OpenCode adapter: how to start OpenCode headless in the sandbox, and how
// to turn its event stream into Shakedown's agent-neutral trajectory (ADR 0021).
//
// `opencode run --format json` prints one JSON event per line:
//
//   step_start   a model call begins
//   text         assistant text
//   reasoning    model reasoning (only with --thinking)
//   tool_use     a tool call, printed once it has completed or failed
//   step_finish  a model call ends, with tokens and cost
//   error        the session failed (e.g. the provider answered 402)
//
// Every event has `type`, `timestamp` (Unix ms) and `sessionID`. The shapes
// below are the parts we read, taken from captured runs of 1.19.6; anything
// else in an event is ignored, and an event we can't read is counted, not fatal.

export const OPENCODE_AGENT = { name: "opencode", version: OPENCODE_VERSION } as const;

/**
 * Fixed session title. Without one, OpenCode asks a second, "small" model to
 * write a title: an extra paid call, to a model the user didn't choose.
 */
export const OPENCODE_SESSION_TITLE = "shakedown";

/**
 * Default cap on output tokens per model call. OpenCode asks for 32,000 by
 * default, and providers reserve credit for the whole cap up front: a key with
 * a small remaining limit fails with 402 before the model writes anything.
 */
export const DEFAULT_MAX_OUTPUT_TOKENS = 8192;

export interface OpenCodeModel {
  /** OpenCode's provider id, e.g. `openrouter`. */
  provider: string;
  /** The provider's model id, e.g. `anthropic/claude-sonnet-5.5`. */
  id: string;
  /**
   * OpenCode's config entry for `provider`: its address, key and declared
   * models with prices (ADR 0070). Passed as `OPENCODE_CONFIG_CONTENT`.
   * Leave out to use OpenCode's built-in entry, as for OpenRouter.
   */
  providerConfig?: Record<string, unknown>;
}

export interface OpenCodeInvocation {
  command: string[];
  env: Record<string, string>;
  /** The prompt, for the command's stdin. */
  input: string;
}

/** The command and environment that run OpenCode once, non-interactively, on `prompt`. */
export function openCodeInvocation(spec: {
  model: OpenCodeModel;
  prompt: string;
  maxOutputTokens?: number;
}): OpenCodeInvocation {
  return {
    command: [
      "opencode",
      "run",
      "--format",
      "json",
      // Without --auto, every permission request is rejected: the agent
      // couldn't run a command or write a file. The sandbox is the boundary.
      "--auto",
      "--title",
      OPENCODE_SESSION_TITLE,
      "--model",
      `${spec.model.provider}/${spec.model.id}`,
    ],
    // On stdin, not as an argument: `opencode run` wraps an argument that
    // contains a space in double quotes, so the model would see "<prompt>"
    // instead of the task's exact text. stdin reaches it unchanged.
    input: spec.prompt,
    env: {
      OPENCODE_EXPERIMENTAL_OUTPUT_TOKEN_MAX: String(
        spec.maxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS,
      ),
      ...(spec.model.providerConfig === undefined
        ? {}
        : {
            OPENCODE_CONFIG_CONTENT: JSON.stringify({
              provider: { [spec.model.provider]: spec.model.providerConfig },
            }),
          }),
    },
  };
}

// --- Event parsing ------------------------------------------------------------

const Count = z.int().nonnegative().catch(0);

const ToolStateSchema = z.looseObject({
  status: z.string(),
  input: z.record(z.string(), z.unknown()).catch({}),
  output: z.string().optional(),
  error: z.string().optional(),
  metadata: z.record(z.string(), z.unknown()).catch({}),
  time: z.looseObject({ start: z.number(), end: z.number().optional() }).optional(),
});

const EventSchema = z.discriminatedUnion("type", [
  z.looseObject({
    type: z.literal("text"),
    timestamp: z.number(),
    part: z.looseObject({ text: z.string() }),
  }),
  z.looseObject({
    type: z.literal("reasoning"),
    timestamp: z.number(),
    part: z.looseObject({ text: z.string() }),
  }),
  z.looseObject({
    type: z.literal("tool_use"),
    timestamp: z.number(),
    part: z.looseObject({
      tool: z.string().min(1),
      callID: z.string().min(1),
      state: ToolStateSchema,
    }),
  }),
  z.looseObject({
    type: z.literal("step_finish"),
    timestamp: z.number(),
    part: z.looseObject({
      tokens: z.looseObject({
        input: Count,
        output: Count,
        reasoning: Count,
        cache: z.looseObject({ read: Count, write: Count }).catch({ read: 0, write: 0 }),
      }),
      cost: z.number().nonnegative().optional(),
      /** Why the model call ended: `stop` (the agent's answer) or `tool-calls` (it wants tools run, then another call). */
      reason: z.string().optional(),
    }),
  }),
  z.looseObject({
    type: z.literal("error"),
    timestamp: z.number(),
    error: z.looseObject({
      name: z.string(),
      data: z
        .looseObject({ message: z.string().optional(), statusCode: z.number().optional() })
        .optional(),
    }),
  }),
]);
type OpenCodeEvent = z.infer<typeof EventSchema>;
type ToolUse = Extract<OpenCodeEvent, { type: "tool_use" }>;

/** Events we recognize and deliberately skip: they carry nothing a step needs. */
const SKIPPED_EVENTS = new Set(["step_start"]);

/** A trajectory step before it gets its position. */
type StepDraft = TrajectoryStep extends infer S
  ? S extends unknown
    ? Omit<S, "index">
    : never
  : never;

export interface OpenCodeUsage {
  /** Every input token, cached or not: OpenCode reports them separately. */
  inputTokens: number;
  /** Output and reasoning tokens. */
  outputTokens: number;
  /** As OpenCode computed it from its model catalogue. */
  costUsd: number;
  /** Model calls, one per `step_finish`. */
  modelCalls: number;
}

export interface ParsedOpenCodeOutput {
  steps: TrajectoryStep[];
  usage: OpenCodeUsage;
  /** Error events: OpenCode reports a failed session this way, e.g. the provider's 402. */
  errors: string[];
  /** Lines that weren't JSON, or events this adapter can't read. */
  unrecognized: number;
  /** Why the last model call ended, as OpenCode reported it; undefined if none did. */
  lastStepReason: string | undefined;
}

export interface ParseOptions {
  /** Bytes of tool output kept in a step. Default 4096. */
  previewBytes?: number;
}

/** Turns `opencode run --format json` output into trajectory steps and usage totals. */
export function parseOpenCodeOutput(
  output: string,
  options: ParseOptions = {},
): ParsedOpenCodeOutput {
  const parsed = draftsFromOutput(output, options.previewBytes ?? DEFAULT_PREVIEW_BYTES);
  return { ...parsed, steps: numbered(parsed.drafts) };
}

function draftsFromOutput(output: string, previewBytes: number) {
  const drafts: StepDraft[] = [];
  const usage: OpenCodeUsage = { inputTokens: 0, outputTokens: 0, costUsd: 0, modelCalls: 0 };
  const errors: string[] = [];
  let unrecognized = 0;
  let lastStepReason: string | undefined;

  for (const line of output.split("\n")) {
    if (line.trim() === "") continue;
    let json: unknown;
    try {
      json = JSON.parse(line);
    } catch {
      unrecognized++;
      continue;
    }
    const type = (json as { type?: unknown } | null)?.type;
    if (typeof type === "string" && SKIPPED_EVENTS.has(type)) continue;
    const event = EventSchema.safeParse(json);
    if (!event.success) {
      unrecognized++;
      continue;
    }

    const e = event.data;
    const at = isoTime(e.timestamp);
    switch (e.type) {
      case "text":
        if (e.part.text.trim() !== "") {
          drafts.push({ kind: "message", at, role: "assistant", text: e.part.text });
        }
        break;
      case "reasoning":
        drafts.push({ kind: "reasoning", at, text: e.part.text });
        break;
      case "tool_use":
        drafts.push(...toolSteps(e, previewBytes));
        break;
      case "step_finish": {
        const { tokens, cost } = e.part;
        const step = {
          kind: "usage" as const,
          at,
          inputTokens: tokens.input + tokens.cache.read + tokens.cache.write,
          outputTokens: tokens.output + tokens.reasoning,
          ...(cost === undefined ? {} : { costUsd: cost }),
        };
        drafts.push(step);
        usage.inputTokens += step.inputTokens;
        usage.outputTokens += step.outputTokens;
        usage.costUsd += cost ?? 0;
        usage.modelCalls++;
        lastStepReason = e.part.reason;
        break;
      }
      case "error": {
        const status = e.error.data?.statusCode;
        const message = `${e.error.name}${status === undefined ? "" : ` (${status})`}: ${
          e.error.data?.message ?? "no message"
        }`;
        errors.push(message);
        drafts.push({ kind: "error", at, source: "agent", message });
        break;
      }
    }
  }
  return { drafts, usage, errors, unrecognized, lastStepReason };
}

/**
 * Shell commands and file edits get their own step kinds, which analysis
 * understands; any other tool, or a call that failed, is a generic call and result.
 */
function toolSteps(event: ToolUse, previewBytes: number): StepDraft[] {
  const { tool, callID: callId, state } = event.part;
  const at = isoTime(state.time?.start ?? event.timestamp);
  const endedAt = isoTime(state.time?.end ?? event.timestamp);
  const { input, metadata } = state;

  if (state.status === "completed") {
    if (tool === "bash" && typeof input.command === "string") {
      const exit = metadata.exit;
      return [
        {
          kind: "shell",
          at,
          callId,
          command: input.command,
          ...(Number.isInteger(exit) ? { exitCode: exit as number } : {}),
          output: textPreview(state.output ?? "", previewBytes),
        },
      ];
    }
    if ((tool === "write" || tool === "edit") && typeof input.filePath === "string") {
      // `write` reports whether the file was there before; `edit` needs it to be.
      const created = tool === "write" && metadata.exists === false;
      return [
        {
          kind: "file_edit",
          at,
          callId,
          path: workspacePath(input.filePath),
          operation: created ? "create" : "modify",
        },
      ];
    }
  }

  const failed = state.status !== "completed";
  return [
    { kind: "tool_call", at, callId, tool, input },
    {
      kind: "tool_result",
      at: endedAt,
      callId,
      output: textPreview((failed ? state.error : state.output) ?? "", previewBytes),
      isError: failed,
    },
  ];
}

/** Paths inside the workspace become relative to it, as checks and fixtures name them. */
function workspacePath(path: string): string {
  const prefix = `${SANDBOX_WORKDIR}/`;
  return path.startsWith(prefix) && path.length > prefix.length ? path.slice(prefix.length) : path;
}

function isoTime(ms: number): string {
  return new Date(ms).toISOString();
}

function numbered(drafts: readonly StepDraft[]): TrajectoryStep[] {
  return drafts.map((draft, index) => ({ ...draft, index }) as TrajectoryStep);
}

// --- Running ------------------------------------------------------------------

/** What `runOpenCode` needs from a run environment: just `exec`. */
export interface Sandbox {
  exec(command: readonly string[], options: ExecOptions): Promise<ExecResult>;
}

export interface OpenCodeRunSpec {
  model: OpenCodeModel;
  prompt: string;
  timeoutMs: number;
  maxOutputTokens?: number;
  previewBytes?: number;
  /** Stop the run after this many model calls: the task's `maxSteps` (ADR 0046). */
  maxSteps?: number;
  /** Stop the run once its model cost reaches this, in US dollars (ADR 0046). */
  maxUsd?: number;
  /** Called as the agent works: after each tool call and each model call (ADR 0049). */
  onProgress?: (progress: AgentProgress) => void;
  /** The caller's: stops the agent as a limit would. Whoever passed it decides what the run then is. */
  signal?: AbortSignal;
}

/** How far a run has got, while it runs. */
export interface AgentProgress {
  /** Model calls finished so far. */
  modelCalls: number;
  /** Their cost so far, in US dollars. */
  costUsd: number;
  /** The last tool call, in a few words: `$ curl …`, `fetch https://…`, `edit app.py`. */
  activity?: string;
}

const ACTIVITY_MAX = 200;

/**
 * A tool call in a few words, for the live view. Shell commands show their
 * first line, web fetches their URL, file tools the file, workspace-relative.
 * Only placeholders are ever in the sandbox, so no real key can appear here.
 */
export function describeToolCall(tool: string, input: Readonly<Record<string, unknown>>): string {
  const text = (key: string) => (typeof input[key] === "string" ? (input[key] as string) : "");
  let described: string;
  if (tool === "bash" && text("command") !== "") {
    described = `$ ${text("command").trim().split("\n")[0] ?? ""}`;
  } else if (tool === "webfetch" && text("url") !== "") {
    described = `fetch ${text("url")}`;
  } else if (text("filePath") !== "") {
    described = `${tool} ${workspacePath(text("filePath"))}`;
  } else if (text("pattern") !== "") {
    described = `${tool} ${text("pattern")}`;
  } else if (text("description") !== "") {
    described = `${tool}: ${text("description")}`;
  } else {
    described = tool;
  }
  described = described.replace(/\s+/g, " ").trim();
  return described.length > ACTIVITY_MAX ? `${described.slice(0, ACTIVITY_MAX - 1)}…` : described;
}

export interface OpenCodeRunResult {
  agent: { name: string; version: string };
  exitReason: Extract<
    ExitReason,
    "completed" | "timeout" | "infra_error" | "max_steps" | "aborted"
  >;
  exitCode: number;
  startedAt: string;
  endedAt: string;
  /** The prompt as a user message, then everything OpenCode reported. */
  steps: TrajectoryStep[];
  usage: OpenCodeUsage;
  /** OpenCode's error events, and {@link CUT_SHORT} when the turn was cut short. */
  errors: string[];
  /** Why Shakedown stopped the run, when a limit did (`max_steps` or `aborted`). */
  stopReason?: string;
  unrecognized: number;
  /** OpenCode's output exactly as printed: kept with the run as its raw events. */
  rawEvents: string;
  stderr: string;
}

/**
 * Why a run that OpenCode ended with exit code 0 is still an infrastructure
 * error: its last model call ended asking for tools, so another call was due,
 * and none came. An agent that finishes ends on a `stop` call. Seen when the
 * host slept mid-run: the pending call's connection died and OpenCode exited
 * cleanly, without an error event.
 */
export const CUT_SHORT =
  "OpenCode stopped in the middle of the agent's turn: its last model call asked for tools, and the call that should have followed never finished. The connection to the model was probably lost.";

export interface RunLimitStop {
  exitReason: "max_steps" | "aborted";
  reason: string;
}

/**
 * Reads OpenCode's events as they arrive and counts model calls and their
 * cost. `onStdout` takes raw chunks; `stop` is set, once, when a limit is
 * reached, and `onStop` is called then. `onProgress`, when given, hears about
 * each finished tool call and model call.
 */
export function watchRunLimits(
  limits: { maxSteps?: number; maxUsd?: number },
  onStop: (stop: RunLimitStop) => void,
  onProgress?: (progress: AgentProgress) => void,
): { onStdout: (chunk: string) => void; readonly stop: RunLimitStop | undefined } {
  let pending = "";
  let calls = 0;
  let costUsd = 0;
  let activity: string | undefined;
  let stop: RunLimitStop | undefined;
  const report = () =>
    onProgress?.({ modelCalls: calls, costUsd, ...(activity === undefined ? {} : { activity }) });
  const line = (text: string) => {
    if (stop !== undefined) return;
    const isCall = text.includes('"step_finish"');
    const isTool = onProgress !== undefined && text.includes('"tool_use"');
    if (!isCall && !isTool) return;
    let event: unknown;
    try {
      event = JSON.parse(text);
    } catch {
      return;
    }
    if (typeof event !== "object" || event === null) return;
    const { type, part } = event as {
      type?: unknown;
      part?: { cost?: unknown; tool?: unknown; state?: { input?: unknown } };
    };
    if (type === "tool_use" && isTool) {
      if (typeof part?.tool !== "string") return;
      const input = part.state?.input;
      activity = describeToolCall(
        part.tool,
        typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {},
      );
      report();
      return;
    }
    if (type !== "step_finish") return;
    calls += 1;
    if (typeof part?.cost === "number" && Number.isFinite(part.cost)) costUsd += part.cost;
    if (limits.maxUsd !== undefined && costUsd >= limits.maxUsd) {
      stop = {
        exitReason: "aborted",
        reason: `Shakedown stopped the run at its spend limit: $${costUsd.toFixed(4)} of $${limits.maxUsd} after ${calls} model calls.`,
      };
    } else if (limits.maxSteps !== undefined && calls >= limits.maxSteps) {
      stop = {
        exitReason: "max_steps",
        reason: `Shakedown stopped the run at its step limit: ${calls} model calls, the task's maxSteps.`,
      };
    }
    report();
    if (stop !== undefined) onStop(stop);
  };
  return {
    onStdout: (chunk) => {
      pending += chunk;
      const lines = pending.split("\n");
      pending = lines.pop() ?? "";
      for (const l of lines) line(l);
    },
    get stop() {
      return stop;
    },
  };
}

/**
 * Runs OpenCode once in the sandbox and returns its normalized trajectory.
 *
 * Exit reasons: `timeout` when the time limit stopped it. `infra_error` when
 * OpenCode reported an error (its errors are all about reaching the model:
 * the provider refused, ran out of credit, or failed), exited non-zero
 * without saying why, or exited cleanly in the middle of the agent's turn
 * (see {@link CUT_SHORT}). Either way the run says nothing about the docs.
 * `max_steps` or `aborted` when Shakedown stopped it at the task's step
 * limit or the run's spend limit (ADR 0046), with `stopReason`.
 * Otherwise `completed`, whatever the agent achieved: checks judge that.
 */
export async function runOpenCode(
  sandbox: Sandbox,
  spec: OpenCodeRunSpec,
): Promise<OpenCodeRunResult> {
  const { command, env, input } = openCodeInvocation(spec);
  const startedAt = new Date().toISOString();
  const abort = new AbortController();
  const limits = watchRunLimits(
    {
      ...(spec.maxSteps === undefined ? {} : { maxSteps: spec.maxSteps }),
      ...(spec.maxUsd === undefined ? {} : { maxUsd: spec.maxUsd }),
    },
    () => abort.abort(),
    spec.onProgress,
  );
  const result = await sandbox.exec(command, {
    timeoutMs: spec.timeoutMs,
    env,
    input,
    onStdout: limits.onStdout,
    signal: spec.signal === undefined ? abort.signal : AbortSignal.any([abort.signal, spec.signal]),
  });
  const endedAt = new Date().toISOString();
  const stop = limits.stop;

  const parsed = draftsFromOutput(result.stdout, spec.previewBytes ?? DEFAULT_PREVIEW_BYTES);
  const drafts: StepDraft[] = [
    { kind: "message", at: startedAt, role: "user", text: spec.prompt },
    ...parsed.drafts,
  ];

  const errors = [...parsed.errors];
  let exitReason: OpenCodeRunResult["exitReason"] = "completed";
  if (stop !== undefined) {
    // Stopped on purpose: its exit code and any error it printed on the way
    // out are ours, not the agent's or the provider's.
    exitReason = stop.exitReason;
    drafts.push({ kind: "error", at: endedAt, source: "runner", message: stop.reason });
  } else if (result.timedOut) {
    exitReason = "timeout";
  } else if (parsed.errors.length > 0) {
    exitReason = "infra_error";
  } else if (result.exitCode === 0 && parsed.lastStepReason === "tool-calls") {
    exitReason = "infra_error";
    errors.push(CUT_SHORT);
    drafts.push({ kind: "error", at: endedAt, source: "runner", message: CUT_SHORT });
  } else if (result.exitCode !== 0) {
    exitReason = "infra_error";
    const tail = result.stderr.trim().split("\n").slice(-5).join("\n");
    drafts.push({
      kind: "error",
      at: endedAt,
      source: "runner",
      message: `OpenCode exited with ${result.exitCode}${tail === "" ? "" : `: ${tail}`}`,
    });
  }

  return {
    agent: { ...OPENCODE_AGENT },
    exitReason,
    exitCode: result.exitCode,
    startedAt,
    endedAt,
    steps: numbered(drafts),
    usage: parsed.usage,
    errors,
    ...(stop === undefined ? {} : { stopReason: stop.reason }),
    unrecognized: parsed.unrecognized,
    rawEvents: result.stdout,
    stderr: result.stderr,
  };
}
