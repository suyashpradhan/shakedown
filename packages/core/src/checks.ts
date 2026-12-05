import type { Sandbox } from "@shakedown-dev/runner";
import {
  type CheckResult,
  type CheckSpec,
  type ExitReason,
  type HttpExchange,
  HttpExchangeSchema,
  SCHEMA_VERSION,
  ShakedownError,
  type Verdict,
} from "@shakedown-dev/schemas";

// The checks engine: runs a task's checks after the agent stops, and turns
// their results and the agent's exit reason into a verdict (ADR 0022).
//
// Checks never run on the host:
// - Workspace and command checks run inside the sandbox, as the agent's user.
//   A symlink the agent made can only point at what the agent could already
//   read. Paths reach the shell as positional arguments, never as script text.
// - HTTP checks read the proxy's records, which hold placeholders, not keys.

/**
 * File contents and command output beyond this are not searched. It bounds
 * the memory a check uses, and how long a regular expression can run.
 */
export const MAX_MATCH_BYTES = 1024 * 1024;

const FILE_TIMEOUT_MS = 30_000;
/** Evidence quotes at most this many characters of a file or output. */
const QUOTE_CHARS = 200;
/** Failing HTTP evidence lists at most this many requests. */
const LISTED_REQUESTS = 5;

export interface CheckContext {
  sandbox: Sandbox;
  /**
   * The agent's HTTP traffic: the records taken when the agent stopped.
   * Command checks may call APIs too, and those requests aren't the agent's.
   */
  http: readonly HttpExchange[];
}

/** Runs every check in order, each to a result. A check that can't run is `error`, not a throw. */
export async function runChecks(
  checks: readonly CheckSpec[],
  context: CheckContext,
): Promise<CheckResult[]> {
  const results: CheckResult[] = [];
  // One at a time: two command checks could otherwise fight over a port or a file.
  for (const check of checks) results.push(await runCheck(check, context));
  return results;
}

type Outcome = Pick<CheckResult, "status" | "evidence">;

export async function runCheck(check: CheckSpec, context: CheckContext): Promise<CheckResult> {
  const started = performance.now();
  let outcome: Outcome;
  try {
    outcome = await evaluate(check, context);
  } catch (error) {
    outcome = { status: "error", evidence: `The check couldn't run: ${errorMessage(error)}` };
  }
  return {
    checkId: check.id,
    ...outcome,
    durationMs: Math.round(performance.now() - started),
  };
}

function evaluate(check: CheckSpec, { sandbox, http }: CheckContext): Promise<Outcome> | Outcome {
  switch (check.type) {
    case "fileExists":
      return fileExists(sandbox, check.path);
    case "fileContains":
      return fileContains(sandbox, check);
    case "commandSucceeds":
      return commandSucceeds(sandbox, check);
    case "commandOutputMatches":
      return commandOutputMatches(sandbox, check);
    case "httpRequestMade":
      return httpRequestMade(http, check);
    case "noHttpErrorsFrom":
      return noHttpErrorsFrom(http, check);
  }
}

// --- Workspace checks -----------------------------------------------------------

async function fileExists(sandbox: Sandbox, path: string): Promise<Outcome> {
  // -L follows a symlink, so a link to a file counts and a dangling one doesn't.
  const result = await sandbox.exec(["stat", "-L", "-c", "%F|%s", "--", path], {
    timeoutMs: FILE_TIMEOUT_MS,
  });
  if (result.timedOut) throw new Error(`reading ${path} timed out`);
  if (result.exitCode !== 0) {
    return { status: "fail", evidence: `${path} does not exist.` };
  }
  const [type = "", size = "0"] = result.stdout.trim().split("|");
  if (type === "regular file" || type === "regular empty file") {
    return { status: "pass", evidence: `${path} exists (${size} bytes).` };
  }
  return { status: "fail", evidence: `${path} exists but is a ${type}, not a file.` };
}

