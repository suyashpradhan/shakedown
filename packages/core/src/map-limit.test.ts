import { describe, expect, it } from "vitest";
import { mapLimit } from "./map-limit.js";

const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

describe("mapLimit", () => {
  it("keeps the items' order and never has more than `limit` in flight", async () => {
    let running = 0;
    let most = 0;
    const out = await mapLimit([1, 2, 3, 4, 5], 2, async (n) => {
      running += 1;
      most = Math.max(most, running);
      await tick();
      running -= 1;
      return n * 10;
    });
    expect(out).toEqual([10, 20, 30, 40, 50]);
    expect(most).toBe(2);
  });

  it("after a failure starts nothing new, and waits for what's in flight before failing (ADR 0082)", async () => {
    const started: number[] = [];
    const finished: number[] = [];
    const result = mapLimit([1, 2, 3, 4, 5], 2, async (n) => {
      started.push(n);
      if (n === 1) throw new Error("budget spent");
      await tick();
      finished.push(n);
      return n;
    });
    await expect(result).rejects.toThrow("budget spent");
    // 2 was already running when 1 failed: it finished before the error
    // came back, so nothing it does lands after the caller has moved on.
    expect(started).toEqual([1, 2]);
    expect(finished).toEqual([2]);
  });

  it("returns nothing for nothing", async () => {
    expect(await mapLimit([], 3, async () => 1)).toEqual([]);
  });
});
