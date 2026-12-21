import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// The README is the first page most people read (ADR 0067). Its commands get
// copied as they are, and its GIF loads on every visit.

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");

/** The pages people copy commands from as npm users. */
const NPM_PAGES = ["README.md", "docs/getting-started.md", "examples/README.md"];

function shellBlocks(markdown: string): string[] {
  return [...markdown.matchAll(/```(?:bash|sh|shell)\n([\s\S]*?)```/g)].map((m) => m[1] ?? "");
}

describe("README", () => {
  it("shows the demo GIF, kept small enough to load quickly", () => {
    expect(read("README.md")).toContain("](docs/assets/demo.gif)");
    const gif = join(ROOT, "docs", "assets", "demo.gif");
    expect(existsSync(gif)).toBe(true);
    expect(readFileSync(gif).subarray(0, 6).toString("latin1")).toBe("GIF89a");
    expect(statSync(gif).size).toBeLessThan(5 * 1024 * 1024);
  });

  it("offers the demo and free plan before the first paid smoke check", () => {
    const commands = shellBlocks(read("README.md")).join("\n");
    expect(commands).toMatch(
      /npx @shakedownhq\/shakedown@\S+ demo[\s\S]*check .* --dry-run[\s\S]*check .* --smoke/,
    );
  });

  it("uses the same published version in the npm guide and in CI", () => {
    const version = JSON.parse(read("examples/library/package.json")).dependencies[
      "@shakedownhq/shakedown"
    ];
    const cli = `npx @shakedownhq/shakedown@${version}`;
    expect(read("examples/github-actions/shakedown.yml")).toContain(
      `SHAKEDOWN_VERSION: ${version}\n`,
    );
    const action = read("docs/github-action.md");
    expect(action).toMatch(/uses: suyashpradhan\/shakedown\/action@[0-9a-f]{40}\n/);
    expect(action).toContain(`version: "${version}"`);
    for (const page of [
      ...NPM_PAGES,
      "docs/github-action.md",
      "examples/github-actions/README.md",
    ]) {
      for (const block of shellBlocks(read(page))) {
        for (const invocation of block.matchAll(/npx @shakedownhq\/shakedown\S*/g)) {
          expect(invocation[0], page).toBe(cli);
        }
      }
    }
    const commands = shellBlocks(read("README.md")).join("\n");
    const order = ["init", "doctor", "check", "view"].map((command) =>
      commands.indexOf(`${cli} ${command}`, commands.indexOf(`${cli} init`)),
    );
    expect(order.every((index) => index >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it("never tells npm users to run `npx shakedown`, which fetches a different package", () => {
    for (const page of NPM_PAGES) {
      for (const block of shellBlocks(read(page))) {
        expect(block, page).not.toMatch(/npx (--yes )?shakedown\b/);
      }
    }
  });
});

describe("the pages npm users read", () => {
  // One package to install and import from (ADR 0073). The internal ones stay
  // out of what users copy, so nobody has to choose between them.
  const PAGES = [
    ...NPM_PAGES,
    "docs/cli.md",
    "docs/api.md",
    "docs/configuration.md",
    "examples/library/README.md",
    "examples/library/check-docs.ts",
    "examples/library/package.json",
    "examples/github-actions/README.md",
    "examples/github-actions/shakedown.yml",
    "packages/shakedown/README.md",
  ];

  it("name only @shakedownhq/shakedown, never the internal packages", () => {
    for (const page of PAGES) {
      expect(read(page), page).not.toMatch(/@shakedownhq\/(schemas|runner|core|cli)\b/);
    }
  });
});

describe("scripts/record-demo.mjs", () => {
  const record = (...args: string[]) =>
    spawnSync(process.execPath, [join(ROOT, "scripts", "record-demo.mjs"), ...args], {
      encoding: "utf8",
    });

  it("takes the bundle as its first argument, with or without --out", () => {
    for (const args of [
      ["missing.json"],
      ["missing.json", "--out", "x.gif"],
      ["--out", "x.gif", "missing.json"],
    ]) {
      const result = record(...args);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("no such file: missing.json");
    }
  });

  it("asks for a bundle when given none", () => {
    expect(record("--out", "x.gif").stderr).toContain("give the share bundle");
  });
});
