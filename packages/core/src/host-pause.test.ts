import { afterEach, describe, expect, it, vi } from "vitest";
import {
  aboutDuration,
  HOST_PAUSE_GAP_MS,
  HOST_PAUSE_SLACK_MS,
  HostPauseWatch,
} from "./host-pause.js";

// The watch with a clock the test moves. 17:43:10 to 17:50:03 UTC is the
// real sleep that cut a run short on 2026-12-04 (the Mac's power log).
const SLEPT = Date.parse("2026-12-04T17:43:10Z");
const WOKE = Date.parse("2026-12-04T17:50:03Z");

function watchAt(start: number) {
  let now = start;
  const watch = new HostPauseWatch({ now: () => now });
  return {
    watch,
    set: (t: number) => {
      now = t;
    },
  };
}

describe("HostPauseWatch", () => {
  afterEach(() => vi.useRealTimers());

  it("records a gap between ticks longer than 30 seconds as a pause, and nothing else", () => {
    const { watch, set } = watchAt(SLEPT - 2_000);
    for (const t of [SLEPT - 1_000, SLEPT, WOKE, WOKE + 1_000]) {
      set(t);
      watch.tick();
    }
    // A slow tick, but under the gap: no pause.
    set(WOKE + 1_000 + HOST_PAUSE_GAP_MS);
    watch.tick();
    // The clock set back (NTP): no pause, and no harm.
    set(WOKE);
    watch.tick();
    expect(watch.pauses).toEqual([{ from: SLEPT, to: WOKE }]);
  });

  it("counts a pause inside a run, and leaves out one that only touches its edges", () => {
    const { watch, set } = watchAt(SLEPT);
    set(WOKE);
    watch.tick();
    // A run whose agent was working through the sleep.
    expect(watch.pausedMs(SLEPT - 5_000, WOKE + 20_000)).toBe(WOKE - SLEPT);
    // A run that started as the computer woke: a recorded pause can reach a
    // tick past the real one, so a second of overlap isn't a pause.
    expect(watch.pausedMs(WOKE - 1_000, WOKE + 60_000)).toBe(0);
    expect(watch.pausedMs(WOKE - HOST_PAUSE_SLACK_MS - 1, WOKE + 60_000)).toBe(
      HOST_PAUSE_SLACK_MS + 1,
    );
    // A run that ended before the lid closed.
    expect(watch.pausedMs(SLEPT - 60_000, SLEPT)).toBe(0);
  });

  it("counts a pause that has just ended, before the timer has had a chance to tick", () => {
    const { watch, set } = watchAt(SLEPT);
    set(WOKE);
    // No tick since the computer woke: asking ticks first.
    expect(watch.pausedMs(SLEPT)).toBe(WOKE - SLEPT);
  });

  it("ticks on its own once started, and stops when told", () => {
    vi.useFakeTimers();
    let now = SLEPT;
    const watch = new HostPauseWatch({ now: () => now }).start(1_000);
    now = WOKE;
    vi.advanceTimersByTime(1_000);
    expect(watch.pauses).toEqual([{ from: SLEPT, to: WOKE }]);
    watch.stop();
    now = WOKE + 10 * 60_000;
    vi.advanceTimersByTime(5_000);
    expect(watch.pauses).toHaveLength(1);
  });
});

describe("aboutDuration", () => {
  it("rounds to seconds under a minute and a half, minutes after", () => {
    expect(aboutDuration(45_400)).toBe("about 45 seconds");
    expect(aboutDuration(WOKE - SLEPT)).toBe("about 7 minutes");
  });
});
