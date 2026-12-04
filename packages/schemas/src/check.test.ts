import { describe, expect, it } from "vitest";
import { type CheckSpec, CheckSpecSchema } from "./index.js";

const base = { id: "prints-temperature", description: "The script prints a temperature" };

describe("CheckSpecSchema", () => {
  it.each<object>([
    { type: "fileExists", path: "weather.ts" },
    { type: "fileContains", path: "weather.ts", pattern: "api.open-meteo.com" },
    { type: "commandSucceeds", command: "node weather.js" },
    { type: "commandOutputMatches", command: "node weather.js", pattern: "-?\\d+(\\.\\d+)?" },
    { type: "httpRequestMade", host: "api.stripe.com", method: "POST", status: 200 },
    { type: "noHttpErrorsFrom", host: "api.open-meteo.com" },
  ])("accepts %o", (check) => {
    expect(CheckSpecSchema.safeParse({ ...base, ...check }).success).toBe(true);
  });

  it("applies defaults so the checks engine never handles missing values", () => {
    const parsed = CheckSpecSchema.parse({
      ...base,
      type: "commandOutputMatches",
      command: "x",
      pattern: "y",
    });
    expect(parsed).toMatchObject({ stream: "stdout", timeoutSec: 60 });
    const contains = CheckSpecSchema.parse({
      ...base,
      type: "fileContains",
      path: "a",
      pattern: "b",
    });
    expect(contains).toMatchObject({ regex: false });
  });

  it("names the valid types when the type is unknown", () => {
    const result = CheckSpecSchema.safeParse({ ...base, type: "runJavaScript", code: "x" });
    expect(result.error?.issues[0]?.message).toContain("'fileExists'");
  });

  it("rejects a field that belongs to another check type", () => {
    const result = CheckSpecSchema.safeParse({
      ...base,
      type: "fileExists",
      path: "a",
      pattern: "b",
    });
    expect(result.success).toBe(false);
  });

  it("rejects a path that escapes the workspace", () => {
    const result = CheckSpecSchema.safeParse({ ...base, type: "fileExists", path: "../../.env" });
    expect(result.success).toBe(false);
  });

  it("narrows on `type`, so each check's fields are typed", () => {
    const check: CheckSpec = CheckSpecSchema.parse({
      ...base,
      type: "httpRequestMade",
      host: "a.b",
    });
    if (check.type === "httpRequestMade") {
      expect(check.host).toBe("a.b");
      expect(check.method).toBeUndefined();
    }
  });
});
