import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { ERROR_CODES } from "@shakedown-dev/schemas";
import { describe, expect, it } from "vitest";

// Every error a user can meet says what happened, why, and what to do next
// (ADR 0048). The message says what and why; the hint says what to do. This
// reads the source of every package and lists each user-facing error that has
// neither a hint nor a message that already says what's allowed ("must be …").

const PACKAGES = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** Errors that legitimately have no hint, by file and the start of their message. */
const NO_HINT_NEEDED = [
  // A caller of the library broke the API's contract; the message says how.
  ["core/src/analyze/classifier.ts", "`only failed runs are classified"],
  // Passes its caller's hint through.
  // (its message is `<path>: <why>`)
  ["core/src/run-store.ts", "why}`, options"],
];

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return e.name === "node_modules" || e.name === "dist" ? [] : sources(path);
    return /\.ts$/.test(e.name) && !/\.test(-helpers)?\.ts$|test-helpers/.test(e.name)
      ? [path]
      : [];
  });
}

/** Each `new ShakedownError(...)` call's code and full argument text. */
function errorCalls(text: string): Array<{ code: string; args: string }> {
  const calls: Array<{ code: string; args: string }> = [];
  for (const m of text.matchAll(/new ShakedownError\(\s*"([A-Z_]+)",/g)) {
    let depth = 0;
    let end = m.index;
    for (let i = m.index; i < text.length; i++) {
      if (text[i] === "(") depth += 1;
      if (text[i] === ")" && --depth === 0) {
        end = i;
        break;
      }
    }
    calls.push({ code: m[1] as string, args: text.slice(m.index, end) });
  }
  return calls;
}

describe("user-facing errors", () => {
  it("each say what to do next: a hint, or a message that says what's allowed", () => {
    const missing: string[] = [];
    for (const pkg of ["cli", "core", "runner", "schemas"]) {
      for (const file of sources(join(PACKAGES, pkg, "src"))) {
        const rel = relative(PACKAGES, file);
        for (const { code, args } of errorCalls(readFileSync(file, "utf8"))) {
          const category = ERROR_CODES[code as keyof typeof ERROR_CODES];
          if (category === "internal") continue;
          if (/\bhint\b/.test(args) || /\bmust\b/.test(args)) continue;
          if (NO_HINT_NEEDED.some(([f, start]) => rel === f && args.includes(start as string))) {
            continue;
          }
          missing.push(`${rel}: ${args.replace(/\s+/g, " ").slice(0, 100)}`);
        }
      }
    }
    expect(missing).toEqual([]);
  });

  it("finds the errors it checks (the scan isn't vacuous)", () => {
    const all = ["cli", "core", "runner"].flatMap((pkg) =>
      sources(join(PACKAGES, pkg, "src")).flatMap((f) => errorCalls(readFileSync(f, "utf8"))),
    );
    expect(all.length).toBeGreaterThan(50);
  });
});
