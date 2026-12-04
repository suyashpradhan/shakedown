import { readFileSync } from "node:fs";
import { TrajectoryStepSchema } from "@shakedown-dev/schemas";
import { describe, expect, it } from "vitest";
import {
  CUT_SHORT,
  DEFAULT_MAX_OUTPUT_TOKENS,
  OPENCODE_AGENT,
  OPENCODE_SESSION_TITLE,
  openCodeInvocation,
  parseOpenCodeOutput,
  runOpenCode,
  type Sandbox,
} from "./opencode.js";
import type { ExecOptions, ExecResult } from "./run-environment.js";

// Unit tests: no Docker. The fixtures are real `opencode run --format json`
// output from OpenCode 1.19.6 (account ids and cookies scrubbed from the 402).

const fixture = (name: string) =>
  readFileSync(new URL(`./fixtures/opencode/${name}`, import.meta.url), "utf8");

/** One event line, the way OpenCode prints it. */
const line = (event: object) =>
  JSON.stringify({ timestamp: 1_796_316_000_000, sessionID: "ses_x", ...event });

const tool = (name: string, state: object, callID = "call_1") =>
  line({ type: "tool_use", part: { type: "tool", tool: name, callID, state } });

describe("openCodeInvocation", () => {
  it("runs headless with JSON events, permissions granted, a fixed title and the chosen model", () => {
    const { command, env, input } = openCodeInvocation({
      model: { provider: "openrouter", id: "anthropic/claude-sonnet-5.5" },
      prompt: 'Add a "hello" route.\nUse Express.',
    });
    expect(command).toEqual([
      "opencode",
      "run",
      "--format",
      "json",
      "--auto",
      "--title",
      OPENCODE_SESSION_TITLE,
      "--model",
      "openrouter/anthropic/claude-sonnet-5.5",
    ]);
    // The prompt goes on stdin, untouched, never as an argument.
    expect(input).toBe('Add a "hello" route.\nUse Express.');
    expect(env).toEqual({
      OPENCODE_EXPERIMENTAL_OUTPUT_TOKEN_MAX: String(DEFAULT_MAX_OUTPUT_TOKENS),
    });
  });

  it("caps output tokens per call as asked", () => {
    const { env } = openCodeInvocation({
      model: { provider: "openrouter", id: "m" },
      prompt: "p",
      maxOutputTokens: 2048,
    });
    expect(env.OPENCODE_EXPERIMENTAL_OUTPUT_TOKEN_MAX).toBe("2048");
  });
});

