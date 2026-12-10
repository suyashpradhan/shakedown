import { describe, expect, it } from "vitest";
import {
  findPromptLeaks,
  foreignImports,
  identifierLeaksFromDocs,
  isIdentifierShaped,
  namesFromDocsPage,
  namesFromWhyDocsNeeded,
  wholeWordIndex,
} from "./prompt-leaks.js";

// The demo repository's two committed tasks (8.6): both prompts name the prop
// the `tone` → `variant` docs change was about, so that change scored 100.
const UNREAD_PROMPT = `Write src/unread.jsx exporting a component \`UnreadBadge\` that takes \`count\` and an optional \`showZero\` and renders the library's Badge for an unread count, with the danger tone.

tone: <the badge's data-tone value for count 150>`;
const UNREAD_WHY =
  "The package is not on npm; it is installed from a tarball URL on the docs site (http://localhost:4000/shakedown-demo-ui-1.0.0.tgz). It is ESM only, and the Badge props (count, max defaulting to 99 and shown as `99+`, showZero, tone with a data-tone attribute) are only documented on the docs pages.";

const THEME_PROMPT = `1. \`src/theme.js\`: build a theme with the library's theme helper (\`createTheme\`) that changes only the primary color.
2. \`src/App.jsx\`: wraps a primary Button (label "Save") and a Badge (count 5, tone primary) in the library's theme provider.`;
const THEME_WHY =
  "The library is installed from a tarball on the docs site, not npm. createTheme(overrides) merges colors key by key. ThemeProvider takes a `theme` prop, and components outside it use the default theme. Badge uses a `tone` prop and Button uses `variant`.";

const BADGE_PAGE = `# Badge

A small count, such as unread messages.

\`\`\`js
import { Badge } from "shakedown-demo-ui";

createElement(Badge, { count: 120, max: 99 }); // shows "99+"
\`\`\`

## Props

| Prop | Default | Meaning |
|---|---|---|
| \`count\` | required | The number to show |
| \`max\` | \`99\` | Above this, the badge shows \`max+\` |
| \`showZero\` | \`false\` | A count of 0 renders nothing unless this is \`true\` |
| \`tone\` | \`"neutral"\` | \`"primary"\`, \`"danger"\` or \`"neutral"\`, like a button's variant |

The rendered element is a \`<span role="status">\` with a \`data-tone\` attribute.`;

const names = (list: { name: string }[]) => list.map((n) => n.name).sort();

describe("the demo's leaky tasks", () => {
  it("flags the unread task's showZero and data-tone, from whyDocsNeeded", () => {
    const leaks = findPromptLeaks(UNREAD_PROMPT, namesFromWhyDocsNeeded(UNREAD_WHY));
    expect(names(leaks)).toEqual(["data-tone", "showZero"]);
    expect(leaks.find((l) => l.name === "showZero")).toMatchObject({
      source: "whyDocsNeeded",
      line: expect.stringContaining("optional `showZero`"),
    });
  });

  it("flags the theme task's createTheme, theme and tone", () => {
    const leaks = findPromptLeaks(THEME_PROMPT, namesFromWhyDocsNeeded(THEME_WHY));
    expect(names(leaks)).toEqual(["createTheme", "theme", "tone"]);
  });

  it("flags tone, showZero and data-tone from the Badge page, for a hand-written task", () => {
    const taught = namesFromDocsPage(BADGE_PAGE, "http://localhost:4000/badge.html");
    const leaks = findPromptLeaks(UNREAD_PROMPT, taught);
    expect(names(leaks)).toEqual(["count", "data-tone", "showZero", "tone"]);
    expect(leaks[0]?.source).toBe("http://localhost:4000/badge.html");
  });
});

