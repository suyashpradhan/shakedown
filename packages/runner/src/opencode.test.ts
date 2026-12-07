import { readFileSync } from "node:fs";
import { TrajectoryStepSchema } from "@shakedownhq/schemas";
import { describe, expect, it } from "vitest";
import {
  CUT_SHORT,
  DEFAULT_MAX_OUTPUT_TOKENS,
  describeToolCall,
  OPENCODE_AGENT,
  OPENCODE_SESSION_TITLE,
  openCodeInvocation,
  parseOpenCodeOutput,
  runOpenCode,
  type Sandbox,
  watchRunLimits,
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

describe("openCodeInvocation with a provider entry (ADR 0070)", () => {
  it("passes the entry to OpenCode as its config, and nothing without one", () => {
    const providerConfig = {
      npm: "@ai-sdk/openai-compatible",
      options: { baseURL: "https://llm.example.test/v1" },
    };
    const { command, env } = openCodeInvocation({
      model: { provider: "shakedown", id: "m", providerConfig },
      prompt: "p",
    });
    expect(command.at(-1)).toBe("shakedown/m");
    expect(JSON.parse(env.OPENCODE_CONFIG_CONTENT ?? "")).toEqual({
      provider: { shakedown: providerConfig },
    });
    expect(
      openCodeInvocation({ model: { provider: "openrouter", id: "m" }, prompt: "p" }).env,
    ).not.toHaveProperty("OPENCODE_CONFIG_CONTENT");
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

  it("stops the agent when the caller's signal fires", async () => {
    const { sandbox, calls } = fakeSandbox({ stdout: fixture("write-and-cat.jsonl") });
    const controller = new AbortController();
    await runOpenCode(sandbox, { ...spec, signal: controller.signal });
    const given = calls[0]?.options.signal;
    expect(given?.aborted).toBe(false);
    controller.abort();
    expect(given?.aborted).toBe(true);
  });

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

// A model call that asked for tools, as OpenCode 1.19.6 prints it (cost from
// a real run); a looping agent prints these until something stops it.
function callFinished(cost: number): string {
  return JSON.stringify({
    type: "step_finish",
    timestamp: 1796316074864,
    sessionID: "ses_test",
    part: {
      id: "prt_test",
      reason: "tool-calls",
      messageID: "msg_test",
      sessionID: "ses_test",
      type: "step-finish",
      tokens: { total: 100, input: 90, output: 10, reasoning: 0, cache: { write: 0, read: 0 } },
      cost,
    },
  });
}

describe("watchRunLimits", () => {
  it("counts model calls across chunks split anywhere, and stops once at the step limit", () => {
    const stops: string[] = [];
    const watch = watchRunLimits({ maxSteps: 3 }, (s) => stops.push(s.exitReason));
    const text = `${[callFinished(0.001), "not json", callFinished(0.001), callFinished(0.001), callFinished(0.001)].join("\n")}\n`;
    // Cut mid-event: a line counts only once it's whole.
    for (let i = 0; i < text.length; i += 37) watch.onStdout(text.slice(i, i + 37));
    expect(stops).toEqual(["max_steps"]);
    expect(watch.stop?.reason).toBe(
      "Shakedown stopped the run at its step limit: 3 model calls, the task's maxSteps.",
    );
  });

  it("stops at the spend limit, which wins when both are reached on the same call", () => {
    const watch = watchRunLimits({ maxSteps: 2, maxUsd: 0.05 }, () => {});
    watch.onStdout(`${callFinished(0.03)}\n`);
    expect(watch.stop).toBeUndefined();
    watch.onStdout(`${callFinished(0.03)}\n`);
    expect(watch.stop).toEqual({
      exitReason: "aborted",
      reason: "Shakedown stopped the run at its spend limit: $0.0600 of $0.05 after 2 model calls.",
    });
  });

  it("never stops without limits, or on events that aren't model calls", () => {
    const watch = watchRunLimits({}, () => {});
    for (let i = 0; i < 500; i++) watch.onStdout(`${callFinished(1)}\n`);
    expect(watch.stop).toBeUndefined();
    const limited = watchRunLimits({ maxSteps: 1 }, () => {});
    limited.onStdout(`${JSON.stringify({ type: "text", part: { text: "step_finish" } })}\n`);
    expect(limited.stop).toBeUndefined();
  });
});

describe("watchRunLimits progress", () => {
  const toolUse = (tool: string, input: Record<string, unknown>) =>
    JSON.stringify({
      type: "tool_use",
      timestamp: 1,
      sessionID: "s",
      part: { tool, callID: "c", state: { status: "completed", input } },
    });

  it("reports each tool call and model call, with the cost so far and the last thing done", () => {
    const seen: unknown[] = [];
    const watch = watchRunLimits(
      {},
      () => {},
      (p) => seen.push(p),
    );
    watch.onStdout(
      `${[
        toolUse("webfetch", { url: "https://docs.example.com/api", format: "markdown" }),
        callFinished(0.01),
        toolUse("bash", { command: "curl -s https://api.example.com/v1\necho done" }),
        JSON.stringify({ type: "text", part: { text: "tool_use" } }),
      ].join("\n")}\n`,
    );
    expect(seen).toEqual([
      { modelCalls: 0, costUsd: 0, activity: "fetch https://docs.example.com/api" },
      { modelCalls: 1, costUsd: 0.01, activity: "fetch https://docs.example.com/api" },
      { modelCalls: 1, costUsd: 0.01, activity: "$ curl -s https://api.example.com/v1" },
    ]);
  });

  it("stops reporting once a limit stopped the run", () => {
    const seen: unknown[] = [];
    const watch = watchRunLimits(
      { maxSteps: 1 },
      () => {},
      (p) => seen.push(p),
    );
    watch.onStdout(`${callFinished(0.01)}\n${toolUse("read", { filePath: "/workspace/a.py" })}\n`);
    expect(seen).toHaveLength(1);
  });
});

describe("describeToolCall", () => {
  it("says what each tool did in a few words", () => {
    expect(describeToolCall("bash", { command: "  ls -la\npwd" })).toBe("$ ls -la");
    expect(describeToolCall("edit", { filePath: "/workspace/src/app.py" })).toBe("edit src/app.py");
    expect(describeToolCall("write", { filePath: "/tmp/x" })).toBe("write /tmp/x");
    expect(describeToolCall("grep", { pattern: "api_key", path: "." })).toBe("grep api_key");
    expect(describeToolCall("task", { description: "find the endpoint" })).toBe(
      "task: find the endpoint",
    );
    expect(describeToolCall("todowrite", {})).toBe("todowrite");
    const long = describeToolCall("bash", { command: `echo ${"x".repeat(500)}` });
    expect(long).toHaveLength(200);
    expect(long.endsWith("…")).toBe(true);
  });
});

describe("runOpenCode with limits", () => {
  /** A sandbox running an agent that loops until its signal stops it. */
  function loopingSandbox() {
    let stopped = false;
    const sandbox: Sandbox = {
      exec: async (_command, options) => {
        let stdout = "";
        for (let i = 0; i < 1000 && options.signal?.aborted !== true; i++) {
          const chunk = `${callFinished(0.002)}\n`;
          stdout += chunk;
          options.onStdout?.(chunk);
        }
        stopped = options.signal?.aborted === true;
        // What a process killed by SIGTERM looks like.
        return { exitCode: 143, stdout, stderr: "", timedOut: false, stopped };
      },
    };
    return { sandbox, wasStopped: () => stopped };
  }
  const spec = {
    model: { provider: "openrouter", id: "mistralai/mistral-small-3.2-24b-instruct" },
    prompt: "Do it.",
    timeoutMs: 420_000,
  };

  it("stops an agent at the task's step limit and says so, as the agent's outcome", async () => {
    const { sandbox, wasStopped } = loopingSandbox();
    const result = await runOpenCode(sandbox, { ...spec, maxSteps: 60 });
    expect(wasStopped()).toBe(true);
    expect(result.exitReason).toBe("max_steps");
    expect(result.usage.modelCalls).toBe(60);
    expect(result.stopReason).toBe(
      "Shakedown stopped the run at its step limit: 60 model calls, the task's maxSteps.",
    );
    expect(result.steps.at(-1)).toMatchObject({
      kind: "error",
      source: "runner",
      message: result.stopReason,
    });
    // Not blamed on OpenCode: no "exited with 143", no cut-short turn.
    expect(result.errors).toEqual([]);
  });

  it("stops an agent at the run's spend limit", async () => {
    const { sandbox } = loopingSandbox();
    const result = await runOpenCode(sandbox, { ...spec, maxUsd: 0.1 });
    expect(result.exitReason).toBe("aborted");
    expect(result.usage.costUsd).toBeCloseTo(0.1);
    expect(result.stopReason).toContain("its spend limit: $0.1000 of $0.1 after 50 model calls");
  });
});
