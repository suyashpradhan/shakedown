import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ShakedownError } from "@shakedown-dev/schemas";
import { afterEach, describe, expect, it } from "vitest";
import { workspaceEntries } from "./run-environment.js";

const owner = { uid: 1000, gid: 1000 };
let dir: string;
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function fixtures(): string {
  dir = mkdtempSync(join(tmpdir(), "shakedown-workspace-"));
  writeFileSync(join(dir, "AGENTS.md"), "# The task's own notes\n");
  mkdirSync(join(dir, "data"));
  writeFileSync(join(dir, "data", "plans.csv"), "id\n1\n");
  return dir;
}

describe("workspaceEntries", () => {
  it("adds a file at the top of the workspace, replacing one of the same name", () => {
    const entries = workspaceEntries(
      fixtures(),
      [{ name: "AGENTS.md", content: "# From the fix\n" }],
      owner,
    );
    expect(entries.map((e) => e.path)).toEqual(["data", "data/plans.csv", "AGENTS.md"]);
    expect(entries.at(-1)).toMatchObject({
      type: "file",
      mode: 0o644,
      content: "# From the fix\n",
      ...owner,
    });
  });

  it("works with no folder at all", () => {
    dir = mkdtempSync(join(tmpdir(), "shakedown-workspace-"));
    expect(workspaceEntries(undefined, [], owner)).toEqual([]);
    expect(workspaceEntries(undefined, [{ name: "AGENTS.md", content: "x" }], owner)).toHaveLength(
      1,
    );
  });

  it.each(["../AGENTS.md", "docs/AGENTS.md", "/etc/passwd", "..", ".hidden", ""])(
    "refuses %j: only plain names at the top",
    (name) => {
      dir = mkdtempSync(join(tmpdir(), "shakedown-workspace-"));
      expect(() => workspaceEntries(undefined, [{ name, content: "x" }], owner)).toThrow(
        ShakedownError,
      );
    },
  );
});
