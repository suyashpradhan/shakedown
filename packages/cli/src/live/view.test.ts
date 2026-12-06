import { PassThrough, Writable } from "node:stream";
import type { PlannedRun } from "@shakedown-dev/core";
import { describe, expect, it } from "vitest";
import { printRunEvent } from "../commands/run.js";
import { type CliContext, createContext, type LiveTarget } from "../context.js";
import { startLiveView } from "./view.js";
import { withLiveView } from "./with-live-view.js";

/**
 * A stream that isn't a terminal: Ink then writes the printed lines and only
 * the last frame of the board, which is what a test can read.
 */
function target(stdoutIsTerminal = true): LiveTarget & { output: () => string } {
  const stream = new PassThrough();
  let output = "";
  stream.on("data", (chunk) => {
    output += String(chunk);
  });
  return {
    stream: Object.assign(stream, { columns: 80, isTTY: false }) as unknown as NodeJS.WriteStream,
    color: false,
    stdoutIsTerminal,
    output: () => output,
  };
}

function planned(id: string, fixId?: string): PlannedRun {
  return {
    task: { manifest: { id } },
    agent: "opencode",
    model: { provider: "openrouter", id: "m" },
    repeatIndex: 0,
    ...(fixId === undefined ? {} : { arm: { experiment: { id: "e", fixId, arm: "fix" } } }),
  } as unknown as PlannedRun;
}

const clock = () => {
  let t = 0;
  return () => (t += 1000);
};

describe("startLiveView", () => {
  it("prints logged lines once, above the board, and leaves the last board on screen", async () => {
    const t = target();
    const view = startLiveView(t, { now: clock() });
    view.log("Writing tasks\n");
    view.update({ type: "planned", runs: [planned("weather")] });
    view.log("a warning\nwith two lines\n");
    await view.stop();
    expect(t.output()).toMatch(
      /^Writing tasks\na warning\nwith two lines\nRunning agents · 1 task · 1 run\n {2}weather {2}·\n0 of 1 run done · \d+s · \$0\.0000\n$/,
    );
  });

  it("keeps a finished board in the scrollback when the next set of runs starts", async () => {
    const t = target();
    const view = startLiveView(t, { now: clock() });
    view.update({ type: "planned", runs: [planned("weather", "fix-a")] });
    view.update({ type: "planned", runs: [planned("weather", "fix-b")] });
    await view.stop();
    await view.stop(); // a second stop does nothing
    const out = t.output();
    expect(out.indexOf("Measuring fix-a")).toBeGreaterThanOrEqual(0);
    expect(out.indexOf("Measuring fix-a")).toBeLessThan(out.indexOf("Measuring fix-b"));
    expect(out.match(/Measuring fix-b/g)).toHaveLength(1);
  });
});

describe("startLiveView on a slow stream", () => {
  it("returns from stop() only once the last frame is written, so the summary comes after it", async () => {
    let written = "";
    // Each write finishes 20 ms later, as on a busy terminal.
    const stream = new Writable({
      write(chunk, _encoding, done) {
        setTimeout(() => {
          written += String(chunk);
          done();
        }, 20);
      },
    });
    const slow = Object.assign(stream, { columns: 80, isTTY: false });
    const view = startLiveView(
      { stream: slow as unknown as NodeJS.WriteStream, color: false, stdoutIsTerminal: true },
      { now: clock() },
    );
    view.update({ type: "planned", runs: [planned("weather")] });
    await view.stop();
    expect(written).toContain("0 of 1 run done");
  });
});

describe("withLiveView", () => {
  function context(live?: LiveTarget) {
    const out: string[] = [];
    const err: string[] = [];
    const ctx = createContext({
      stdout: (s) => out.push(s),
      stderr: (s) => err.push(s),
      ...(live === undefined ? {} : { live }),
    });
    return { ctx, out, err };
  }

  it("does nothing without a terminal: progress stays one line per event", async () => {
    const { ctx } = context();
    const seen = await withLiveView(ctx, async (inner) => inner);
    expect(seen).toBe(ctx);
  });

  it("sends stderr, and stdout when it's the same terminal, through the view", async () => {
    const t = target(true);
    const { ctx, out, err } = context(t);
    await withLiveView(ctx, async (inner) => {
      inner.io.stderr("progress\n");
      inner.io.stdout("result\n");
    });
    expect(out).toEqual([]);
    expect(err).toEqual([]);
    // With no board yet, Ink's last frame is empty: one blank line, before the summary.
    expect(t.output()).toBe("progress\nresult\n\n");
  });

  it("still sends results to stdout when it's a pipe, and stops the view when the work throws", async () => {
    const t = target(false);
    const { ctx, out } = context(t);
    let inner: CliContext | undefined;
    await expect(
      withLiveView(ctx, async (c) => {
        inner = c;
        c.io.stdout("result\n");
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(out).toEqual(["result\n"]);
    // Stopped: logging now adds nothing to the stream.
    const before = t.output();
    inner?.live?.log("late\n");
    await new Promise((r) => setTimeout(r, 50));
    expect(t.output()).toBe(before);
  });

  it("shows only runs that didn't pass as lines, since the board shows the passes", async () => {
    const t = target(true);
    const { ctx } = context(t);
    const run = planned("weather");
    const finished = (status: "pass" | "fail", position: number) =>
      ({
        type: "finished",
        position,
        total: 2,
        runId: `r${position}`,
        run,
        exitReason: "completed",
        verdict: { status, reasons: status === "fail" ? ["Failed: the file says hi."] : [] },
        costUsd: 0,
        judgeCostUsd: 0,
        durationMs: 1000,
      }) as const;
    await withLiveView(ctx, async (inner) => {
      printRunEvent({ type: "planned", runs: [run, run] }, inner, false);
      printRunEvent({ type: "started", runId: "r1", run, position: 1, total: 2 }, inner, false);
      printRunEvent({ type: "progress", runId: "r1", modelCalls: 1, costUsd: 0 }, inner, false);
      printRunEvent(finished("pass", 1) as never, inner, false);
      printRunEvent(finished("fail", 2) as never, inner, false);
    });
    const out = t.output();
    expect(out).not.toContain("✓ pass");
    expect(out).toContain("✗ fail [2/2] weather");
    expect(out).toContain("Failed: the file says hi.");
    expect(out).toContain("  weather  ✓·");
  });
});
