import { ReportBundleSchema } from "@shakedownhq/schemas";
import { describe, expect, it } from "vitest";
import { bundle, experiments, FINDING, FIX_ID, fixes, TASK_FINDING } from "../testing/fixtures.js";
import {
  experimentForFix,
  fence,
  fixCitation,
  fixForFinding,
  groupFindings,
  inlineCode,
  issueMarkdown,
  liftText,
  type ProposedFix,
  patchText,
  targetText,
} from "./findings.js";

const proposed = fixes().fixes[0] as ProposedFix;

describe("the fixtures with findings, fixes and experiments", () => {
  it("are what shakedown view serves", () => {
    expect(() => ReportBundleSchema.parse(bundle())).not.toThrow();
  });
});

describe("groupFindings", () => {
  it("groups by category in the ranking's order, with what isn't about the docs last", () => {
    const docsGap2 = { ...FINDING, id: "docs-gap-2" };
    const stale = { ...FINDING, id: "stale-1", category: "stale_example" as const };
    const groups = groupFindings([TASK_FINDING, FINDING, stale, docsGap2]);
    expect(groups.map((g) => [g.category, g.notTheDocs, g.findings.map((f) => f.id)])).toEqual([
      ["docs_gap", false, [FINDING.id, "docs-gap-2"]],
      ["stale_example", false, ["stale-1"]],
      ["task_defect", true, [TASK_FINDING.id]],
    ]);
  });
});

describe("joining findings, fixes and experiments", () => {
  it("finds a finding's fix and a fix's experiment, and whether the experiment is outdated", () => {
    expect(fixForFinding(bundle(), FINDING.id)?.status).toBe("proposed");
    expect(fixForFinding(bundle(), "nope")).toBeUndefined();
    expect(experimentForFix(bundle(), FIX_ID)?.outdated).toBe(false);
    expect(experimentForFix(bundle({ outdatedExperiments: [FIX_ID] }), FIX_ID)?.outdated).toBe(
      true,
    );
    expect(experimentForFix(bundle({ experiments: null }), FIX_ID)).toBeUndefined();
  });

  it("links a fixer citation to the step of the finding's run it names", () => {
    expect(fixCitation("R1.S5", FINDING)).toEqual({ runId: "run-6", step: 5 });
    expect(fixCitation("R2.S2", FINDING)).toEqual({ runId: "run-7", step: 2 });
    expect(fixCitation("R3.S1", FINDING)).toBeUndefined();
    expect(fixCitation("R0.S1", FINDING)).toBeUndefined();
    expect(fixCitation("P1", FINDING)).toBeUndefined();
    expect(fixCitation("REF", FINDING)).toBeUndefined();
    expect(fixCitation("R1.S5", undefined)).toBeUndefined();
  });
});

describe("text", () => {
  it("writes the lift in points with its interval", () => {
    const lift = experiments().experiments[0];
    if (lift?.status !== "measured" || lift.lift === null) throw new Error("fixture");
    expect(liftText(lift.lift)).toBe("+75 pts (95% interval +15 to +95)");
    expect(liftText({ ...lift.lift, lift: -0.2, low: -0.5, high: 0.004 })).toBe(
      "−20 pts (95% interval −50 to 0)",
    );
  });

  it("says where each kind of finding's fix goes", () => {
    expect(targetText(FINDING)).toBe("https://open-meteo.com/en/docs");
    expect(targetText(TASK_FINDING)).toBe("the task hourly-forecast");
    expect(targetText({ ...FINDING, target: { kind: "unlocated", taskId: "x" } })).toBe(
      "no docs page named",
    );
    expect(targetText({ ...FINDING, target: { kind: "setup", rule: "sandbox_error" } })).toBe(
      "Shakedown's setup (rule sandbox_error)",
    );
    // A rejected key is the project's, not Shakedown's (ADR 0083).
    expect(targetText({ ...FINDING, target: { kind: "setup", rule: "rejected_key" } })).toBe(
      "the project's key (rule rejected_key)",
    );
  });

  it("copies the patch as the diff, the file or the message", () => {
    expect(patchText(proposed)).toContain("+Air quality is served from");
    expect(
      patchText({
        ...proposed,
        change: { kind: "agents_file", path: "AGENTS.md", content: "# Hi" },
      }),
    ).toBe("# Hi");
    expect(
      patchText({
        ...proposed,
        change: { kind: "error_message", request: "GET /x", current: "404", proposed: "Use /y" },
      }),
    ).toBe("Use /y");
  });

  it("fences text with more backticks than it contains", () => {
    expect(fence("a\n")).toBe("```\na\n```");
    expect(fence("x ```js\ny\n```", "markdown")).toBe("````markdown\nx ```js\ny\n```\n````");
  });

  it("makes inline code that a backtick inside can't end", () => {
    expect(inlineCode("GET /x")).toBe("`GET /x`");
    expect(inlineCode("GET /x?q=`a`")).toBe("`` GET /x?q=`a` ``");
    expect(inlineCode("a ``b`` c")).toBe("``` a ``b`` c ```");
  });

  it("writes an issue: the change, why, and what was measured", () => {
    const issue = issueMarkdown(bundle(), proposed);
    expect(issue.split("\n")[0]).toBe("Say that air quality has its own host.");
    expect(issue).toContain("in a check of open-meteo.com/en/docs");
    expect(issue).toContain(
      "**Docs gap:** The docs don't say air quality is served from its own host.",
    );
    expect(issue).toContain("- `air-quality`: 2 of 4 runs");
    expect(issue).toContain("On https://open-meteo.com/en/docs:\n\n```diff\n--- a/docs.md");
    expect(issue).toContain("### Why\n\nBoth runs called the forecast host");
    expect(issue).toContain(
      "Agents passed 1 of 4 runs without the change and 4 of 4 with it: +75 pts (95% interval +15 to +95), improved.",
    );
  });

  it("doesn't claim a lift the fix as written never had", () => {
    expect(issueMarkdown(bundle({ outdatedExperiments: [FIX_ID] }), proposed)).toContain(
      "### Measured\n\nNot measured yet.",
    );
    expect(issueMarkdown(bundle({ experiments: null }), proposed)).toContain("Not measured yet.");
    expect(issueMarkdown(bundle(), { ...proposed, verifiable: false })).toContain(
      "Not measurable by re-running agents",
    );
  });
});