/** Prints the file's first `$2` bytes; exit 3 if it's missing, 4 if it isn't a regular file. */
const READ_FILE =
  'if [ -f "$1" ]; then head -c "$2" -- "$1"; elif [ -e "$1" ]; then exit 4; else exit 3; fi';

async function fileContains(
  sandbox: Sandbox,
  check: Extract<CheckSpec, { type: "fileContains" }>,
): Promise<Outcome> {
  const { path, pattern, regex } = check;
  const result = await sandbox.exec(
    ["sh", "-c", READ_FILE, "sh", path, String(MAX_MATCH_BYTES + 1)],
    { timeoutMs: FILE_TIMEOUT_MS },
  );
  if (result.timedOut) throw new Error(`reading ${path} timed out`);
  if (result.exitCode === 3) return { status: "fail", evidence: `${path} does not exist.` };
  if (result.exitCode === 4) return { status: "fail", evidence: `${path} is not a file.` };
  if (result.exitCode !== 0) {
    throw new Error(
      `reading ${path} failed (exit ${result.exitCode}): ${firstLine(result.stderr)}`,
    );
  }

  const content = result.stdout;
  const truncated = Buffer.byteLength(content) > MAX_MATCH_BYTES;
  const searched = truncated ? " (first 1 MB searched)" : "";
  const what = regex ? `a match for /${pattern}/` : quote(pattern);
  const found = find(content, pattern, regex);
  if (found) {
    return {
      status: "pass",
      evidence: `${path} contains ${regex ? `/${pattern}/ as ${quote(found.text)}` : quote(pattern)} on line ${lineOf(content, found.index)}.`,
    };
  }
  return {
    status: "fail",
    evidence: `${path} (${Buffer.byteLength(content)} bytes) has no ${what}${searched}. It starts: ${quote(content.slice(0, QUOTE_CHARS))}`,
  };
}

// --- Command checks ---------------------------------------------------------------

async function commandSucceeds(
  sandbox: Sandbox,
  check: Extract<CheckSpec, { type: "commandSucceeds" }>,
): Promise<Outcome> {
  const result = await sandbox.exec(["sh", "-c", check.command], {
    timeoutMs: check.timeoutSec * 1000,
  });
  if (result.timedOut) {
    return {
      status: "fail",
      evidence: `Timed out after ${check.timeoutSec}s.${outputTail(result.stdout, result.stderr)}`,
    };
  }
  if (result.exitCode === 0) return { status: "pass", evidence: "Exited 0." };
  return {
    status: "fail",
    evidence: `Exited ${result.exitCode}.${outputTail(result.stdout, result.stderr)}`,
  };
}

async function commandOutputMatches(
  sandbox: Sandbox,
  check: Extract<CheckSpec, { type: "commandOutputMatches" }>,
): Promise<Outcome> {
  const result = await sandbox.exec(["sh", "-c", check.command], {
    timeoutMs: check.timeoutSec * 1000,
  });
  const output =
    check.stream === "stdout"
      ? result.stdout
      : check.stream === "stderr"
        ? result.stderr
        : joinLines(result.stdout, result.stderr);
  // The end of the output is where results usually are, so keep that part.
  const searched = lastBytes(output, MAX_MATCH_BYTES);
  const ended = result.timedOut
    ? `timed out after ${check.timeoutSec}s`
    : `exited ${result.exitCode}`;
  // A match counts even after a timeout: "server listening" from a server
  // that never exits is the point of some checks.
  const found = find(searched, check.pattern, true);
  if (found) {
    return {
      status: "pass",
      evidence: `${check.stream} matched /${check.pattern}/ as ${quote(found.text)} (${ended}).`,
    };
  }
  return {
    status: "fail",
    evidence: `${check.stream} has no match for /${check.pattern}/ (${ended}). It ends: ${quote(searched.slice(-QUOTE_CHARS))}`,
  };
}

// --- HTTP checks --------------------------------------------------------------------

