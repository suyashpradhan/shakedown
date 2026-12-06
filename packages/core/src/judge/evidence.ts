import type { CheckResult, CheckSpec, HttpExchange, TrajectoryStep } from "@shakedown-dev/schemas";

// What the judge sees of a run (ADR 0032): the checks' results, the agent's
// steps, its requests and its diff, each labelled so the judge can cite it.
// Every label shown is recorded; a citation the judge makes that isn't among
// them points at nothing real.

/** Size caps, in characters, so one run's evidence stays around 25k tokens. */
export const EVIDENCE_LIMITS = {
  steps: 40_000,
  http: 10_000,
  diff: 40_000,
  /** Per step: an assistant message, a shell command's output, a tool's input or result. */
  message: 800,
  output: 600,
  tool: 300,
} as const;

/** Files whose diffs say nothing a reviewer needs, and can be huge. */
const NOISY_FILES = /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|npm-shrinkwrap\.json)$/;

/** A `git diff`'s sections, each with the path it's about (when it can be read). */
function diffSections(diff: string): Array<{ path: string | undefined; text: string }> {
  return diff
    .split(/^(?=diff --git )/m)
    .filter((s) => s.trim() !== "")
    .map((text) => ({ path: /^diff --git a\/(.+?) b\//.exec(text)?.[1], text }));
}

/** The diff without lockfiles. */
export function dropNoisyFiles(diff: string): string {
  return diffSections(diff)
    .filter((s) => s.path === undefined || !NOISY_FILES.test(s.path))
    .map((s) => s.text)
    .join("");
}

export interface EvidenceInput {
  checks: readonly CheckSpec[];
  results: readonly CheckResult[];
  steps: readonly TrajectoryStep[];
  /** The agent's own requests, as the proxy recorded them. */
  http: readonly HttpExchange[];
  /** `git diff` of the workspace, as saved with the run. */
  diff: string;
}

export interface Evidence {
  checks: string;
  steps: string;
  http: string;
  diff: string;
  /** Every label shown: `S3`, `H1`, `file:src/app.js`. */
  citations: Set<string>;
}

export function buildEvidence(input: EvidenceInput): Evidence {
  const citations = new Set<string>();

  const description = new Map(input.checks.map((c) => [c.id, c.description]));
  const checks = input.results
    .map((r) => `- ${r.checkId} (${r.status}): ${description.get(r.checkId) ?? ""} ${r.evidence}`)
    .join("\n");

  const stepLines = input.steps.flatMap((step) => {
    const line = stepLine(step);
    return line === undefined ? [] : [{ id: `S${step.index}`, line }];
  });
  const steps = keepEnds(stepLines, EVIDENCE_LIMITS.steps, citations, "steps");

  // The agent's model traffic is its own business; the product's requests are the evidence.
  // The dashboard's Run detail page numbers them the same way (dashboard/src/model/run.ts).
  const requests = input.http
    .filter((h) => h.category !== "llm")
    .map((h, i) => ({ id: `H${i + 1}`, line: httpLine(h) }));
  const http = keepEnds(requests, EVIDENCE_LIMITS.http, citations, "requests");

  const diff = trimDiff(input.diff, citations);
  return { checks, steps, http, diff, citations };
}

/** One step as a line of evidence, or undefined for steps that say nothing (usage, reasoning). */
export function stepLine(step: TrajectoryStep): string | undefined {
  switch (step.kind) {
    case "message":
      // The prompt is shown separately; system messages are the agent's own setup.
      return step.role === "assistant"
        ? `assistant: ${cut(step.text, EVIDENCE_LIMITS.message)}`
        : undefined;
    case "tool_call":
      return `tool ${step.tool}: ${cut(JSON.stringify(step.input) ?? "", EVIDENCE_LIMITS.tool)}`;
    case "tool_result":
      return `${step.isError ? "tool error" : "tool result"}: ${cut(step.output.text, EVIDENCE_LIMITS.tool)}`;
    case "shell": {
      const status = step.exitCode === undefined ? "exit unknown" : `exit ${step.exitCode}`;
      const output = step.output?.text.trim()
        ? `\n${indent(cut(step.output.text, EVIDENCE_LIMITS.output))}`
        : "";
      return `$ ${step.command} (${status})${output}`;
    }
    case "file_edit":
      return `${step.operation} ${step.path}`;
    case "error":
      return `error (${step.source}): ${cut(step.message, EVIDENCE_LIMITS.tool)}`;
    case "reasoning":
    case "http":
    case "usage":
      return undefined;
  }
}

function httpLine(h: HttpExchange): string {
  let path = h.request.url;
  try {
    const url = new URL(h.request.url);
    path = `${url.pathname}${url.search}`;
  } catch {
    // Keep the URL as recorded.
  }
  const outcome = h.blocked
    ? `blocked: ${h.blocked.reason}`
    : h.response
      ? `${h.response.status}`
      : `failed: ${h.error ?? "no response"}`;
  return `${h.request.method} ${h.request.host}${cut(path, 300)} → ${outcome}`;
}

/**
 * The entries as `[id] line`, within `limit` characters. When they don't fit,
 * the first quarter and the last three quarters of the budget are kept: how
 * the agent started, and how it finished. Only labels shown become citable.
 */
function keepEnds(
  entries: ReadonlyArray<{ id: string; line: string }>,
  limit: number,
  citations: Set<string>,
  noun: string,
): string {
  const render = (e: { id: string; line: string }) => `[${e.id}] ${e.line}`;
  const total = entries.reduce((n, e) => n + render(e).length + 1, 0);
  let kept: Array<{ id: string; line: string } | string> = [...entries];
  if (total > limit) {
    type Entry = (typeof entries)[number];
    const head: Entry[] = [];
    const tail: Entry[] = [];
    let used = 0;
    for (const e of entries) {
      if (used + render(e).length + 1 > limit / 4) break;
      head.push(e);
      used += render(e).length + 1;
    }
    used = 0;
    for (const e of [...entries].reverse()) {
      if (used + render(e).length + 1 > (limit * 3) / 4 || head.includes(e)) break;
      tail.unshift(e);
      used += render(e).length + 1;
    }
    const omitted = entries.length - head.length - tail.length;
    kept = [...head, `[… ${omitted} ${noun} omitted]`, ...tail];
  }
  return kept
    .map((e) => {
      if (typeof e === "string") return e;
      citations.add(e.id);
      return render(e);
    })
    .join("\n");
}

/** The diff without lockfiles, within its cap. Each file shown becomes citable as `file:<path>`. */
function trimDiff(diff: string, citations: Set<string>): string {
  const kept: string[] = [];
  let used = 0;
  let omitted = 0;
  for (const { path, text: section } of diffSections(dropNoisyFiles(diff))) {
    if (used + section.length > EVIDENCE_LIMITS.diff) {
      omitted++;
      continue;
    }
    kept.push(section);
    used += section.length;
    if (path !== undefined) citations.add(`file:${path}`);
  }
  if (omitted > 0) kept.push(`[… ${omitted} more files omitted]\n`);
  return kept.join("") || "(no changes)\n";
}

function cut(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}[…]` : text;
}

function indent(text: string): string {
  return text
    .trimEnd()
    .split("\n")
    .map((line) => `    ${line}`)
    .join("\n");
}
