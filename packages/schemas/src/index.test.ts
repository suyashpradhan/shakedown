import { describe, expect, it } from "vitest";
import { SCHEMA_VERSION } from "./index.js";

describe("SCHEMA_VERSION", () => {
  it("is a positive integer, so readers can compare versions numerically", () => {
    expect(Number.isInteger(SCHEMA_VERSION)).toBe(true);
    expect(SCHEMA_VERSION).toBeGreaterThan(0);
  });
});
