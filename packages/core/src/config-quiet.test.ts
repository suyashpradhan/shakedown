import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { importQuietly } from "./config.js";

// config.test.ts checks the warning itself in a real node process. This one
// checks that process.emitWarning is always given back, even when two configs
// load at once (two createShakedown().check() calls in one program).

const dir = mkdtempSync(join(tmpdir(), "shakedown-quiet-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function moduleUrl(name: string): string {
  const path = join(dir, name);
  writeFileSync(path, "export default 1;\n");
  return pathToFileURL(path).href;
}

describe("importQuietly", () => {
  it("gives process.emitWarning back after one import", async () => {
    const before = process.emitWarning;
    await importQuietly(moduleUrl("one.mjs"));
    expect(process.emitWarning).toBe(before);
  });

  it("gives it back when imports overlap, whichever ends first", async () => {
    const before = process.emitWarning;
    await Promise.all([importQuietly(moduleUrl("a.mjs")), importQuietly(moduleUrl("b.mjs"))]);
    expect(process.emitWarning).toBe(before);
  });

  it("gives it back when the import fails", async () => {
    const before = process.emitWarning;
    await expect(importQuietly(pathToFileURL(join(dir, "missing.mjs")).href)).rejects.toThrow();
    expect(process.emitWarning).toBe(before);
  });
});
