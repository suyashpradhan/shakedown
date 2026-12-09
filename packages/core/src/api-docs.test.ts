import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

// docs/api.md's example is what users copy first. This type-checks it against
// the built package, as a user's project would see it: if the API changes and
// the docs don't, this fails. (ADR 0063)

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
// The package users import from (ADR 0073). Its types re-export core's, which
// resolve from there as they would after an install.
const BUILT_TYPES = join(ROOT, "packages", "shakedown", "dist", "index.d.ts");
const work = mkdtempSync(join(tmpdir(), "shakedown-api-docs-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

/** The first ```ts block in the page. */
function firstTsBlock(markdown: string): string | undefined {
  return /```ts\n([\s\S]*?)\n```/.exec(markdown)?.[1];
}

/**
 * Type-checks `code` as a user's ES module that imports @shakedownhq/shakedown,
 * with the settings Node's type stripping needs. Returns tsc's complaints.
 */
function typeCheck(name: string, code: string): string {
  expect(existsSync(BUILT_TYPES), "build first: pnpm build").toBe(true);
  const dir = mkdtempSync(join(work, `${name}-`));
  writeFileSync(join(dir, `${name}.mts`), `${code}\n`);
  writeFileSync(
    join(dir, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        target: "ES2023",
        lib: ["ES2023"],
        module: "NodeNext",
        moduleResolution: "NodeNext",
        strict: true,
        noUncheckedIndexedAccess: true,
        // What Node can run without compiling: type-only imports marked, no enums.
        verbatimModuleSyntax: true,
        erasableSyntaxOnly: true,
        noEmit: true,
        skipLibCheck: true,
        types: ["node"],
        typeRoots: [join(ROOT, "node_modules", "@types")],
        paths: { "@shakedownhq/shakedown": [BUILT_TYPES] },
      },
      files: [`${name}.mts`],
    }),
  );
  const tsc = join(ROOT, "node_modules", ".bin", "tsc");
  try {
    execFileSync(tsc, ["-p", dir], { encoding: "utf8", stdio: "pipe" });
    return "";
  } catch (error) {
    const failed = error as { stdout?: string; stderr?: string };
    return `${failed.stdout ?? ""}${failed.stderr ?? ""}`;
  }
}

describe("docs/api.md", () => {
  it("has an example that compiles against the built package", () => {
    const example = firstTsBlock(readFileSync(join(ROOT, "docs", "api.md"), "utf8"));
    expect(example, "docs/api.md has no ```ts block").toBeDefined();
    expect(typeCheck("example", example ?? "")).toBe("");
  });
});

// The library example (ADR 0066) is a whole program users run as it is.
describe("examples/library", () => {
  it("compiles against the built package, as Node will run it", () => {
    const code = readFileSync(join(ROOT, "examples", "library", "check-docs.ts"), "utf8");
    expect(typeCheck("check-docs", code)).toBe("");
  });
});
