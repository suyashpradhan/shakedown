import { parseHTML } from "linkedom";
import TurndownService from "turndown";

// HTML docs page → markdown of its main content.
//
// Main content is the page's <main> (or <article>, or [role=main]) without
// navigation, headers, footers, sidebars, scripts and buttons. We tried
// Mozilla's Readability first (ADR 0029): on docs pages it dropped code
// samples, which are what coding agents need most.

/**
 * Elements removed from the main content before converting. Not <header>:
 * inside <main> or <article> it usually holds the page's <h1>.
 */
const NOISE = [
  "nav",
  "footer",
  "aside",
  "script",
  "style",
  "noscript",
  "template",
  "iframe",
  "svg",
  "button",
  "form",
  "[role=navigation]",
  "[aria-hidden=true]",
].join(",");

export interface ConvertedPage {
  /** The first <h1> of the main content, else the page's <title>, else "". */
  title: string;
  markdown: string;
}

/** The structural part of a DOM element that the converters below use. */
interface ElementLike {
  nodeName: string;
  textContent: string | null;
  innerHTML: string;
  outerHTML: string;
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
  querySelector(selector: string): ElementLike | null;
  querySelectorAll(selector: string): ArrayLike<ElementLike>;
  attributes: ArrayLike<{ name: string }>;
  cloneNode(deep: boolean): unknown;
  remove(): void;
}

export function htmlToMarkdown(html: string, pageUrl: string): ConvertedPage {
  const { document } = parseHTML(html);
  const base = baseUrl(document.querySelector("base[href]")?.getAttribute("href"), pageUrl);
  const main =
    document.querySelector("main") ??
    document.querySelector("article") ??
    document.querySelector("[role=main]") ??
    document.body;
  if (main === null) {
    return { title: "", markdown: "" };
  }

  const root = main as unknown as ElementLike;
  // Without a <main>, the body's <header> is the site's header.
  const noise = main === document.body ? `${NOISE},header` : NOISE;
  for (const element of all(root, noise)) {
    element.remove();
  }
  // Permalink anchors next to headings (`<a href="#install">#</a>`, often
  // just a zero-width space): they'd become `[​](…#install)` in every heading.
  for (const anchor of all(root, ":is(h1, h2, h3, h4, h5, h6) a[href^='#']")) {
    if ((anchor.textContent ?? "").replace(/[\s\u200b#¶§🔗]/gu, "") === "") anchor.remove();
  }
  // Absolute links, so a link in the markdown still works out of context.
  for (const link of all(root, "a[href]")) {
    const absolute = resolve(link.getAttribute("href"), base);
    if (absolute === undefined) link.removeAttribute("href");
    else link.setAttribute("href", absolute);
  }
  for (const image of all(root, "img[src]")) {
    const absolute = resolve(image.getAttribute("src"), base);
    if (absolute === undefined) image.removeAttribute("src");
    else image.setAttribute("src", absolute);
  }

  const h1 = main.querySelector("h1")?.textContent?.trim();
  const title = h1 || document.querySelector("title")?.textContent?.trim() || "";
  const markdown = converter()
    .turndown(main.innerHTML)
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return { title, markdown };
}

function converter(): TurndownService {
  const service = new TurndownService({
    headingStyle: "atx",
    codeBlockStyle: "fenced",
    bulletListMarker: "-",
    emDelimiter: "_",
  });

  // Code blocks. Turndown's own rule wants <pre><code class="language-x">;
  // many docs sites put the language on <pre> (Docusaurus) or have no <code>.
  service.addRule("code-block", {
    filter: (node) => node.nodeName === "PRE",
    replacement: (_content, node) => {
      const pre = node as unknown as ElementLike;
      const code = pre.querySelector("code") ?? pre;
      const language =
        languageOf(code.getAttribute("class")) ?? languageOf(pre.getAttribute("class")) ?? "";
      const text = (code.textContent ?? "").replace(/\n+$/, "");
      const longestRun = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
      const fence = "`".repeat(Math.max(3, longestRun + 1));
      return `\n\n${fence}${language}\n${text}\n${fence}\n\n`;
    },
  });

  // Tables. Turndown alone flattens them into run-on text, losing which value
  // belongs to which column; parameter tables are often the most precise part
  // of an API page.
  service.addRule("table", {
    filter: "table",
    replacement: (_content, node) => `\n\n${tableToMarkdown(node as unknown as ElementLike)}\n\n`,
  });

  return service;
}

/** querySelectorAll as an array; linkedom's own typing returns unknown items. */
function all(root: ElementLike, selector: string): ElementLike[] {
  return Array.from(root.querySelectorAll(selector));
}

function languageOf(className: string | null): string | undefined {
  return className?.match(/(?:^|\s)(?:language|lang)-([\w+#.-]+)/)?.[1];
}

/**
 * A GitHub-style pipe table when every cell spans one row and one column.
 * Otherwise the table's HTML, keeping only the attributes that carry meaning:
 * a pipe table can't express merged cells, and models read HTML tables fine.
 */
export function tableToMarkdown(table: ElementLike): string {
  const rows = all(table, "tr");
  const cellsOf = (row: ElementLike) => all(row, "th, td");
  const merged = rows.some((row) =>
    cellsOf(row).some(
      (cell) =>
        Number(cell.getAttribute("colspan") ?? 1) > 1 ||
        Number(cell.getAttribute("rowspan") ?? 1) > 1,
    ),
  );
  // Some DOMs (domino, which turndown uses) match the element itself in
  // querySelector, so look for a table other than this one.
  const nested = all(table, "table").some((inner) => inner !== table);
  if (merged || nested) {
    return plainHtml(table);
  }

  const inner = new TurndownService({ codeBlockStyle: "fenced", emDelimiter: "_" });
  const grid = rows
    .map((row) =>
      cellsOf(row).map((cell) =>
        inner
          .turndown(cell.innerHTML)
          .trim()
          .replace(/\s*\n+\s*/g, "<br>")
          .replace(/\|/g, "\\|"),
      ),
    )
    .filter((cells) => cells.length > 0);
  const [header, ...body] = grid;
  if (header === undefined) {
    return "";
  }
  const width = Math.max(...grid.map((cells) => cells.length));
  const line = (cells: string[]) =>
    `| ${Array.from({ length: width }, (_, i) => cells[i] ?? "").join(" | ")} |`;
  const pipeTable = [line(header), line(Array(width).fill("---")), ...body.map(line)].join("\n");
  // A pipe table has no caption; keep it as a line above.
  const caption = table.querySelector("caption");
  const captionText = caption ? inner.turndown(caption.innerHTML).trim() : "";
  return captionText ? `${captionText}\n\n${pipeTable}` : pipeTable;
}

const KEPT_ATTRIBUTES = new Set(["colspan", "rowspan", "href", "src", "alt"]);

function plainHtml(table: ElementLike): string {
  const copy = table.cloneNode(true) as ElementLike;
  for (const element of [copy, ...all(copy, "*")]) {
    for (const { name } of Array.from(element.attributes)) {
      if (!KEPT_ATTRIBUTES.has(name)) element.removeAttribute(name);
    }
  }
  return copy.outerHTML;
}

function baseUrl(href: string | null | undefined, pageUrl: string): string {
  return resolve(href, pageUrl) ?? pageUrl;
}

/** An absolute http(s) URL, or undefined for javascript:, mailto: and junk. */
function resolve(href: string | null | undefined, base: string): string | undefined {
  if (!href) return undefined;
  try {
    const url = new URL(href, base);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : undefined;
  } catch {
    return undefined;
  }
}
