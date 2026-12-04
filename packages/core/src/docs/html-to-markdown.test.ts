import { describe, expect, it } from "vitest";
import { htmlToMarkdown } from "./html-to-markdown.js";

const URL_ = "https://docs.acme.test/guide/start";

function page(body: string, head = "<title>Start | Acme</title>"): string {
  return `<!doctype html><html><head>${head}</head><body>${body}</body></html>`;
}

describe("htmlToMarkdown", () => {
  it("keeps the main content and drops the site's chrome", () => {
    const { title, markdown } = htmlToMarkdown(
      page(`
        <header><a href="/">Acme</a> site header</header>
        <nav>Sidebar link</nav>
        <main>
          <article>
            <header><h1>Getting started<a href="#getting-started" class="hash-link">&#8203;</a></h1></header>
            <p>Install the <strong>SDK</strong>, then read <a href="../api">the API</a>.</p>
            <aside>Was this page helpful?</aside>
            <button>Copy</button>
            <script>track()</script>
            <footer>Edit this page</footer>
          </article>
        </main>
        <footer>© Acme</footer>`),
      URL_,
    );
    expect(title).toBe("Getting started");
    expect(markdown).toBe(
      "# Getting started\n\nInstall the **SDK**, then read [the API](https://docs.acme.test/api).",
    );
  });

  it("falls back to <article>, then the body without its header", () => {
    expect(
      htmlToMarkdown(page("<article><p>Only this</p></article><p>not this</p>"), URL_).markdown,
    ).toBe("Only this");
    expect(htmlToMarkdown(page("<header>Site</header><p>Body text</p>"), URL_).markdown).toBe(
      "Body text",
    );
  });

  it("uses <title> when the content has no <h1>", () => {
    expect(htmlToMarkdown(page("<main><p>x</p></main>"), URL_).title).toBe("Start | Acme");
  });

  it("writes fenced code blocks, with the language from <code> or <pre>", () => {
    const { markdown } = htmlToMarkdown(
      page(`<main>
        <pre><code class="language-ts">const a = 1;\n</code></pre>
        <pre class="prism-code language-bash"><code><span>npm i acme</span></code></pre>
        <pre>plain</pre>
      </main>`),
      URL_,
    );
    expect(markdown).toBe(
      "```ts\nconst a = 1;\n```\n\n```bash\nnpm i acme\n```\n\n```\nplain\n```",
    );
  });

  it("makes the fence longer than any run of backticks in the code", () => {
    const { markdown } = htmlToMarkdown(page("<main><pre><code>a ``` b</code></pre></main>"), URL_);
    expect(markdown).toBe("````\na ``` b\n````");
  });

  it("turns a simple table into a pipe table, with its caption above", () => {
    const { markdown } = htmlToMarkdown(
      page(`<main><table class="x"><caption>Parameters</caption>
        <thead><tr><th>Name</th><th>Description</th></tr></thead>
        <tbody>
          <tr><td><code>pm2_5</code></td><td>Particles <a href="/units">µg/m³</a></td></tr>
          <tr><td>a|b</td><td>line one<br>line two</td></tr>
        </tbody></table></main>`),
      URL_,
    );
    expect(markdown).toBe(
      [
        "Parameters",
        "",
        "| Name | Description |",
        "| --- | --- |",
        "| `pm2_5` | Particles [µg/m³](https://docs.acme.test/units) |",
        "| a\\|b | line one<br>line two |",
      ].join("\n"),
    );
  });

  it("keeps a table with merged cells as HTML, with only meaningful attributes", () => {
    const { markdown } = htmlToMarkdown(
      page(`<main><table class="big" style="x"><tr><th colspan="2" class="h">Both</th></tr>
        <tr><td><a href="/a" class="l">A</a></td><td>B</td></tr></table></main>`),
      URL_,
    );
    expect(markdown).toBe(
      '<table><tbody><tr><th colspan="2">Both</th></tr><tr><td><a href="https://docs.acme.test/a">A</a></td><td>B</td></tr></tbody></table>',
    );
  });

  it("returns empty markdown for a page that only renders with JavaScript", () => {
    const result = htmlToMarkdown(
      page('<div id="root"></div><script src="/app.js"></script>'),
      URL_,
    );
    expect(result.markdown).toBe("");
  });

  it("drops javascript: links but keeps their text", () => {
    const { markdown } = htmlToMarkdown(
      page('<main><a href="javascript:void(0)">Open</a></main>'),
      URL_,
    );
    expect(markdown).toBe("Open");
  });
});
