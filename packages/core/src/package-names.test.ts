import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// The packages are published under @shakedownhq (ADR 0062). The scope first
// chosen belongs to another npm account, so a leftover use of it would
// install someone else's code. Built from parts so this file doesn't match itself.
const OLD_SCOPE = ["@shakedown", "-dev/"].join("");
const SCOPE = "@shakedownhq/";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const PACKAGES = join(ROOT, "packages");

/** The ADR that records the rename names the old scope on purpose. */
const MAY_NAME_OLD_SCOPE = ["docs/decisions/0062-npm-scope.md"];

interface PackageJson {
  name: string;
  private?: boolean;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
}

const packages = readdirSync(PACKAGES)
  .filter((name) => statSync(join(PACKAGES, name)).isDirectory())
  .map((folder) => ({
    folder,
    json: JSON.parse(readFileSync(join(PACKAGES, folder, "package.json"), "utf8")) as PackageJson,
  }));

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    if (e.isDirectory()) {
      return ["node_modules", "dist", ".git", ".shakedown", "test-results"].includes(e.name)
        ? []
        : files(path);
    }
    return /\.(ts|tsx|js|mjs|cjs|json|md|ya?ml|html)$/.test(e.name) ? [path] : [];
  });
}

describe("package names", () => {
  it("names each package @shakedownhq/<its folder>", () => {
    for (const { folder, json } of packages) {
      expect(json.name, `packages/${folder}`).toBe(`${SCOPE}${folder}`);
    }
  });

  it("versions every published package together, and nothing else", () => {
    const changesets = JSON.parse(
      readFileSync(join(ROOT, ".changeset", "config.json"), "utf8"),
    ) as {
      fixed: string[][];
    };
    const published = packages
      .filter(({ json }) => json.private !== true)
      .map(({ json }) => json.name);
    expect([...(changesets.fixed[0] ?? [])].sort()).toEqual(published.sort());
  });

  it("depends on its own packages only under @shakedownhq", () => {
    for (const { folder, json } of packages) {
      const names = Object.keys({
        ...json.dependencies,
        ...json.devDependencies,
        ...json.peerDependencies,
      });
      const ours = names.filter((n) => n.startsWith("@shakedown"));
      expect(
        ours.filter((n) => !n.startsWith(SCOPE)),
        `packages/${folder}`,
      ).toEqual([]);
    }
  });

  it("never names the old scope in code, docs, examples or settings", () => {
    const offenders = [
      join(ROOT, "README.md"),
      join(ROOT, "package.json"),
      ...files(join(ROOT, "docs")),
      ...files(join(ROOT, "examples")),
      ...files(join(ROOT, ".changeset")),
      ...files(join(ROOT, ".github")),
      ...files(PACKAGES),
    ]
      .map((path) => relative(ROOT, path))
      .filter((path) => !MAY_NAME_OLD_SCOPE.includes(path))
      .filter((path) => readFileSync(join(ROOT, path), "utf8").includes(OLD_SCOPE));
    expect(offenders).toEqual([]);
  });
});
