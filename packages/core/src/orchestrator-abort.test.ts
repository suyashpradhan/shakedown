import { tmpdir } from "node:os";
import { join } from "node:path";
import { ShakedownConfigSchema } from "@shakedownhq/schemas";
import { describe, expect, it } from "vitest";
import type { LoadedConfig } from "./config.js";
import { runAll } from "./orchestrator.js";

// The parts of aborting runAll that need no Docker. Stopping runs in flight
// is in orchestrator.test.ts, with the Docker tests.

describe("runAll with an AbortSignal", () => {
  it("does nothing once aborted, not even Docker's start-up sweep", async () => {
    const loaded: LoadedConfig = {
      path: join(tmpdir(), "shakedown.config.ts"),
      config: ShakedownConfigSchema.parse({ models: [{ provider: "openrouter", id: "m/x" }] }),
      paths: { tasksDir: join(tmpdir(), "tasks"), outDir: join(tmpdir(), "never-written") },
      hash: "0".repeat(64),
    };
    // A docker binary that can't exist: if runAll got as far as the sweep, the error would say so.
    await expect(
      runAll({
        loaded,
        tasks: [],
        secrets: [],
        signal: AbortSignal.abort(),
        docker: { binary: "/nonexistent/docker" },
      }),
    ).rejects.toMatchObject({ code: "ABORTED" });
  });
});