describe("parseOpenCodeOutput", () => {
  it("turns a real run into valid trajectory steps", () => {
    const { steps, usage, errors, unrecognized } = parseOpenCodeOutput(
      fixture("write-and-cat.jsonl"),
    );
    for (const step of steps) TrajectoryStepSchema.parse(step);
    expect(steps.map((s) => s.index)).toEqual(steps.map((_, i) => i));
    expect(steps).toMatchObject([
      {
        kind: "file_edit",
        path: "hello.txt",
        operation: "create",
        callId: "toolu_014dxAkPBWrkwr92dzgRJGTh",
      },
      {
        kind: "shell",
        command: "cat hello.txt",
        exitCode: 0,
        output: { text: "hi\n", totalBytes: 3, truncated: false },
      },
      { kind: "usage", inputTokens: 10_492, outputTokens: 154, costUsd: 0.0013884 },
      { kind: "message", role: "assistant", text: expect.stringContaining("hello.txt") },
      { kind: "usage", inputTokens: 10_711, outputTokens: 38 },
    ]);
    // A tool step is stamped with when the tool started, not when OpenCode printed it.
    expect(steps[1]?.at).toBe(new Date(1_796_316_074_607).toISOString());
    expect(usage).toEqual({
      inputTokens: 21_203,
      outputTokens: 192,
      costUsd: 0.0013884 + 0.000151705,
      modelCalls: 2,
    });
    expect(errors).toEqual([]);
    expect(unrecognized).toBe(0);
  });

  it("reports a provider's refusal as an error step", () => {
    const { steps, errors } = parseOpenCodeOutput(fixture("provider-402.jsonl"));
    expect(steps).toHaveLength(1);
    expect(steps[0]).toMatchObject({ kind: "error", source: "agent" });
    expect(errors[0]).toMatch(/^APIError \(402\): This request requires more credits/);
    // Only the message is kept, not the response headers and body around it.
    expect(JSON.stringify(steps)).not.toContain("responseHeaders");
  });

  it("marks a write over an existing file, and an edit, as modifications", () => {
    const { steps } = parseOpenCodeOutput(
      [
        tool("write", {
          status: "completed",
          input: { filePath: "/workspace/src/a.ts", content: "x" },
          metadata: { exists: true },
        }),
        tool("edit", {
          status: "completed",
          input: { filePath: "/workspace/b.ts", oldString: "a", newString: "b" },
          metadata: {},
        }),
        tool("write", {
          status: "completed",
          input: { filePath: "/tmp/outside.txt" },
          metadata: { exists: false },
        }),
      ].join("\n"),
    );
    expect(steps).toMatchObject([
      { kind: "file_edit", path: "src/a.ts", operation: "modify" },
      { kind: "file_edit", path: "b.ts", operation: "modify" },
      // Outside the workspace, the path stays absolute.
      { kind: "file_edit", path: "/tmp/outside.txt", operation: "create" },
    ]);
  });

  it("keeps a failing command's exit code, and leaves it out when unknown", () => {
    const { steps } = parseOpenCodeOutput(
      [
        tool("bash", {
          status: "completed",
          input: { command: "npm test" },
          output: "1 failed",
          metadata: { exit: 1 },
        }),
        tool("bash", {
          status: "completed",
          input: { command: "sleep 999" },
          output: "",
          metadata: {},
        }),
      ].join("\n"),
    );
    expect(steps[0]).toMatchObject({ kind: "shell", exitCode: 1, output: { text: "1 failed" } });
    expect(steps[1]).not.toHaveProperty("exitCode");
  });

  it("records other tools, and failed calls, as a call and its result", () => {
    const { steps } = parseOpenCodeOutput(
      [
        tool(
          "webfetch",
          {
            status: "completed",
            input: { url: "https://docs.example.test" },
            output: "<html>",
            metadata: {},
          },
          "c1",
        ),
        tool(
          "bash",
          {
            status: "error",
            input: { command: "rm -rf /" },
            error: "permission denied",
            metadata: {},
          },
          "c2",
        ),
      ].join("\n"),
    );
    expect(steps).toMatchObject([
      {
        kind: "tool_call",
        callId: "c1",
        tool: "webfetch",
        input: { url: "https://docs.example.test" },
      },
      { kind: "tool_result", callId: "c1", output: { text: "<html>" }, isError: false },
      { kind: "tool_call", callId: "c2", tool: "bash" },
      { kind: "tool_result", callId: "c2", output: { text: "permission denied" }, isError: true },
    ]);
  });

  it("keeps only a preview of long output, cut at a character boundary", () => {
    const output = `${"a".repeat(9)}é${"b".repeat(100)}`; // é is 2 bytes, at bytes 9–10
    const { steps } = parseOpenCodeOutput(
      tool("bash", {
        status: "completed",
        input: { command: "cat big" },
        output,
        metadata: { exit: 0 },
      }),
      { previewBytes: 10 },
    );
    expect(steps[0]).toMatchObject({
      kind: "shell",
      output: { text: "a".repeat(9), totalBytes: 111, truncated: true },
    });
  });

  it("includes reasoning, and skips empty text", () => {
    const { steps } = parseOpenCodeOutput(
      [
        line({ type: "reasoning", part: { text: "Check the docs first." } }),
        line({ type: "text", part: { text: "  \n" } }),
      ].join("\n"),
    );
    expect(steps).toMatchObject([{ kind: "reasoning", text: "Check the docs first." }]);
  });

  it("counts lines it can't read instead of failing the run", () => {
    const { steps, unrecognized } = parseOpenCodeOutput(
      [
        "not json",
        line({ type: "step_start", part: {} }), // known, deliberately skipped
        line({ type: "some_future_event", part: {} }),
        line({ type: "text" }), // known type, unexpected shape
        "",
        line({ type: "text", part: { text: "still here" } }),
      ].join("\n"),
    );
    expect(unrecognized).toBe(3);
    expect(steps).toMatchObject([{ index: 0, kind: "message", text: "still here" }]);
  });
});

