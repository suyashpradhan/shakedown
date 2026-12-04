import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DOCKER_LABEL_PREFIX } from "@shakedown-dev/runner";
import { afterAll, describe, expect, it } from "vitest";
import { buildCalibrationSet } from "./build.js";

// Builds the calibration set into <repo>/calibration (ADR 0033): the example
// tasks' reference solutions, the planted runs, and real OpenCode runs, all
// through the real orchestrator against the real APIs. Only passing runs are
// kept. It writes into the repository, so it has its own switch, apart from
// the other live tests. Needs Docker, OPENROUTER_API_KEY (the agent runs cost
// money: the example configs cap each project at $3) and STRIPE_SECRET_KEY
// (test mode). Takes a while.
//
//   SHAKEDOWN_BUILD_CALIBRATION=1 pnpm vitest run packages/core/src/calibration/build-set.live.test.ts
//
// It refuses to write over an existing set. SHAKEDOWN_AGENT_REPEATS sets the
// agent runs per task (default 2).

const BUILD = process.env.SHAKEDOWN_BUILD_CALIBRATION === "1";

describe.skipIf(!BUILD)("build the calibration set (live)", () => {
  const repo = fileURLToPath(new URL("../../../../", import.meta.url));
  const work = mkdtempSync(join(tmpdir(), "shakedown-calibration-build-"));
  afterAll(() => rmSync(work, { recursive: true, force: true }));

  it("writes a set with agent, reference and planted runs, with both answers expected", async () => {
    const set = await buildCalibrationSet({
      repo,
      toDir: join(repo, "calibration"),
      work,
      agentRepeats: Number(process.env.SHAKEDOWN_AGENT_REPEATS ?? "2"),
      labels: { [`${DOCKER_LABEL_PREFIX}.test`]: "calibration-build" },
      onProgress: (line) => console.log(line),
    });
    const count = (origin: string) => set.runs.filter((r) => r.origin === origin).length;
    console.log(
      `${set.runs.length} runs: ${count("agent")} agent, ${count("reference")} reference, ${count("planted")} planted`,
    );
    expect(count("agent")).toBeGreaterThan(0);
    expect(count("reference")).toBeGreaterThan(0);
    const expected = set.runs.flatMap((r) => Object.values(r.expected));
    expect(expected).toContain("not_met");
    expect(expected).toContain("met");
  }, 3_600_000);
});
