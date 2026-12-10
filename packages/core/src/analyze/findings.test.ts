import { FindingSchema, type RunClassification } from "@shakedownhq/schemas";
import { describe, expect, it } from "vitest";
import { clusterFindings } from "./findings.js";

type Classified = Extract<RunClassification, { status: "classified" }>;

let next = 0;
function classified(overrides: Partial<Classified> = {}): Classified {
  next += 1;
  return {
    status: "classified",
    runId: `run-${String(next).padStart(3, "0")}`,
    taskId: "price-index",
    category: "docs_gap",
    confidence: "high",
    source: "model",
    model: "test/classifier",
    rootCause: "The docs never give the price index URL.",
    explanation: "…",
    evidence: ["S9", "P1"],
    docsPage: "https://esim.test/developers",
    failureStep: 9,
    unknownCitations: [],
    costUsd: 0.01,
    cached: false,
    ...overrides,
  };
}

const skipped = (runId: string): RunClassification => ({
  status: "skipped",
  runId,
  taskId: "price-index",
  model: "test/classifier",
  reason: "the spend limit was reached",
});

describe("clusterFindings", () => {
  it("groups runs by category and docs page, matching a page however it was written", () => {
    const { findings } = clusterFindings([
      classified({ docsPage: "https://esim.test/developers" }),
      classified({ docsPage: "https://esim.test/developers/", taskId: "plans" }),
      classified({ docsPage: "https://esim.test/developers.md" }),
      classified({ docsPage: "https://esim.test/developers.md" }),
    ]);
    expect(findings).toHaveLength(1);
    expect(findings[0]?.target).toEqual({
      kind: "docs_page",
      url: "https://esim.test/developers.md", // named most often
    });
    expect(findings[0]?.tasks.map((t) => t.taskId)).toEqual(["price-index", "plans"]);
  });

  it("keeps different categories on one page apart: they need different fixes", () => {
    const { findings } = clusterFindings([
      classified({ category: "docs_gap" }),
      classified({ category: "stale_example" }),
      classified({ category: "agent_limitation" }),
    ]);
    expect(findings.map((f) => f.category).sort()).toEqual([
      "agent_limitation",
      "docs_gap",
      "stale_example",
    ]);
  });

  it("keeps a cause with no docs page to its task, marked unlocated", () => {
    const { docsPage: _, ...noPage } = classified();
    const { findings } = clusterFindings([
      { ...noPage, runId: "a1" },
      { ...noPage, runId: "a2" },
      { ...noPage, runId: "b1", taskId: "plans" },
    ]);
    expect(findings.map((f) => [f.target, f.runs.length])).toEqual([
      [{ kind: "unlocated", taskId: "price-index" }, 2],
      [{ kind: "unlocated", taskId: "plans" }, 1],
    ]);
  });

  it("groups task defects by task, whatever page they mention, and environment by rule", () => {
    const { findings } = clusterFindings([
      classified({ category: "task_defect", source: "rule", rule: "strict_process_check" }),
      classified({ category: "task_defect", docsPage: "https://esim.test/other" }),
      classified({ category: "task_defect", taskId: "plans" }),
      classified({ category: "environment", source: "rule", rule: "host_unreachable" }),
      classified({
        category: "environment",
        source: "rule",
        rule: "host_unreachable",
        taskId: "plans",
      }),
      classified({ category: "environment", source: "rule", rule: "sandbox_error" }),
      classified({ category: "environment", source: "model" }),
    ]);
    const shown = findings.map((f) => [f.category, f.target, f.runs.length]);
    expect(shown).toHaveLength(5);
    expect(shown).toEqual(
      expect.arrayContaining([
        ["environment", { kind: "setup", rule: "host_unreachable" }, 2],
        ["task_defect", { kind: "task", taskId: "price-index" }, 2],
        ["environment", { kind: "setup", rule: "model" }, 1],
        ["environment", { kind: "setup", rule: "sandbox_error" }, 1],
        ["task_defect", { kind: "task", taskId: "plans" }, 1],
      ]),
    );
  });

  it("lists runs it couldn't classify apart, never as a finding", () => {
    const { findings, unclassified } = clusterFindings([classified(), skipped("run-x")]);
    expect(findings).toHaveLength(1);
    expect(unclassified.map((u) => u.runId)).toEqual(["run-x"]);
  });

  it("titles a finding with its most common root cause, and keeps every cause with its runs", () => {
    const { findings } = clusterFindings([
      classified({ runId: "r1", rootCause: "No response schema." }),
      classified({ runId: "r2", rootCause: "No URL for the index." }),
      classified({ runId: "r3", rootCause: "No URL for the index." }),
      classified({ runId: "r4", rootCause: "An auth step is missing." }),
    ]);
    const [f] = findings;
    expect(f?.title).toBe("No URL for the index.");
    expect(f?.rootCauses).toEqual([
      { text: "No URL for the index.", runIds: ["r2", "r3"] },
      // A tie is broken alphabetically, so the order never depends on input order.
      { text: "An auth step is missing.", runIds: ["r4"] },
      { text: "No response schema.", runIds: ["r1"] },
    ]);
  });

  it("titles docs that contradict the code with the agent quote naming the most code (ADR 0078)", () => {
    const quote = (runId: string, rootCause: string) =>
      classified({ runId, category: "docs_contradict_code", source: "rule", rootCause });
    const { findings } = clusterFindings([
      quote("r1", "I found two things in the source that differ from the docs."),
      quote("r2", "I found two things in the source that differ from the docs."),
      quote(
        "r3",
        "The docs say `variant` and `data-variant`, but the code uses `tone` and `data-tone`.",
      ),
      quote("r4", "The docs say `variant`, but the code reads `tone`."),
    ]);
    expect(findings[0]?.title).toBe(
      "The docs say `variant` and `data-variant`, but the code uses `tone` and `data-tone`.",
    );
    // Other categories keep the most common cause, whatever it names.
    const gap = clusterFindings([
      classified({ runId: "r5", rootCause: "No `priceIndex` or `prices` URL." }),
      classified({ runId: "r6", rootCause: "No URL for the index." }),
      classified({ runId: "r7", rootCause: "No URL for the index." }),
    ]);
    expect(gap.findings[0]?.title).toBe("No URL for the index.");
  });

  it("counts failed runs per task, out of all its runs when known, with confidence and cost", () => {
    const runs = [
      classified({ confidence: "high", costUsd: 0.01 }),
      classified({ confidence: "low", costUsd: 0.02 }),
      classified({ taskId: "plans", confidence: "medium", costUsd: 0 }),
    ];
    const [known] = clusterFindings(runs, { runsPerTask: { "price-index": 3 } }).findings;
    expect(known?.tasks).toEqual([
      { taskId: "price-index", failedRuns: 2, totalRuns: 3 },
      { taskId: "plans", failedRuns: 1 },
    ]);
    expect(known?.confidence).toEqual({ high: 1, medium: 1, low: 1 });
    expect(known?.costUsd).toBeCloseTo(0.03);
  });

  it("counts a run once when it hit two errors fixed on the same page (ADR 0080)", () => {
    const recovered = (rootCause: string, failureStep: number, evidence: string[]) =>
      classified({
        runId: "r1",
        taskId: "cancel-order",
        source: "rule",
        rule: "recovered_error",
        confidence: "medium",
        costUsd: 0,
        rootCause,
        failureStep,
        evidence,
        docsPage: "https://acme.test/docs/orders",
      });
    const [f] = clusterFindings(
      [
        recovered("PUT /orders/{id} answered 428 precondition_required", 39, ["S39"]),
        recovered("POST /orders answered 422 validation_failed", 12, ["S12"]),
        classified({
          runId: "r2",
          taskId: "cancel-order",
          docsPage: "https://acme.test/docs/orders",
        }),
      ],
      { runsPerTask: { "cancel-order": 2 } },
    ).findings;
    expect(f?.tasks).toEqual([{ taskId: "cancel-order", failedRuns: 2, totalRuns: 2 }]);
    expect(f?.runs.map((r) => r.runId)).toEqual(["r1", "r2"]);
    // The run's first error leads; the later one's evidence stays with it.
    expect(f?.runs[0]).toMatchObject({
      rootCause: "POST /orders answered 422 validation_failed",
      failureStep: 12,
      evidence: ["S12", "S39"],
    });
    expect(f?.confidence).toEqual({ high: 1, medium: 1, low: 0 });
    // Every cause is still listed, each with the run that hit it.
    expect(f?.rootCauses.map((c) => [c.text, c.runIds])).toEqual(
      expect.arrayContaining([
        ["PUT /orders/{id} answered 428 precondition_required", ["r1"]],
        ["POST /orders answered 422 validation_failed", ["r1"]],
      ]),
    );
    expect(FindingSchema.safeParse(f).success).toBe(true);
  });

  it("keeps each run's link into the run: its failure step, evidence and who decided", () => {
    const [f] = clusterFindings([
      classified({
        runId: "r1",
        source: "rule",
        rule: "strict_process_check",
        category: "task_defect",
      }),
    ]).findings;
    expect(f?.runs).toEqual([
      {
        runId: "r1",
        taskId: "price-index",
        confidence: "high",
        source: "rule",
        rule: "strict_process_check",
        rootCause: "The docs never give the price index URL.",
        failureStep: 9,
        evidence: ["S9", "P1"],
      },
    ]);
  });

  it("ranks by runs, then tasks, then category", () => {
    const { findings } = clusterFindings([
      classified({ category: "docs_gap", docsPage: "https://esim.test/a" }),
      classified({ category: "docs_gap", docsPage: "https://esim.test/a" }),
      classified({ category: "agent_limitation", docsPage: "https://esim.test/b" }),
      classified({
        category: "agent_limitation",
        docsPage: "https://esim.test/b",
        taskId: "plans",
      }),
      classified({ category: "stale_example", docsPage: "https://esim.test/c" }),
      classified({ category: "docs_gap", docsPage: "https://esim.test/d" }),
      classified({ category: "docs_gap", docsPage: "https://esim.test/d" }),
      classified({ category: "docs_gap", docsPage: "https://esim.test/d" }),
      classified({ category: "docs_gap", docsPage: "https://esim.test/e" }),
    ]);
    expect(
      findings.map((f) => `${f.category} ${f.target.kind === "docs_page" ? f.target.url : ""}`),
    ).toEqual([
      "docs_gap https://esim.test/d", // 3 runs: more runs beats everything
      "agent_limitation https://esim.test/b", // 2 runs in 2 tasks, ahead of an earlier category
      "docs_gap https://esim.test/a", // 2 runs, 1 task
      "docs_gap https://esim.test/e", // 1 run: docs_gap comes before stale_example
      "stale_example https://esim.test/c",
    ]);
  });

  it("gives the same findings and ids whatever order the runs come in", () => {
    const runs = [
      classified({ docsPage: "https://esim.test/a" }),
      classified({ docsPage: "https://esim.test/a", rootCause: "Other." }),
      classified({ category: "task_defect", taskId: "plans" }),
      classified({ category: "environment", source: "rule", rule: "sandbox_error" }),
    ];
    const forward = clusterFindings(runs);
    const backward = clusterFindings([...runs].reverse());
    expect(backward).toEqual(forward);
    for (const f of forward.findings) expect(() => FindingSchema.parse(f)).not.toThrow();
    expect(forward.findings.map((f) => f.id)).toEqual([
      expect.stringMatching(/^docs-gap-[0-9a-f]{8}$/),
      expect.stringMatching(/^environment-[0-9a-f]{8}$/),
      expect.stringMatching(/^task-defect-[0-9a-f]{8}$/),
    ]);
  });

  it("gives a finding the same id in another check, so it can be followed over time", () => {
    const a = clusterFindings([classified({ runId: "x1" })]).findings[0]?.id;
    const b = clusterFindings([classified({ runId: "y1", taskId: "plans" })]).findings[0]?.id;
    expect(a).toBe(b);
  });

  it("returns nothing for nothing", () => {
    expect(clusterFindings([])).toEqual({ findings: [], unclassified: [] });
  });
});