function httpRequestMade(
  http: readonly HttpExchange[],
  check: Extract<CheckSpec, { type: "httpRequestMade" }>,
): Outcome {
  const { sent, blocked } = toHost(http, check.host);
  const matching = sent.filter((r) => matchesHttpCheck(r, check));
  const [first] = matching;
  if (first) {
    const more = matching.length > 1 ? ` (and ${matching.length - 1} more)` : "";
    return { status: "pass", evidence: `${describe(first)}${more}.` };
  }
  if (sent.length === 0) {
    const refused = blocked > 0 ? ` (${blocked} blocked by the proxy)` : "";
    return { status: "fail", evidence: `No requests to ${check.host}${refused}.` };
  }
  return {
    status: "fail",
    evidence: `None of ${sent.length} requests to ${check.host} matched: ${listed(sent)}.`,
  };
}

/**
 * True when a request the proxy let through satisfies an `httpRequestMade`
 * check: its host, and the method, path and status when the check gives them.
 */
export function matchesHttpCheck(
  record: HttpExchange,
  check: Extract<CheckSpec, { type: "httpRequestMade" }>,
): boolean {
  return (
    record.blocked === undefined &&
    record.request.host.toLowerCase() === check.host &&
    (check.method === undefined || record.request.method === check.method) &&
    (check.pathPattern === undefined || new RegExp(check.pathPattern).test(pathOf(record))) &&
    (check.status === undefined || record.response?.status === check.status)
  );
}

function noHttpErrorsFrom(
  http: readonly HttpExchange[],
  check: Extract<CheckSpec, { type: "noHttpErrorsFrom" }>,
): Outcome {
  const { sent } = toHost(http, check.host);
  const failed = sent.filter((r) => r.response === undefined || r.response.status >= 400);
  if (failed.length > 0) {
    return {
      status: "fail",
      evidence: `${failed.length} of ${sent.length} requests to ${check.host} failed: ${listed(failed)}.`,
    };
  }
  // No requests at all also passes: whether the agent called the API is
  // httpRequestMade's question. Saying so keeps the pass honest.
  return {
    status: "pass",
    evidence:
      sent.length === 0
        ? `No requests to ${check.host}, so none failed.`
        : `All ${sent.length} requests to ${check.host} succeeded.`,
  };
}

/** Requests the proxy let through to `host`, and how many it blocked. */
function toHost(http: readonly HttpExchange[], host: string) {
  const all = http.filter((r) => r.request.host.toLowerCase() === host);
  return {
    sent: all.filter((r) => r.blocked === undefined),
    blocked: all.filter((r) => r.blocked).length,
  };
}

function pathOf(record: HttpExchange): string {
  try {
    const url = new URL(record.request.url);
    return `${url.pathname}${url.search}`;
  } catch {
    return record.request.url;
  }
}

function describe(record: HttpExchange): string {
  const outcome =
    record.response?.status ?? (record.error ? `error: ${record.error}` : "no response");
  return `${record.request.method} ${record.request.host}${pathOf(record)} → ${outcome}`;
}

function listed(records: readonly HttpExchange[]): string {
  const shown = records.slice(0, LISTED_REQUESTS).map(describe).join("; ");
  const rest = records.length - LISTED_REQUESTS;
  return rest > 0 ? `${shown}; and ${rest} more` : shown;
}

/**
 * Parses `http.jsonl`. Every line is checked against the schema; a partial
 * last line (the proxy was killed mid-write) is skipped rather than fatal.
 *
 * @throws ShakedownError `INTERNAL` for any other malformed line
 */
export function parseHttpRecords(text: string): HttpExchange[] {
  const lines = text.split("\n");
  const records: HttpExchange[] = [];
  lines.forEach((line, i) => {
    if (line.trim() === "") return;
    let json: unknown;
    try {
      json = JSON.parse(line);
    } catch (error) {
      const isLast = lines.slice(i + 1).every((rest) => rest.trim() === "");
      if (isLast) return;
      throw new ShakedownError("INTERNAL", `http.jsonl line ${i + 1} is not JSON`, {
        cause: error,
      });
    }
    const parsed = HttpExchangeSchema.safeParse(json);
    if (!parsed.success) {
      throw new ShakedownError("INTERNAL", `http.jsonl line ${i + 1} doesn't match the schema`, {
        cause: parsed.error,
      });
    }
    records.push(parsed.data);
  });
  return records;
}

