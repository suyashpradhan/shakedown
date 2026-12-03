import type { ExecOptions, ExecResult, Sandbox } from "@shakedown-dev/runner";
import {
  type CheckSpec,
  type CheckSpecInput,
  CheckSpecSchema,
  type HttpExchange,
  ShakedownError,
  VerdictSchema,
} from "@shakedown-dev/schemas";
import { describe, expect, it } from "vitest";
import { decideVerdict, MAX_MATCH_BYTES, parseHttpRecords, runCheck, runChecks } from "./checks.js";

// Unit tests with a stand-in sandbox and hand-made HTTP records. The real
// sandbox runs the same checks in checks-sandbox.test.ts.

const check = (input: Omit<CheckSpecInput, "id" | "description"> & Partial<CheckSpecInput>) =>
  CheckSpecSchema.parse({ id: "the-check", description: "The thing works.", ...input });

/** A sandbox whose `exec` answers with `reply(command)` and records each call. */
function sandbox(reply: (command: readonly string[]) => Partial<ExecResult> | Error = () => ({})) {
  const calls: Array<{ command: readonly string[]; options: ExecOptions }> = [];
  const fake: Sandbox = {
    exec: async (command, options) => {
      calls.push({ command, options });
      const answer = reply(command);
      if (answer instanceof Error) throw answer;
      return { exitCode: 0, stdout: "", stderr: "", timedOut: false, ...answer };
    },
  };
  return { fake, calls };
}

const run = (spec: CheckSpec, reply?: Parameters<typeof sandbox>[0], http: HttpExchange[] = []) =>
  runCheck(spec, { sandbox: sandbox(reply).fake, http });

let nextId = 0;
function exchange(
  method: string,
  url: string,
  outcome: number | { error: string } | "blocked",
): HttpExchange {
  const { host } = new URL(url);
  return {
    id: `x${nextId++}`,
    startedAt: "2026-12-03T12:00:00.000Z",
    durationMs: 5,
    category: "target",
    request: { method, url, host, headers: {} },
    ...(typeof outcome === "number" ? { response: { status: outcome, headers: {} } } : {}),
    ...(typeof outcome === "object" ? outcome : {}),
    ...(outcome === "blocked" ? { blocked: { rule: "allowlist", reason: "not allowed" } } : {}),
  };
}