describe("namesFromWhyDocsNeeded", () => {
  it("takes plain words only in backticks", () => {
    const taught = names(namesFromWhyDocsNeeded("Needs `date` and the gameId from the date list"));
    expect(taught).toEqual(["date", "gameId"]);
    expect(names(namesFromWhyDocsNeeded("Needs the date and the name"))).toEqual([]);
  });

  it("takes a call in backticks by its name, and skips code and values", () => {
    const taught = namesFromWhyDocsNeeded('Call `createTheme()` with `{ a: 1 }`, `99+` or `"x"`');
    expect(names(taught)).toEqual(["createTheme"]);
  });

  it("skips hostnames and technologies", () => {
    expect(namesFromWhyDocsNeeded("Docs at esimadvice.com use the GraphQL API")).toEqual([]);
  });

  it("skips URLs and keywords", () => {
    const taught = namesFromWhyDocsNeeded(
      "From https://api.example.com/v1/some_path, with `true`, `null` and `import`",
    );
    expect(taught).toEqual([]);
  });
});

describe("namesFromDocsPage", () => {
  it("leaves out a name its headings use, even where the page defines it", () => {
    const page = "# ThemeProvider\n\nWrap the app in `ThemeProvider` and pass `theme`.";
    expect(names(namesFromDocsPage(page, "u"))).toEqual(["theme"]);
  });

  it("leaves out names in headings, so the component's own name is fair", () => {
    const taught = names(namesFromDocsPage(BADGE_PAGE, "u"));
    expect(taught).not.toContain("Badge");
    expect(taught).toEqual(
      expect.arrayContaining(["count", "createElement", "data-tone", "max", "showZero", "tone"]),
    );
  });

  it("leaves out string values and comments in code", () => {
    const taught = names(
      namesFromDocsPage('```js\nconst x = f({ mode: "fastMode" }); // see oldName\n```', "u"),
    );
    expect(taught).toEqual(["mode"]);
  });

  it("takes keys, attributes, calls and flags from code", () => {
    const page = '```jsx\n<Badge tone="danger" />\nrun({ retries: 3 })\n```\n\nPass `--dry-run`.';
    expect(names(namesFromDocsPage(page, "u"))).toEqual(["--dry-run", "retries", "run", "tone"]);
  });
});

describe("findPromptLeaks", () => {
  const taught = [{ name: "tone", source: "whyDocsNeeded" }];

  it("matches case-sensitively", () => {
    expect(findPromptLeaks("Set the Tone of voice", taught)).toEqual([]);
  });

  it("matches whole words only", () => {
    expect(findPromptLeaks("Buy toner and a monotone", taught)).toEqual([]);
    expect(findPromptLeaks("the danger tone.", taught)).toHaveLength(1);
  });

  it("reports a name once, with the first source that teaches it", () => {
    const twice = [...taught, { name: "tone", source: "http://docs/badge" }];
    expect(findPromptLeaks("tone and tone", twice)).toEqual([
      { name: "tone", source: "whyDocsNeeded", line: "tone and tone", kind: "word" },
    ]);
  });

  it("marks identifier-shaped names apart from plain words", () => {
    const leaks = findPromptLeaks(THEME_PROMPT, namesFromWhyDocsNeeded(THEME_WHY));
    const kinds = Object.fromEntries(leaks.map((l) => [l.name, l.kind]));
    expect(kinds).toEqual({ createTheme: "identifier", theme: "word", tone: "word" });
  });

  it("skips a name that is only part of an id or a path", () => {
    const taught = ["StopPlace", "New_York", "games"].map((name) => ({
      name,
      source: "whyDocsNeeded",
    }));
    const prompt =
      "From NSR:StopPlace:59872, today in America/New_York, via https://api.x.com/games/1.";
    expect(findPromptLeaks(prompt, taught)).toEqual([]);
    // The same names in the prompt's own words still count.
    expect(names(findPromptLeaks("List StopPlace ids and games.", taught))).toEqual([
      "StopPlace",
      "games",
    ]);
  });

  it("counts an output placeholder named after an API field", () => {
    const taught = [{ name: "aimedDepartureTime", source: "whyDocsNeeded" }];
    expect(findPromptLeaks("Print `<aimedDepartureTime> <n>`.", taught)).toHaveLength(1);
  });

  it("finds nothing in a prompt that describes the goal", () => {
    const goal = "Render the unread count as a red badge, and nothing when there are none.";
    expect(findPromptLeaks(goal, namesFromWhyDocsNeeded(UNREAD_WHY))).toEqual([]);
  });
});

