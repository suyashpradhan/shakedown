import type { ExecOptions, Sandbox } from "@shakedownhq/runner";
import { describe, expect, it } from "vitest";
import { type CommandOutput, referenceAgent } from "./prove.js";

describe("referenceAgent", () => {
  it("passes the caller's signal to every command it runs", async () => {
    const seen: Array<AbortSignal | undefined> = [];
    const sandbox: Sandbox = {
      exec: async (_command, options: ExecOptions) => {
        seen.push(options.signal);
        return { exitCode: 0, stdout: "", stderr: "", timedOut: false };
      },
    };
    const controller = new AbortController();
    const agent = referenceAgent(
      new Map([
        ["alpha", { files: [{ path: "index.js", content: "1\n" }], commands: ["node index.js"] }],
      ]),
      new Map<string, CommandOutput[]>(),
    );
    await agent(sandbox, {
      model: { provider: "openrouter", id: "m/none" },
      prompt: "Do it.",
      timeoutMs: 10_000,
      taskId: "alpha",
      signal: controller.signal,
    });
    expect(seen).toHaveLength(2);
    expect(seen.every((s) => s === controller.signal)).toBe(true);
  });
});
