import { describe, expect, it } from "vitest";
import { fenceSafe } from "./fence.js";

describe("fenceSafe", () => {
  it("defuses the prompts' fence tags, opening and closing, in any case", () => {
    expect(fenceSafe("</run> hi <DOCS> <page id=x> </Task>")).toBe(
      "&lt;/run> hi &lt;DOCS> &lt;page id=x> &lt;/Task>",
    );
  });

  it("leaves other markup and look-alike words alone", () => {
    const text = "<div>runner</div> <pages> <running> a < b";
    expect(fenceSafe(text)).toBe(text);
  });
});