describe("helpers", () => {
  it("knows identifier shapes from plain words", () => {
    for (const w of [
      "showZero",
      "ThemeProvider",
      "data-tone",
      "snake_case",
      "temperature_2m",
      "a.b",
      "--flag",
    ])
      expect(isIdentifierShaped(w), w).toBe(true);
    for (const w of ["date", "Badge", "tone", "API", "3.2", "v-1"])
      expect(isIdentifierShaped(w), w).toBe(false);
  });

  it("finds a later whole-word match after a partial one", () => {
    expect(wholeWordIndex("toner tone", "tone")).toBe(6);
  });
});

describe("identifierLeaksFromDocs, for hand-written tasks", () => {
  const INDEX = {
    url: "http://localhost:4000/",
    markdown: `# Shakedown Demo UI

\`\`\`sh
npm install react react-dom http://localhost:4000/shakedown-demo-ui-1.0.0.tgz
\`\`\`

Use \`"type": "module"\` in your \`package.json\`.

\`\`\`js
import { Badge, createTheme } from "shakedown-demo-ui";
import { renderToStaticMarkup } from "react-dom/server";
const html = renderToStaticMarkup(createElement(Badge, { count: 1 }));
\`\`\``,
  };
  const BADGE = { url: "http://localhost:4000/badge.html", markdown: BADGE_PAGE };
  const pages = [INDEX, BADGE];
  const prompt =
    "Install react-dom, edit package.json, render with renderToStaticMarkup, use showZero and createTheme.";

  it("finds code-shaped names from the task's own pages only", () => {
    expect(identifierLeaksFromDocs(prompt, [BADGE.url], pages)).toEqual(["showZero"]);
  });

  it("skips install commands, file names and other libraries' imports", () => {
    expect(identifierLeaksFromDocs(prompt, [INDEX.url], pages)).toEqual(["createTheme"]);
  });

  it("skips the docs site's own name", () => {
    const page = {
      url: "https://esimadvice.com/docs",
      markdown: "The `eSIMAdvice` client has `eSIMAdvice.plans()`.",
    };
    const leaks = identifierLeaksFromDocs(
      "Use eSIMAdvice and eSIMAdvice.plans",
      [page.url],
      [page],
    );
    expect(leaks).toEqual(["eSIMAdvice.plans"]);
  });

  it("skips names the task's setup gives the agent, such as a key's variable", () => {
    const page = {
      url: "https://api.example.test/docs",
      markdown: "Put your key in `ACME_API_KEY`, then send `amountMinor`.",
    };
    const leaks = identifierLeaksFromDocs(
      "The key is in ACME_API_KEY. Send amountMinor.",
      [page.url],
      [page],
      undefined,
      ["ACME_API_KEY"],
    );
    expect(leaks).toEqual(["amountMinor"]);
  });

  it("matches pages by the key it's given", () => {
    const key = (url: string) => url.replace(/\.html$/, "");
    const leaks = identifierLeaksFromDocs(prompt, ["http://localhost:4000/badge"], pages, key);
    expect(leaks).toEqual(["showZero"]);
  });
});

describe("foreignImports", () => {
  const page = (code: string) => ({ url: "u", markdown: `\`\`\`js\n${code}\n\`\`\`` });

  it("treats what the most-imported package doesn't export as foreign", () => {
    const pages = [
      page('import { a, b as c } from "@acme/ui";\nimport { d } from "@acme/ui/icons";'),
      page('import { renderToString } from "react-dom/server";'),
    ];
    expect([...foreignImports(pages)]).toEqual(["renderToString"]);
  });

  it("reads Python imports", () => {
    const pages = [
      page("from acme import Client\nfrom acme.x import y"),
      page("from requests import get"),
    ];
    expect([...foreignImports(pages)]).toEqual(["get"]);
  });

  it("treats nothing as foreign on a tie or with no imports", () => {
    expect(foreignImports([page('import { a } from "x";\nimport { b } from "y";')]).size).toBe(0);
    expect(foreignImports([page("const a = 1;")]).size).toBe(0);
  });
});
