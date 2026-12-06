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
const BUILT_TYPES = join(ROOT, "packages", "core", "dist", "index.d.ts");
const work = mkdtempSync(join(tmpdir(), "shakedown-api-docs-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

/** The first ```ts block in the page. */
function firstTsBlock(markdown: string): string | undefined {
  return /```ts\n([\s\S]*?)\n```/.exec(markdown)?.[1];
}

describe("docs/api.md", () => {
  it("has an example that compiles against the built package", () => {
    const example = firstTsBlock(readFileSync(join(ROOT, "docs", "api.md"), "utf8"));
    expect(example, "docs/api.md has no ```ts block").toBeDefined();
    expect(existsSync(BUILT_TYPES), "build first: pnpm build").toBe(true);

    writeFileSync(join(work, "example.mts"), `${example}\n`);
    writeFileSync(
      join(work, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          target: "ES2023",
          lib: ["ES2023"],
          module: "NodeNext",
          moduleResolution: "NodeNext",
          strict: true,
          noUncheckedIndexedAccess: true,
          noEmit: true,
          skipLibCheck: true,
          types: ["node"],
          typeRoots: [join(ROOT, "node_modules", "@types")],
          paths: { "@shakedownhq/core": [BUILT_TYPES] },
        },
        files: ["example.mts"],
      }),
    );
    const tsc = join(ROOT, "node_modules", ".bin", "tsc");
    let output = "";
    try {
      execFileSync(tsc, ["-p", work], { encoding: "utf8", stdio: "pipe" });
    } catch (error) {
      const failed = error as { stdout?: string; stderr?: string };
      output = `${failed.stdout ?? ""}${failed.stderr ?? ""}`;
    }
    expect(output).toBe("");
  });
});
