import { describe, expect, it } from "vitest";
import {
  addedText,
  applyEdits,
  docsDiff,
  sharedPhrase,
  sharedTaskValues,
  taskValues,
} from "./edits.js";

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

// Two real prompts from the Entur check (2026-12-04), whose first fixes put
// the tasks' stop ids into ready-made queries.
const TRIP =
  "Write a Node.js script at trip.mjs that plans one train itinerary from Oslo S (NSR:StopPlace:59872) to Bergen stasjon (NSR:StopPlace:548) using Entur's Journey Planner API. Use a client name like acme-tripplanner. Run the script with `node trip.mjs` before you finish.";
const NEAREST =
  "I need a small Node script, nearest.mjs, that finds stop places within 500 m of latitude 59.911, longitude 10.750, using https://api.entur.io/journey-planner/v3/graphql. Print '<name> <distance>', for example 'Jernbanetorget 123'. Times on a 24-hour clock like 14:32.";

describe("taskValues", () => {
  it("takes the prompt's ids, coordinates and file names, not its words, small numbers or URLs", () => {
    expect(taskValues(TRIP)).toEqual(["trip.mjs", "NSR:StopPlace:59872", "NSR:StopPlace:548"]);
    expect(taskValues(NEAREST)).toEqual(["nearest.mjs", "59.911", "10.750", "14:32"]);
  });
});

describe("sharedTaskValues", () => {
  it("finds a task's values in a fix only whole", () => {
    const fix = 'trip(from: { place: "NSR:StopPlace:59872" }, to: { place: "NSR:StopPlace:5480" })';
    expect(sharedTaskValues(fix, TRIP)).toEqual(["NSR:StopPlace:59872"]);
    expect(sharedTaskValues("Run `node trip.mjs`.", TRIP)).toEqual(["trip.mjs"]);
    expect(sharedTaskValues('stopPlace(id: "NSR:StopPlace:<id>")', TRIP)).toEqual([]);
    expect(sharedTaskValues("Node.js 22 has fetch; a 24-hour clock.", NEAREST)).toEqual([]);
  });
});
