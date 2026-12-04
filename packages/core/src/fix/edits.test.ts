import { describe, expect, it } from "vitest";
import { addedText, applyEdits, docsDiff, sharedPhrase } from "./edits.js";

const PAGE = `# Developers

All data is public. No key is needed.

## Endpoints

- \`/api/providers\`: every provider.
- \`/api/countries\`: every country.
`;

describe("applyEdits", () => {
  it("replaces a quote and inserts after another, wherever they are on the page", () => {
    const result = applyEdits(PAGE, [
      {
        op: "insert_after",
        quote: "- `/api/countries`: every country.",
        text: "\n- `/price-index.json`: price per GB, by plan.",
      },
      { op: "replace", quote: "No key is needed.", text: "No key or signup is needed." },
    ]);
    expect(result.problems).toEqual([]);
    expect(result.text).toContain("No key or signup is needed.");
    expect(result.text).toContain(
      "every country.\n- `/price-index.json`: price per GB, by plan.\n",
    );
  });

  it("refuses a quote that isn't on the page, or is there twice, and says what to do", () => {
    const missing = applyEdits(PAGE, [{ op: "replace", quote: "No API key.", text: "x" }]);
    expect(missing.text).toBeUndefined();
    expect(missing.problems).toEqual([
      'edit 1: the quote isn\'t on the page; copy it exactly, character for character: "No API key."',
    ]);
    const twice = applyEdits(PAGE, [{ op: "insert_after", quote: "every", text: " single" }]);
    expect(twice.problems[0]).toMatch(/^edit 1: the quote occurs 2 times on the page; quote more/);
  });

  it("refuses edits that overlap, change nothing, or insert nothing", () => {
    expect(
      applyEdits(PAGE, [
        { op: "replace", quote: "All data is public.", text: "Data is public." },
        { op: "replace", quote: "public. No key", text: "open. No key" },
      ]).problems,
    ).toEqual(["edits 1 and 2 quote overlapping text; merge them into one edit"]);
    expect(
      applyEdits(PAGE, [{ op: "replace", quote: "All data", text: "All data" }]).problems,
    ).toEqual(["edit 1: it replaces the quote with itself"]);
    expect(
      applyEdits(PAGE, [{ op: "insert_after", quote: "All data", text: " " }]).problems,
    ).toEqual(["edit 1: it inserts nothing"]);
  });

  it("finds a quote the model copied with the prompt's fence escaping", () => {
    const page = "Wrap the reply in <page> tags.\n";
    const result = applyEdits(page, [
      { op: "replace", quote: "in &lt;page> tags", text: "in <page> tags, one per page" },
    ]);
    expect(result.problems).toEqual([]);
    expect(result.edits[0]?.quote).toBe("in <page> tags");
    expect(result.text).toBe("Wrap the reply in <page> tags, one per page.\n");
  });
});

describe("sharedPhrase", () => {
  const prompt = "Write index.js that prints the three cheapest eSIM plans per GB for Japan.";

  it("finds eight words in a row copied from the prompt, ignoring case and punctuation", () => {
    expect(
      sharedPhrase("To find the THREE cheapest eSIM plans, per GB, for Japan: …", prompt),
    ).toBe("the three cheapest esim plans per gb for");
  });

  it("allows shorter overlaps, which docs and prompts share naturally", () => {
    expect(sharedPhrase("The price index lists plans per GB for every country.", prompt)).toBe(
      undefined,
    );
  });
});

describe("addedText and docsDiff", () => {
  it("collects what the edits add, and diffs the page", () => {
    const edits = [{ op: "replace" as const, quote: "public.", text: "public and free." }];
    expect(addedText(edits)).toBe("public and free.");
    const after = applyEdits(PAGE, edits).text ?? "";
    const diff = docsDiff("https://esim.test/developers", PAGE, after);
    expect(diff).toContain("--- https://esim.test/developers\tas read");
    expect(diff).toContain("-All data is public. No key is needed.");
    expect(diff).toContain("+All data is public and free. No key is needed.");
  });
});