// --- Verdict --------------------------------------------------------------------------

export interface VerdictInput {
  runId: string;
  exitReason: ExitReason;
  checks: readonly CheckSpec[];
  results: readonly CheckResult[];
}

/**
 * The run's verdict, from how the agent stopped and what the checks found.
 * In order of precedence:
 *
 * 1. `error`: our infrastructure failed, a check couldn't run, or the task has
 *    no checks. The run says nothing about the docs.
 * 2. `incomplete`: the agent ran out of time or steps, or was stopped, even if
 *    the checks pass: it didn't finish on its own.
 * 3. `fail`: a check failed.
 * 4. `pass`: every check passed.
 */
export function decideVerdict({ runId, exitReason, checks, results }: VerdictInput): Verdict {
  const verdict = (status: Verdict["status"], reasons: string[]): Verdict => ({
    schemaVersion: SCHEMA_VERSION,
    runId,
    status,
    reasons,
    checks: [...results],
  });
  const description = new Map(checks.map((c) => [c.id, c.description]));
  const failed = results.filter((r) => r.status === "fail");
  const failures = failed.map(
    (r) => `Failed: ${description.get(r.checkId) ?? r.checkId} ${r.evidence}`,
  );

  if (exitReason === "infra_error") {
    return verdict("error", ["Infrastructure error: the run says nothing about the docs."]);
  }
  const broken = results.filter((r) => r.status === "error");
  if (broken.length > 0) {
    return verdict(
      "error",
      broken.map((r) => `Check ${r.checkId}: ${r.evidence}`),
    );
  }
  if (results.length === 0) {
    return verdict("error", ["The task has no checks, so nothing was verified."]);
  }
  if (exitReason !== "completed") {
    const why = {
      timeout: "The agent ran out of time.",
      max_steps: "The agent ran out of steps.",
      aborted: "The run was stopped before the agent finished.",
    }[exitReason];
    return verdict("incomplete", [why, ...failures]);
  }
  if (failed.length > 0) return verdict("fail", failures);
  return verdict("pass", [`All ${results.length} checks passed.`]);
}

// --- Helpers ----------------------------------------------------------------------------

/**
 * The first match of `pattern` in `text`. Regular expressions use the `m`
 * flag, so `^` and `$` match at line boundaries, as in grep.
 */
function find(
  text: string,
  pattern: string,
  regex: boolean,
): { index: number; text: string } | undefined {
  if (!regex) {
    const index = text.indexOf(pattern);
    return index === -1 ? undefined : { index, text: pattern };
  }
  const match = new RegExp(pattern, "m").exec(text);
  return match ? { index: match.index, text: match[0] } : undefined;
}

/** stdout then stderr, with one line break between them (not two when stdout ends with one). */
function joinLines(first: string, second: string): string {
  return first === "" || first.endsWith("\n") ? `${first}${second}` : `${first}\n${second}`;
}

function lineOf(text: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
}

function lastBytes(text: string, max: number): string {
  const bytes = Buffer.from(text, "utf8");
  if (bytes.length <= max) return text;
  // Starting mid-character yields one replacement character at most: fine for a search.
  return bytes.subarray(bytes.length - max).toString("utf8");
}

function outputTail(stdout: string, stderr: string): string {
  const tail = `${stdout}${stderr}`.trim().slice(-QUOTE_CHARS);
  return tail === "" ? " No output." : ` Output ends: ${quote(tail)}`;
}

function quote(text: string): string {
  const short = text.length > QUOTE_CHARS ? `${text.slice(0, QUOTE_CHARS)}…` : text;
  return JSON.stringify(short);
}

function firstLine(text: string): string {
  return text.trim().split("\n")[0] ?? "";
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
