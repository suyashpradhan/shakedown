import { describe, expect, it } from "vitest";
import { MAP } from "./fixtures.test-helpers.js";
import { MAX_INDEX_CHARS, pageIndex, pageNumber, systemPrompt, taskPrompt } from "./prompts.js";

describe("prompts", () => {
  it("lists every page with its id, URL and sections", () => {
    const index = pageIndex(MAP.pages);
    expect(index).toContain(
      "P1 Weather Forecast API — https://open-meteo.test/en/docs\n   sections: Current weather",
    );
    expect(index).toContain("P2 Air Quality API");
  });

  it("shrinks excerpts until a large index fits", () => {
    const page = MAP.pages[0];
    if (!page) throw new Error("fixture");
    const many = Array.from({ length: 300 }, (_, i) => ({
      ...page,
      url: `https://open-meteo.test/en/docs/p${i}`,
      markdown: `# P\n\n${"word ".repeat(200)}`,
    }));
    const index = pageIndex(many);
    expect(index.length).toBeLessThanOrEqual(MAX_INDEX_CHARS);
    expect(index).toContain("P300 ");
  });

  it("sends only the chosen pages, inside <docs>, truncating long ones", () => {
    const page = MAP.pages[1];
    if (!page) throw new Error("fixture");
    const long = {
      ...MAP,
      pages: [MAP.pages[0], { ...page, markdown: "x".repeat(200_000) }],
    } as typeof MAP;
    const prompt = taskPrompt(long, { title: "T", summary: "S" }, ["P2"]);
    expect(prompt).not.toContain("Weather Forecast API");
    expect(prompt).toContain(
      '<page id="P2" url="https://open-meteo.test/en/docs/air-quality-api">',
    );
    expect(prompt).toContain("[… page truncated]");
    expect(prompt.length).toBeLessThan(125_000);
  });

  it("tells the model which keys exist, or that none do", () => {
    expect(systemPrompt([])).toContain("No API keys are available.");
    expect(systemPrompt([{ env: "STRIPE_SECRET_KEY", hosts: ["api.stripe.com"] }])).toContain(
      "- STRIPE_SECRET_KEY, valid for api.stripe.com",
    );
  });

  it("says when a key's hosts only accept reads, so tasks don't try to write", () => {
    const readOnly = systemPrompt([
      { env: "PROD_API_KEY", hosts: ["api.example.com"], methods: ["GET", "HEAD", "OPTIONS"] },
    ]);
    expect(readOnly).toContain(
      "- PROD_API_KEY, valid for api.example.com. These hosts accept only GET, HEAD, OPTIONS",
    );
    expect(readOnly).toContain("never create, change or delete");
    const open = systemPrompt([
      { env: "STRIPE_SECRET_KEY", hosts: ["api.stripe.com"], methods: "any" },
    ]);
    expect(open).not.toContain("accept only");
  });

  it("doesn't offer a check that fails agents for exploring, and says why", () => {
    const prompt = systemPrompt([]);
    expect(prompt).not.toContain("noHttpErrorsFrom");
    expect(prompt).toContain("A wrong guess on the way");
  });

  it("parses page ids", () => {
    expect(pageNumber("P1")).toBe(0);
    expect(pageNumber(" P12 ")).toBe(11);
    expect(pageNumber("page 1")).toBeUndefined();
  });
});

describe("the sandbox the task writer is told about (ADR 0075)", () => {
  it("describes each profile's toolchain and registry, and nothing it lacks", () => {
    expect(systemPrompt([])).toContain("Node.js 22, npm");
    expect(systemPrompt([])).toContain("No Python or Go");
    const python = systemPrompt([], "python");
    expect(python).toContain("Python 3.11");
    expect(python).toContain("pip install");
    expect(python).not.toContain("No Python");
    const go = systemPrompt([], "go");
    expect(go).toContain("Go 1.27");
    expect(go).toContain("proxy.golang.org");
  });

  it("asks for request checks only when a task calls an API, and says frontend code runs headless", () => {
    const prompt = systemPrompt([]);
    expect(prompt).toContain(
      "A task that calls an API also has at least one httpRequestMade check",
    );
    expect(prompt).toContain("there is no browser");
  });
});