describe("runOpenCode", () => {
  /** A stand-in sandbox that records the call and answers with `result`. */
  function fakeSandbox(result: Partial<ExecResult>) {
    const calls: Array<{ command: readonly string[]; options: ExecOptions }> = [];
    const sandbox: Sandbox = {
      exec: async (command, options) => {
        calls.push({ command, options });
        return { exitCode: 0, stdout: "", stderr: "", timedOut: false, ...result };
      },
    };
    return { sandbox, calls };
  }
  const spec = {
    model: { provider: "openrouter", id: "anthropic/claude-haiku-5.5" },
    prompt: "Do it.",
    timeoutMs: 60_000,
  };

  it("passes the prompt on stdin and starts the trajectory with it", async () => {
    const { sandbox, calls } = fakeSandbox({ stdout: fixture("write-and-cat.jsonl") });
    const result = await runOpenCode(sandbox, spec);
    expect(calls[0]?.options).toMatchObject({ timeoutMs: 60_000, input: "Do it." });
    expect(result.agent).toEqual(OPENCODE_AGENT);
    expect(result.exitReason).toBe("completed");
    expect(result.steps[0]).toMatchObject({
      index: 0,
      kind: "message",
      role: "user",
      text: "Do it.",
    });
    expect(result.steps.slice(1).map((s) => s.kind)).toEqual([
      "file_edit",
      "shell",
      "usage",
      "message",
      "usage",
    ]);
    expect(result.rawEvents).toBe(fixture("write-and-cat.jsonl"));
    for (const step of result.steps) TrajectoryStepSchema.parse(step);
  });

  it("calls a provider error an infrastructure failure: it says nothing about the docs", async () => {
    const { sandbox } = fakeSandbox({ stdout: fixture("provider-402.jsonl"), exitCode: 1 });
    const result = await runOpenCode(sandbox, spec);
    expect(result.exitReason).toBe("infra_error");
    expect(result.errors).toHaveLength(1);
  });

  it("calls a silent crash an infrastructure failure, with stderr's last lines", async () => {
    const { sandbox } = fakeSandbox({ exitCode: 139, stderr: "line 1\nSegmentation fault\n" });
    const result = await runOpenCode(sandbox, spec);
    expect(result.exitReason).toBe("infra_error");
    expect(result.steps.at(-1)).toMatchObject({
      kind: "error",
      source: "runner",
      message: "OpenCode exited with 139: line 1\nSegmentation fault",
    });
  });

  it("calls a clean exit in the middle of the agent's turn an infrastructure failure", async () => {
    // The first model call of a real run, which asked for tools, and nothing
    // after: what OpenCode printed when the host slept and the next call's
    // connection died. It still exited 0.
    const firstCall = fixture("write-and-cat.jsonl").split("\n").slice(0, 4).join("\n");
    const { sandbox } = fakeSandbox({ stdout: firstCall, exitCode: 0 });
    const result = await runOpenCode(sandbox, spec);
    expect(result.exitReason).toBe("infra_error");
    expect(result.errors).toEqual([CUT_SHORT]);
    expect(result.steps.at(-1)).toMatchObject({
      kind: "error",
      source: "runner",
      message: CUT_SHORT,
    });
  });

  it("calls a run that ends on the agent's answer completed, and reads why each call ended", async () => {
    const { sandbox } = fakeSandbox({ stdout: fixture("write-and-cat.jsonl") });
    expect((await runOpenCode(sandbox, spec)).exitReason).toBe("completed");
    expect(parseOpenCodeOutput(fixture("write-and-cat.jsonl")).lastStepReason).toBe("stop");
    expect(parseOpenCodeOutput("").lastStepReason).toBeUndefined();
  });

  it("reports the time limit as a timeout, keeping what happened before it", async () => {
    const partial = fixture("write-and-cat.jsonl").split("\n").slice(0, 3).join("\n");
    const { sandbox } = fakeSandbox({ stdout: partial, exitCode: 124, timedOut: true });
    const result = await runOpenCode(sandbox, spec);
    expect(result.exitReason).toBe("timeout");
    expect(result.steps.map((s) => s.kind)).toEqual(["message", "file_edit", "shell"]);
  });
});
