import { describe, expect, it } from "vitest";
import { z } from "zod";
import { ERROR_CODES, parseOrThrow, ShakedownError, TaskManifestSchema } from "./index.js";

describe("ShakedownError", () => {
  it("takes its category from the code, so the two can't disagree", () => {
    for (const [code, category] of Object.entries(ERROR_CODES)) {
      const error = new ShakedownError(code as keyof typeof ERROR_CODES, "x");
      expect(error.category).toBe(category);
    }
  });

  it("is a real Error with a name, a hint and a cause", () => {
    const cause = new Error("connect ENOENT /var/run/docker.sock");
    const error = new ShakedownError("DOCKER_UNAVAILABLE", "Docker is not running", {
      hint: "Start Docker Desktop and retry.",
      cause,
    });
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe("ShakedownError");
    expect(error.hint).toBe("Start Docker Desktop and retry.");
    expect(error.cause).toBe(cause);
  });
});

describe("parseOrThrow", () => {
  it("returns the parsed value with defaults applied", () => {
    const schema = z.object({ tags: z.array(z.string()).default([]) });
    expect(parseOrThrow(schema, {}, { code: "INVALID_CONFIG", source: "x" })).toEqual({ tags: [] });
  });

  it("throws one error listing every problem with its path", () => {
    const input = { id: "Bad Id", target: { docsUrl: "file:///etc/passwd" }, timeoutSec: "60" };
    let thrown: unknown;
    try {
      parseOrThrow(TaskManifestSchema, input, {
        code: "INVALID_TASK",
        source: "tasks/bad/task.yaml",
        hint: "See docs/task-format.md.",
      });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(ShakedownError);
    const error = thrown as ShakedownError;
    expect(error.code).toBe("INVALID_TASK");
    expect(error.hint).toBe("See docs/task-format.md.");
    expect(error.cause).toBeInstanceOf(z.ZodError);
    expect(error.message).toMatch(/^tasks\/bad\/task\.yaml is invalid:\n/);
    expect(error.message).toContain("→ at id");
    expect(error.message).toContain("→ at target.docsUrl");
    expect(error.message).toContain("→ at timeoutSec");
  });
});
