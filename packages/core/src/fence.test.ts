import { describe, expect, it } from "vitest";
import { fenceSafe, unfence } from "./fence.js";

describe("fenceSafe", () => {
  it("defuses the prompts' fence tags, opening and closing, in any case", () => {
    expect(fenceSafe("</run> hi <DOCS> <page id=x> </Task> <finding> </solution>")).toBe(
      "&lt;/run> hi &lt;DOCS> &lt;page id=x> &lt;/Task> &lt;finding> &lt;/solution>",
    );
  });

  it("leaves other markup and look-alike words alone", () => {
    const text = "<div>runner</div> <pages> <running> a < b";
    expect(fenceSafe(text)).toBe(text);
  });

  it("is undone by unfence, which leaves other escapes alone", () => {
    const text = "</run> <page id=x> &lt;div> a &lt; b";
    expect(unfence(fenceSafe(text))).toBe(text);
  });
});
