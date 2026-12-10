import type {
  FindingCategory,
  HttpExchange,
  RunSummary,
  TaskManifest,
  TrajectoryStep,
} from "@shakedownhq/schemas";
import { errorBody } from "./recovered.js";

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
 * - `rejected_key`: the proxy sent a configured key's real value, the host
 *   answered 401 saying the key is invalid, and no request carrying it got a
 *   2xx (ADR 0083). The key's value is wrong, not the docs.
 * - `strict_process_check`: the work's result passed every outcome check;
 *   only `noHttpErrorsFrom` failed, which an agent fails by exploring.
 */
export type RuleId = "sandbox_error" | "host_unreachable" | "rejected_key" | "strict_process_check";

export interface RuleInput {
  summary: RunSummary;
  manifest: TaskManifest;
  steps: readonly TrajectoryStep[];
  http: readonly HttpExchange[];
}

/** The first rule that explains the run, or undefined to ask the model. */
export function classifyByRules(input: RuleInput): RuleMatch | undefined {
  return (
    sandboxError(input) ?? hostUnreachable(input) ?? rejectedKey(input) ?? strictProcessCheck(input)
  );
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

/**
 * The API says the key is wrong, not missing or malformed: those can be the
 * docs showing the wrong header, so they go to the model.
 */
const INVALID_KEY = /invalid|not valid|unknown|revoked|expired|incorrect|bad (api )?key/i;
const NOT_THE_VALUE = /missing|required|format|malformed|scheme|header/i;

function rejectedKey({ manifest, http, summary }: RuleInput): RuleMatch | undefined {
  const hosts = new Set(manifest.hosts.map((h) => h.toLowerCase()));
  const carried = http.filter(
    (h) =>
      h.category !== "llm" &&
      h.blocked === undefined &&
      hosts.has(h.request.host.toLowerCase()) &&
      (h.secrets?.swapped.length ?? 0) > 0,
  );
  const names = [...new Set(carried.flatMap((h) => h.secrets?.swapped ?? []))].sort();
  for (const name of names) {
    const sent = carried.filter((h) => h.secrets?.swapped.includes(name));
    if (sent.some((h) => (h.response?.status ?? 0) >= 200 && (h.response?.status ?? 0) < 300)) {
      continue;
    }
    const rejected = sent.filter((h) => h.response?.status === 401);
    const said = rejected.map((h) => errorBody(h.response?.body?.text));
    const first = said[0];
    if (first === undefined) continue;
    const text = (s: { code?: string; message: string }) => `${s.code ?? ""} ${s.message}`;
    if (!said.every((s) => INVALID_KEY.test(text(s)) && !NOT_THE_VALUE.test(text(s)))) continue;
    const host = (rejected[0] as HttpExchange).request.host;
    const step = summary.events.find(
      (e) => e.kind === "request_failed" && e.text.includes(host) && e.text.endsWith("→ 401"),
    )?.step;
    const answer = `401${first.code === undefined ? "" : ` ${first.code}`}: "${first.message}"`;
    return {
      rule: "rejected_key",
      category: "environment",
      rootCause: `${host} rejected the real ${name}: ${rejected.length} ${rejected.length === 1 ? "request" : "requests"} that carried it got ${answer}`,
      explanation: `The agent sees a placeholder by design, and Shakedown's proxy put the real ${name} on its requests to ${host}. The API refused it and accepted it on no request. Check the value of ${name} in .env or your shell, and that it's a key for this server. If the key is right, the docs may describe how to send it wrongly.`,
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
