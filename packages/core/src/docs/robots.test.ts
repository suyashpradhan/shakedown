import { describe, expect, it } from "vitest";
import { ALLOW_ALL, parseRobots } from "./robots.js";

describe("parseRobots", () => {
  it("allows everything when there are no rules", () => {
    expect(parseRobots("").allows("/docs")).toBe(true);
    expect(ALLOW_ALL.allows("/anything")).toBe(true);
  });

  it("applies the * group's Disallow as a path prefix", () => {
    const robots = parseRobots("User-agent: *\nDisallow: /private\n");
    expect(robots.allows("/private")).toBe(false);
    expect(robots.allows("/private/x")).toBe(false);
    expect(robots.allows("/privately")).toBe(false);
    expect(robots.allows("/docs")).toBe(true);
  });

  it("lets the longest matching rule win, and Allow win a tie", () => {
    const robots = parseRobots(
      "User-agent: *\nDisallow: /docs\nAllow: /docs/public\nAllow: /tie\nDisallow: /tie\n",
    );
    expect(robots.allows("/docs/secret")).toBe(false);
    expect(robots.allows("/docs/public/page")).toBe(true);
    expect(robots.allows("/tie")).toBe(true);
  });

  it("supports * and a trailing $", () => {
    const robots = parseRobots("User-agent: *\nDisallow: /*.pdf$\nDisallow: /search*q=\n");
    expect(robots.allows("/guide.pdf")).toBe(false);
    expect(robots.allows("/guide.pdf.html")).toBe(true);
    expect(robots.allows("/search?q=x")).toBe(false);
    expect(robots.allows("/search")).toBe(true);
  });

  it("treats an empty Disallow as no rule", () => {
    expect(parseRobots("User-agent: *\nDisallow:\n").allows("/docs")).toBe(true);
  });

  it("prefers a group naming shakedown over *", () => {
    const robots = parseRobots(
      "User-agent: *\nDisallow: /\n\nUser-agent: Shakedown\nDisallow: /admin\n",
    );
    expect(robots.allows("/docs")).toBe(true);
    expect(robots.allows("/admin")).toBe(false);
  });

  it("ignores groups for other agents", () => {
    const robots = parseRobots("User-agent: GPTBot\nDisallow: /\n");
    expect(robots.allows("/docs")).toBe(true);
  });

  it("joins consecutive User-agent lines into one group", () => {
    const robots = parseRobots("User-agent: foo\nUser-agent: *\nDisallow: /x\n");
    expect(robots.allows("/x")).toBe(false);
  });

  it("collects Sitemap lines anywhere, and ignores comments", () => {
    const robots = parseRobots(
      "# hello\nSitemap: https://a.test/one.xml\nUser-agent: * # everyone\nDisallow: /x # not this\nSitemap: https://a.test/two.xml\n",
    );
    expect(robots.sitemaps).toEqual(["https://a.test/one.xml", "https://a.test/two.xml"]);
    expect(robots.allows("/x")).toBe(false);
  });

  it("reads the Content-Signal of the group that applies", () => {
    const robots = parseRobots(
      "User-agent: *\nContent-Signal: ai-train=no, search=yes, ai-input=no\nAllow: /\n",
    );
    expect(robots.signals).toEqual({ "ai-train": "no", search: "yes", "ai-input": "no" });
  });
});
