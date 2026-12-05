// Notices when this process stopped running for a while: the computer slept
// (a laptop's lid closed), or the process was suspended. A run that spans such
// a pause says nothing about the docs: the sandbox froze with the host, the
// agent's open connection to the model died, and its time limit kept running
// on the wall clock (ADR 0043).
//
// How: a timer ticks every second. While the host sleeps, timers don't fire,
// so the first tick after waking sees a gap of minutes on the wall clock.
// Node's monotonic clock can't show this on macOS: libuv reads
// mach_continuous_time there, which keeps counting through sleep.

/** A gap between ticks longer than this is a pause. */
export const HOST_PAUSE_GAP_MS = 30_000;

/** How often the watch ticks while it runs. */
export const HOST_PAUSE_TICK_MS = 1_000;

/**
 * How much of a pause must overlap a stretch of time to count. A recorded
 * pause runs from the last tick before it to the first tick after, so it can
 * reach up to a tick past the real one at each end.
 */
export const HOST_PAUSE_SLACK_MS = 2 * HOST_PAUSE_TICK_MS;

export interface HostPause {
  /** The last tick before the pause, epoch ms. */
  from: number;
  /** The first tick after it, epoch ms. */
  to: number;
}

export interface HostPauseWatchOptions {
  /** Epoch ms. Default `Date.now`: the wall clock is the one that jumps. */
  now?: () => number;
  gapMs?: number;
}

export class HostPauseWatch {
  readonly #now: () => number;
  readonly #gapMs: number;
  readonly #pauses: HostPause[] = [];
  #last: number;
  #timer: ReturnType<typeof setInterval> | undefined;

  constructor(options: HostPauseWatchOptions = {}) {
    this.#now = options.now ?? Date.now;
    this.#gapMs = options.gapMs ?? HOST_PAUSE_GAP_MS;
    this.#last = this.#now();
  }

  /** Starts ticking. The timer doesn't keep the process alive. */
  start(tickMs = HOST_PAUSE_TICK_MS): this {
    if (this.#timer !== undefined) return this;
    this.#last = this.#now();
    this.#timer = setInterval(() => this.tick(), tickMs);
    this.#timer.unref();
    return this;
  }

  stop(): void {
    if (this.#timer !== undefined) clearInterval(this.#timer);
    this.#timer = undefined;
  }

  /** Records a pause if the last tick was too long ago. A clock set back is no pause. */
  tick(): void {
    const now = this.#now();
    if (now - this.#last > this.#gapMs) this.#pauses.push({ from: this.#last, to: now });
    this.#last = now;
  }

  /** The watch's clock, epoch ms: measure the stretch you ask about with it. */
  now(): number {
    return this.#now();
  }

  get pauses(): readonly HostPause[] {
    return this.#pauses;
  }

  /**
   * Milliseconds of pause within [from, to], counting only a pause that
   * overlaps by more than {@link HOST_PAUSE_SLACK_MS}. Ticks first, so a pause
   * that has just ended is counted even if the timer hasn't fired yet. Ask
   * only while the watch is running.
   */
  pausedMs(from: number, to: number = this.#now()): number {
    this.tick();
    let total = 0;
    for (const pause of this.#pauses) {
      const overlap = Math.min(pause.to, to) - Math.max(pause.from, from);
      if (overlap > HOST_PAUSE_SLACK_MS) total += overlap;
    }
    return total;
  }
}

/** "about 7 minutes", "about 45 seconds": for a run's reasons. */
export function aboutDuration(ms: number): string {
  const seconds = Math.round(ms / 1000);
  if (seconds < 90) return `about ${seconds} seconds`;
  return `about ${Math.round(seconds / 60)} minutes`;
}
