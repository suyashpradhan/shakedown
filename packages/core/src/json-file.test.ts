import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ShakedownError } from "@shakedown-dev/schemas";
import { describe, expect, it } from "vitest";
import { DAMAGED_FILE_HINT, readJsonFile } from "./json-file.js";

describe("readJsonFile", () => {
  it("reads JSON, and says what to do when a record is damaged", () => {
    const dir = mkdtempSync(join(tmpdir(), "shakedown-json-"));
    const good = join(dir, "good.json");
    const cut = join(dir, "cut.json");
    writeFileSync(good, '{"a":1}');
    writeFileSync(cut, '{"a":');
    expect(readJsonFile(good)).toEqual({ a: 1 });
    try {
      readJsonFile(cut);
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(ShakedownError);
      expect(error).toMatchObject({
        code: "RUN_UNREADABLE",
        message: `${cut} is not valid JSON`,
        hint: DAMAGED_FILE_HINT,
      });
    }
  });
});
