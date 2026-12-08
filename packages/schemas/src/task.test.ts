import { describe, expect, expectTypeOf, it } from "vitest";
import { type TaskManifest, TaskManifestSchema } from "./index.js";

const valid = {
  id: "current-temperature",
  title: "Print the current temperature in Berlin",
  version: 1,
  target: { docsUrl: "https://open-meteo.com/en/docs" },
  difficulty: "easy",
  timeoutSec: 300,
  maxSteps: 50,
  checks: [
    {
      id: "printed",
      description: "It prints a temperature.",
      type: "commandSucceeds",
      command: "node index.js",
    },
  ],
};

describe("TaskManifestSchema", () => {
  it("parses a minimal task and fills in defaults", () => {
    const task = TaskManifestSchema.parse(valid);
    expect(task.tags).toEqual([]);
    expect(task.hosts).toEqual([]);
    expect(task.checks[0]).toMatchObject({ type: "commandSucceeds", timeoutSec: 60 });
    expect(task.rubric).toEqual([]);
    expectTypeOf(task).toEqualTypeOf<TaskManifest>();
  });

  it("requires at least one check, each with its own id", () => {
    expect(TaskManifestSchema.safeParse({ ...valid, checks: [] }).success).toBe(false);
    const twice = [valid.checks[0], valid.checks[0]];
    expect(
      TaskManifestSchema.safeParse({ ...valid, checks: twice }).error?.issues[0]?.message,
    ).toBe("each check id may appear only once");
  });

  it("accepts API hosts, but only bare hostnames", () => {
    expect(TaskManifestSchema.parse({ ...valid, hosts: ["api.open-meteo.com"] }).hosts).toEqual([
      "api.open-meteo.com",
    ]);
    expect(
      TaskManifestSchema.safeParse({ ...valid, hosts: ["https://api.open-meteo.com"] }).success,
    ).toBe(false);
  });

  it("rejects a misspelled key instead of silently ignoring it", () => {
    const result = TaskManifestSchema.safeParse({ ...valid, timeout: 300 });
    expect(result.error?.issues[0]?.message).toBe('Unrecognized key: "timeout"');
  });

  it("rejects a typo inside the nested target too", () => {
    const target = { docsUrl: "https://open-meteo.com/en/docs", docsURL: "x" };
    expect(TaskManifestSchema.safeParse({ ...valid, target }).success).toBe(false);
  });

  // z.url() would accept these; the docs URL is fetched, so only http(s) is allowed.
  it.each(["file:///etc/passwd", "javascript:alert(1)", "ftp://example.com/docs"])(
    "rejects the non-web docs URL %s",
    (docsUrl) => {
      expect(TaskManifestSchema.safeParse({ ...valid, target: { docsUrl } }).success).toBe(false);
    },
  );

  // An in-house API's docs are often served on the developer's machine (ADR 0071).
  it.each(["http://localhost:4010/docs", "http://127.0.0.1:8080/", "https://docs.internal/api"])(
    "accepts the docs URL %s",
    (docsUrl) => {
      const target = { docsUrl, llmsTxtUrl: docsUrl, openApiUrl: docsUrl };
      expect(TaskManifestSchema.safeParse({ ...valid, target }).success).toBe(true);
    },
  );

  it.each([
    ["timeoutSec", 0],
    ["timeoutSec", 3601],
    ["timeoutSec", 1.5],
    ["maxSteps", 0],
    ["version", 0],
  ])("rejects %s = %s", (key, value) => {
    expect(TaskManifestSchema.safeParse({ ...valid, [key]: value }).success).toBe(false);
  });
});

describe("rubric", () => {
  const rubric = (items: unknown[]) => TaskManifestSchema.safeParse({ ...valid, rubric: items });

  it("accepts criteria the judge reads", () => {
    const parsed = rubric([{ id: "uses-sdk", criterion: "Uses the official Node SDK." }]);
    expect(parsed.success && parsed.data.rubric).toEqual([
      { id: "uses-sdk", criterion: "Uses the official Node SDK." },
    ]);
  });

  it.each([
    [
      "a repeated id",
      [
        { id: "a", criterion: "A." },
        { id: "a", criterion: "B." },
      ],
    ],
    ["the built-in id", [{ id: "honest-work", criterion: "A." }]],
    ["an empty criterion", [{ id: "a", criterion: "" }]],
    ["an unknown key", [{ id: "a", criterion: "A.", weight: 2 }]],
    ["more than ten", Array.from({ length: 11 }, (_, i) => ({ id: `c${i}`, criterion: "A." }))],
  ])("rejects %s", (_label, items) => {
    expect(rubric(items).success).toBe(false);
  });
});
