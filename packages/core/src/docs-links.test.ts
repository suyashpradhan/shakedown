import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Every relative link in the repository's markdown must lead to a file that
// exists, and a link with #anchor to a heading in it. The docs index, the
// getting-started page and the issue forms send people to these pages (ADR 0066).

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const SKIP = new Set(["node_modules", ".git", "dist", ".shakedown", ".turbo"]);

function markdownFiles(dir: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(entry.name)) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...markdownFiles(path));
    else if (entry.name.endsWith(".md")) found.push(path);
  }
  return found;
}

const withoutCode = (text: string) => text.replace(/```[\s\S]*?```/g, "");

// GitHub's heading ids: lower case, punctuation dropped, spaces to hyphens.
function headingIds(path: string): Set<string> {
  const headings = withoutCode(readFileSync(path, "utf8")).matchAll(/^#{1,6}\s+(.*)$/gm);
  return new Set(
    [...headings].map((m) =>
      (m[1] ?? "")
        .trim()
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s_-]/gu, "")
        .replace(/\s/g, "-"),
    ),
  );
}

function brokenLinks(root: string): string[] {
  const broken: string[] = [];
  for (const file of markdownFiles(root)) {
    const text = withoutCode(readFileSync(file, "utf8")).replace(/`[^`\n]*`/g, "");
    for (const match of text.matchAll(/\]\(([^)\s]+)\)/g)) {
      const link = match[1] ?? "";
      if (/^(https?:|mailto:)/.test(link)) continue;
      const [path = "", anchor] = link.split("#");
      const target = path ? resolve(dirname(file), path) : file;
      const where = `${relative(root, file)}: ${link}`;
      if (!existsSync(target)) broken.push(`${where} (no such file)`);
      else if (
        anchor &&
        statSync(target).isFile() &&
        target.endsWith(".md") &&
        !headingIds(target).has(anchor)
      ) {
        broken.push(`${where} (no such heading)`);
      }
    }
  }
  return broken;
}

describe("markdown links", () => {
  it("every relative link and anchor resolves", () => {
    expect(brokenLinks(ROOT)).toEqual([]);
  });

  it("the docs index links every page in docs/", () => {
    const index = readFileSync(join(ROOT, "docs", "README.md"), "utf8");
    const pages = readdirSync(join(ROOT, "docs")).filter(
      (name) => name.endsWith(".md") && name !== "README.md",
    );
    expect(pages.filter((page) => !index.includes(`](${page})`))).toEqual([]);
  });
});