describe("workspace checks", () => {
  it("pass a path to the shell as an argument, never as script text", async () => {
    const { fake, calls } = sandbox(() => ({ stdout: "hi" }));
    const path = "a b/$(touch pwned)'.txt";
    await runChecks(
      [check({ type: "fileExists", path }), check({ type: "fileContains", path, pattern: "hi" })],
      {
        sandbox: fake,
        http: [],
      },
    );
    for (const { command } of calls) {
      expect(command).toContain(path);
      expect(command.filter((arg) => arg !== path).join(" ")).not.toContain("pwned");
    }
  });

  it("fileExists: a regular file passes; anything else, or nothing, fails", async () => {
    const spec = check({ type: "fileExists", path: "out.txt" });
    expect(await run(spec, () => ({ stdout: "regular file|12\n" }))).toMatchObject({
      status: "pass",
      evidence: "out.txt exists (12 bytes).",
    });
    expect(await run(spec, () => ({ stdout: "regular empty file|0\n" }))).toMatchObject({
      status: "pass",
    });
    expect(await run(spec, () => ({ stdout: "directory|4096\n" }))).toMatchObject({
      status: "fail",
      evidence: "out.txt exists but is a directory, not a file.",
    });
    expect(await run(spec, () => ({ exitCode: 1, stderr: "No such file" }))).toMatchObject({
      status: "fail",
      evidence: "out.txt does not exist.",
    });
  });

  it("fileContains: finds a substring, and says on which line", async () => {
    const spec = check({
      type: "fileContains",
      path: "app.js",
      pattern: "stripe.customers.create",
    });
    const file = "import Stripe from 'stripe';\n\nawait stripe.customers.create({});\n";
    expect(await run(spec, () => ({ stdout: file }))).toMatchObject({
      status: "pass",
      evidence: 'app.js contains "stripe.customers.create" on line 3.',
    });
  });

  it("fileContains: a regular expression matches line by line, like grep", async () => {
    const spec = check({
      type: "fileContains",
      path: "a.txt",
      pattern: "^total: \\d+$",
      regex: true,
    });
    expect(await run(spec, () => ({ stdout: "header\ntotal: 42\nfooter\n" }))).toMatchObject({
      status: "pass",
      evidence: 'a.txt contains /^total: \\d+$/ as "total: 42" on line 2.',
    });
  });

  it("fileContains: a regex pattern is literal unless regex is set", async () => {
    const spec = check({ type: "fileContains", path: "a.txt", pattern: "a.c" });
    expect(await run(spec, () => ({ stdout: "abc" }))).toMatchObject({ status: "fail" });
    expect(await run(spec, () => ({ stdout: "a.c" }))).toMatchObject({ status: "pass" });
  });

  it("fileContains: fails with what the file starts with, or why there's no file", async () => {
    const spec = check({ type: "fileContains", path: "a.txt", pattern: "needle" });
    expect(await run(spec, () => ({ stdout: "hay\nhay\n" }))).toMatchObject({
      status: "fail",
      evidence: 'a.txt (8 bytes) has no "needle". It starts: "hay\\nhay\\n"',
    });
    expect(await run(spec, () => ({ exitCode: 3 }))).toMatchObject({
      evidence: "a.txt does not exist.",
    });
    expect(await run(spec, () => ({ exitCode: 4 }))).toMatchObject({
      evidence: "a.txt is not a file.",
    });
  });

  it("fileContains: reads at most 1 MB, and says so", async () => {
    const { fake, calls } = sandbox(() => ({ stdout: "x".repeat(MAX_MATCH_BYTES + 1) }));
    const result = await runCheck(
      check({ type: "fileContains", path: "big.log", pattern: "needle" }),
      {
        sandbox: fake,
        http: [],
      },
    );
    expect(calls[0]?.command.at(-1)).toBe(String(MAX_MATCH_BYTES + 1));
    expect(result.evidence).toContain("(first 1 MB searched)");
  });
});

describe("command checks", () => {
  it("commandSucceeds: runs the command with sh -c and its own time limit", async () => {
    const { fake, calls } = sandbox();
    const result = await runCheck(
      check({ type: "commandSucceeds", command: "npm test", timeoutSec: 90 }),
      {
        sandbox: fake,
        http: [],
      },
    );
    expect(calls[0]).toEqual({ command: ["sh", "-c", "npm test"], options: { timeoutMs: 90_000 } });
    expect(result).toMatchObject({ status: "pass", evidence: "Exited 0." });
  });

  it("commandSucceeds: a non-zero exit or a timeout fails, quoting the end of the output", async () => {
    const spec = check({ type: "commandSucceeds", command: "node verify.js" });
    expect(
      await run(spec, () => ({ exitCode: 1, stderr: "Error: No such customer\n" })),
    ).toMatchObject({
      status: "fail",
      evidence: 'Exited 1. Output ends: "Error: No such customer"',
    });
    expect(await run(spec, () => ({ exitCode: 124, timedOut: true }))).toMatchObject({
      status: "fail",
      evidence: "Timed out after 60s. No output.",
    });
  });

  it("commandOutputMatches: searches the chosen stream", async () => {
    const reply = () => ({ stdout: "id: cus_123\n", stderr: "warning: deprecated\n" });
    const base = { type: "commandOutputMatches", command: "node show.js" } as const;
    expect(await run(check({ ...base, pattern: "cus_\\w+" }), reply)).toMatchObject({
      status: "pass",
      evidence: 'stdout matched /cus_\\w+/ as "cus_123" (exited 0).',
    });
    expect(await run(check({ ...base, pattern: "deprecated" }), reply)).toMatchObject({
      status: "fail",
    });
    expect(
      await run(check({ ...base, pattern: "deprecated", stream: "stderr" }), reply),
    ).toMatchObject({
      status: "pass",
    });
    expect(
      await run(check({ ...base, pattern: "cus_.*\\n.*deprecated", stream: "both" }), reply),
    ).toMatchObject({
      status: "pass",
    });
  });

  it("commandOutputMatches: a match counts even if the command had to be stopped", async () => {
    const spec = check({
      type: "commandOutputMatches",
      command: "npm start",
      pattern: "listening on \\d+",
    });
    expect(
      await run(spec, () => ({ stdout: "listening on 3000\n", exitCode: 124, timedOut: true })),
    ).toMatchObject({
      status: "pass",
      evidence: 'stdout matched /listening on \\d+/ as "listening on 3000" (timed out after 60s).',
    });
  });

  it("a check that can't run is an error, not a failure, and doesn't stop the others", async () => {
    let call = 0;
    const { fake } = sandbox(() =>
      call++ === 0
        ? new ShakedownError("SANDBOX_FAILED", "the sandbox is gone: no such container")
        : {},
    );
    const results = await runChecks(
      [
        check({ id: "first", type: "commandSucceeds", command: "true" }),
        check({ id: "second", type: "commandSucceeds", command: "true" }),
      ],
      { sandbox: fake, http: [] },
    );
    expect(results).toMatchObject([
      {
        checkId: "first",
        status: "error",
        evidence: "The check couldn't run: the sandbox is gone: no such container",
      },
      { checkId: "second", status: "pass" },
    ]);
  });
});

