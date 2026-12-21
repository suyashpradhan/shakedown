// biome-ignore-all lint/suspicious/noTemplateCurlyInString: these strings are GitHub Actions and shell expressions, not templates.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

// examples/github-actions/shakedown.yml is copied into other people's
// repositories, where it holds their OpenRouter key (ADR 0066). It can't run
// here, so its safety rules are checked instead.

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");

interface Step {
  uses?: string;
  run?: string;
  env?: Record<string, string>;
  with?: Record<string, unknown>;
}
interface Workflow {
  on: Record<string, unknown>;
  permissions: Record<string, string>;
  env: Record<string, string>;
  jobs: Record<string, { permissions?: unknown; "timeout-minutes"?: number; steps: Step[] }>;
}

const example = parse(read("examples/github-actions/shakedown.yml")) as Workflow;
const steps = Object.values(example.jobs).flatMap((job) => job.steps);

/** action name → SHA, from this repository's own workflows. */
function pinsIn(...files: string[]): Map<string, string> {
  const pins = new Map<string, string>();
  for (const file of files) {
    for (const match of read(file).matchAll(/uses: ([\w.-]+\/[\w.-]+)@([0-9a-f]{40})/g)) {
      pins.set(match[1] ?? "", match[2] ?? "");
    }
  }
  return pins;
}

describe("examples/github-actions/shakedown.yml", () => {
  it("only reads the repository, in every job", () => {
    expect(example.permissions).toEqual({ contents: "read" });
    for (const job of Object.values(example.jobs)) expect(job.permissions).toBeUndefined();
  });

  it("runs on a schedule or by hand, never on pull requests from others", () => {
    expect(Object.keys(example.on).sort()).toEqual(["schedule", "workflow_dispatch"]);
  });

  it("pins each action to the same SHA this repository's workflows use", () => {
    const ours = pinsIn(".github/workflows/ci.yml", ".github/workflows/release.yml");
    const uses = steps.flatMap((step) => (step.uses ? [step.uses] : []));
    expect(uses.length).toBeGreaterThan(0);
    for (const use of uses) {
      const [name = "", sha = ""] = use.split("@");
      expect(sha, use).toMatch(/^[0-9a-f]{40}$/);
      expect(sha, `${name} differs from ci.yml/release.yml`).toBe(ours.get(name));
    }
  });

  it("pins Shakedown to an exact version", () => {
    expect(example.env.SHAKEDOWN_VERSION).toMatch(/^\d+\.\d+\.\d+(-rc\.\d+)?$/);
    const run = steps.find((step) => step.run?.includes("@shakedownhq/shakedown"))?.run;
    expect(run).toContain('"@shakedownhq/shakedown@${SHAKEDOWN_VERSION}" check');
  });

  it("passes the key and inputs through env, never written into a script", () => {
    for (const step of steps) expect(step.run ?? "").not.toContain("${{");
    const check = steps.find((step) => step.run?.includes(" check "));
    expect(check?.env?.OPENROUTER_API_KEY).toBe("${{ secrets.OPENROUTER_API_KEY }}");
  });

  it("keeps the report, hidden folder included, even when the check fails", () => {
    const keep = steps.find((step) => step.uses?.startsWith("actions/upload-artifact@"));
    expect(keep?.with).toMatchObject({ path: ".shakedown/", "include-hidden-files": true });
    expect((keep as { if?: string } | undefined)?.if).toBe("always()");
  });

  it("has a time limit", () => {
    for (const job of Object.values(example.jobs)) {
      expect(job["timeout-minutes"]).toBeGreaterThan(0);
    }
  });
});
