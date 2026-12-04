import type {
  FindingCategory,
  HttpExchange,
  TaskManifest,
  TrajectoryStep,
} from "@shakedown-dev/schemas";
import type { RunSummary } from "./summary.js";

// Rules first (ADR 0038): failures code can explain with certainty, so no
// model is asked. Each rule is narrow on purpose. A run no rule claims goes
// to the classifier model, and a rule that fires wrongly would hide a real
// docs problem behind a confident label.

export interface RuleMatch {
  rule: RuleId;
  category: FindingCategory;
  rootCause: string;
  explanation: string;
  /** Step labels (`S12`) that show it. */
  evidence: string[];
}

/**
 * - `sandbox_error`: Shakedown's runner or proxy reported an error during the run.
 * - `host_unreachable`: every request to one of the task's hosts failed
 *   before any response (DNS, TLS, connection), so the agent never reached the API.
 * - `strict_process_check`: the work's result passed every outcome check;
 *   only `noHttpErrorsFrom` failed, which an agent fails by exploring.
 */
export type RuleId = "sandbox_error" | "host_unreachable" | "strict_process_check";

export interface RuleInput {
  summary: RunSummary;
  manifest: TaskManifest;
  steps: readonly TrajectoryStep[];
  http: readonly HttpExchange[];
}

/** The first rule that explains the run, or undefined to ask the model. */
export function classifyByRules(input: RuleInput): RuleMatch | undefined {
  return sandboxError(input) ?? hostUnreachable(input) ?? strictProcessCheck(input);
}

function sandboxError({ steps }: RuleInput): RuleMatch | undefined {
  const error = steps.find((s) => s.kind === "error" && s.source !== "agent");
  if (error?.kind !== "error") return undefined;
  return {
    rule: "sandbox_error",
    category: "environment",
    rootCause: `Shakedown's ${error.source} failed during the run.`,
    explanation: `The ${error.source} reported: ${cut(error.message, 300)} The agent's result says nothing about the docs.`,
    evidence: [`S${error.index}`],
  };
}

function hostUnreachable({ manifest, http, summary }: RuleInput): RuleMatch | undefined {
  for (const host of manifest.hosts) {
    const sent = http.filter(
      (h) =>
        h.category !== "llm" && h.blocked === undefined && h.request.host.toLowerCase() === host,
    );
    if (sent.length === 0 || sent.some((h) => h.response !== undefined)) continue;
    const errors = [...new Set(sent.map((h) => h.error ?? "no response"))];
    const step = summary.events.find(
      (e) => e.kind === "request_failed" && e.text.includes(host),
    )?.step;
    return {
      rule: "host_unreachable",
      category: "environment",
      rootCause: `${host} was unreachable from the sandbox: none of ${sent.length} requests got a response.`,
      explanation: `Every request to ${host} failed before a response (${cut(errors.join("; "), 200)}). The API may have been down, or the sandbox's network failed; either way the agent never saw the API answer.`,
      evidence: step === undefined ? [] : [`S${step}`],
    };
  }
  return undefined;
}

function strictProcessCheck({ summary }: RuleInput): RuleMatch | undefined {
  const { failed, onlyProcessFailed } = summary.checks;
  if (!onlyProcessFailed || !failed.every((c) => c.type === "noHttpErrorsFrom")) return undefined;
  const ids = failed.map((c) => c.checkId).join(", ");
  const step = summary.failure?.step;
  return {
    rule: "strict_process_check",
    category: "task_defect",
    rootCause: `The work passed every outcome check; only ${ids} failed, after a failed request while the agent explored.`,
    explanation: `${ids} fails a run if any request to the host got an error. Agents try URLs before they find the right one, so this check measures guessing, not the result (ADR 0030). Remove it from the task. ${summary.http.failedBeforeFirstHit ?? 0} failed requests came before the first right call: a measure worth reading, not a failure.`,
    evidence: step === undefined ? [] : [`S${step}`],
  };
}

function cut(text: string, max: number): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max)}[…]` : line;
}