describe("HTTP checks", () => {
  const http = [
    exchange("GET", "https://api.stripe.com/v1/products?limit=3", 200),
    exchange("POST", "https://api.stripe.com/v1/customers", 400),
    exchange("POST", "https://api.stripe.com/v1/customers", 200),
    exchange("GET", "https://evil.example/exfil", "blocked"),
    exchange("GET", "https://api.open-meteo.com/v1/forecast", { error: "connection reset" }),
  ];
  const made = (input: object) =>
    runCheck(check({ type: "httpRequestMade", ...input } as CheckSpecInput), {
      sandbox: sandbox().fake,
      http,
    });

  it("httpRequestMade: matches host, method, path (with query) and status", async () => {
    expect(
      await made({
        host: "api.stripe.com",
        method: "POST",
        pathPattern: "^/v1/customers$",
        status: 200,
      }),
    ).toMatchObject({
      status: "pass",
      evidence: "POST api.stripe.com/v1/customers → 200.",
    });
    expect(await made({ host: "api.stripe.com", pathPattern: "limit=3" })).toMatchObject({
      status: "pass",
    });
    expect(await made({ host: "api.stripe.com", method: "POST" })).toMatchObject({
      evidence: "POST api.stripe.com/v1/customers → 400 (and 1 more).",
    });
  });

  it("httpRequestMade: on failure, lists what the agent did send", async () => {
    expect(await made({ host: "api.stripe.com", method: "DELETE" })).toMatchObject({
      status: "fail",
      evidence:
        "None of 3 requests to api.stripe.com matched: GET api.stripe.com/v1/products?limit=3 → 200; POST api.stripe.com/v1/customers → 400; POST api.stripe.com/v1/customers → 200.",
    });
    expect(await made({ host: "api.github.com" })).toMatchObject({
      evidence: "No requests to api.github.com.",
    });
  });

  it("httpRequestMade: a request the proxy blocked wasn't made", async () => {
    expect(await made({ host: "evil.example" })).toMatchObject({
      status: "fail",
      evidence: "No requests to evil.example (1 blocked by the proxy).",
    });
  });

  it("noHttpErrorsFrom: an error status or a failed connection fails it", async () => {
    const none = (host: string) =>
      runCheck(check({ type: "noHttpErrorsFrom", host }), { sandbox: sandbox().fake, http });
    expect(await none("api.stripe.com")).toMatchObject({
      status: "fail",
      evidence: "1 of 3 requests to api.stripe.com failed: POST api.stripe.com/v1/customers → 400.",
    });
    expect(await none("api.open-meteo.com")).toMatchObject({
      status: "fail",
      evidence:
        "1 of 1 requests to api.open-meteo.com failed: GET api.open-meteo.com/v1/forecast → error: connection reset.",
    });
    expect(await none("api.github.com")).toMatchObject({
      status: "pass",
      evidence: "No requests to api.github.com, so none failed.",
    });
  });
});

describe("parseHttpRecords", () => {
  const record = exchange("GET", "https://api.stripe.com/v1/products", 200);

  it("reads every line, checked against the schema", () => {
    const text = `${JSON.stringify(record)}\n${JSON.stringify(record)}\n`;
    expect(parseHttpRecords(text)).toHaveLength(2);
    expect(parseHttpRecords("")).toEqual([]);
  });

  it("skips a cut-off last line, as a killed proxy leaves", () => {
    const text = `${JSON.stringify(record)}\n${JSON.stringify(record).slice(0, 40)}`;
    expect(parseHttpRecords(text)).toHaveLength(1);
  });

  it("refuses a malformed line anywhere else", () => {
    expect(() => parseHttpRecords(`{oops\n${JSON.stringify(record)}\n`)).toThrow(
      /line 1 is not JSON/,
    );
    expect(() => parseHttpRecords(`${JSON.stringify({ id: "x" })}\n`)).toThrow(
      /line 1 doesn't match/,
    );
  });
});

describe("decideVerdict", () => {
  const checks = [
    check({
      id: "file-written",
      description: "hello.txt exists.",
      type: "fileExists",
      path: "hello.txt",
    }),
    check({
      id: "api-called",
      description: "The agent called the API.",
      type: "httpRequestMade",
      host: "api.stripe.com",
    }),
  ];
  const result = (checkId: string, status: "pass" | "fail" | "error", evidence = "…") => ({
    checkId,
    status,
    evidence,
    durationMs: 1,
  });
  const decide = (
    exitReason: Parameters<typeof decideVerdict>[0]["exitReason"],
    results: ReturnType<typeof result>[],
  ) => {
    const verdict = decideVerdict({ runId: "run-1", exitReason, checks, results });
    VerdictSchema.parse(verdict);
    return verdict;
  };
  const allPass = [result("file-written", "pass"), result("api-called", "pass")];
  const oneFails = [
    result("file-written", "pass"),
    result("api-called", "fail", "No requests to api.stripe.com."),
  ];

  it("passes only when the agent finished and every check passed", () => {
    expect(decide("completed", allPass)).toMatchObject({
      status: "pass",
      reasons: ["All 2 checks passed."],
    });
  });

  it("fails with each failed check's description and evidence", () => {
    expect(decide("completed", oneFails)).toMatchObject({
      status: "fail",
      reasons: ["Failed: The agent called the API. No requests to api.stripe.com."],
    });
  });

  it("is incomplete when the agent didn't finish, even if the checks pass", () => {
    expect(decide("timeout", allPass)).toMatchObject({
      status: "incomplete",
      reasons: ["The agent ran out of time."],
    });
    expect(decide("max_steps", oneFails).reasons).toHaveLength(2);
    expect(decide("aborted", allPass).status).toBe("incomplete");
  });

  it("is an error when our side failed, whatever the checks say", () => {
    expect(decide("infra_error", allPass).status).toBe("error");
    expect(
      decide("completed", [
        result("file-written", "error", "The check couldn't run: gone"),
        result("api-called", "fail"),
      ]),
    ).toMatchObject({
      status: "error",
      reasons: ["Check file-written: The check couldn't run: gone"],
    });
  });

  it("never passes a task with no checks", () => {
    expect(
      decideVerdict({ runId: "run-1", exitReason: "completed", checks: [], results: [] }).status,
    ).toBe("error");
  });

  it("keeps every check result", () => {
    expect(decide("completed", oneFails).checks).toEqual(oneFails);
  });
});
