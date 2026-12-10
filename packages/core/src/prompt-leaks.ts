// The leak finder (ADR 0077): names a task's prompt gives away that only the
// docs should teach. A prompt that says "tone danger" passes whatever the docs
// say about `tone`, so a docs regression in it can't fail the task.
//
// Deterministic and free: it matches names, it never asks a model. It warns;
// a person decides whether a name is fair.

/** A name the docs teach, and where the task says it's taught. */
export interface TaughtName {
  name: string;
  /** "whyDocsNeeded", or the URL of the docs page that defines it. */
  source: string;
}

export interface PromptLeak extends TaughtName {
  /** The prompt's line where the name first appears, trimmed. */
  line: string;
  /**
   * "identifier" for a name shaped like code (`showZero`, `data-tone`): almost
   * always a giveaway. "word" for a plain word (`tone`, `theme`): the prompt
   * may just be using English, so a person should look.
   */
  kind: "identifier" | "word";
}

/** The characters a name is made of; a match must not touch one on either side. */
const NAME_CHAR = /[A-Za-z0-9_$]/;

/** One token in code: `a`, `aB`, `a_b`, `a-b`, `a.b`, `--a`. */
const TOKEN = /--?[A-Za-z][\w-]*|[A-Za-z_$][\w$]*(?:[.-][A-Za-z_$][\w$]*)*/g;

/**
 * Shaped like an identifier, so it's a name even outside code: camelCase or
 * PascalCase with an inner capital, snake_case, kebab-case, dotted, or a --flag.
 * Plain words ("date", "name") are not.
 */
export function isIdentifierShaped(word: string): boolean {
  return (
    /^--?[A-Za-z]/.test(word) ||
    /[a-z0-9][A-Z]/.test(word) ||
    /[A-Za-z0-9]_[A-Za-z0-9]|[A-Za-z0-9][.-][A-Za-z]/.test(word)
  );
}

/** Words of the language and of prose that are never a product's own name. */
const COMMON = new Set([
  // JavaScript, Python and Go keywords and literals.
  ...(
    "await async break case catch class const continue default def defer delete do else " +
    "elif except export extends false finally for from func function go if import in " +
    "instanceof interface let new nil none null package pass print raise return self " +
    "static struct super switch this throw true try type typeof undefined var void " +
    "while with yield None True False"
  )
    .split(" ")
    .filter(Boolean),
  // Built-ins every developer already knows.
  ..."console log fetch require module exports window document process JSON Object Array String Number Promise Error"
    .split(" ")
    .filter(Boolean),
  // Technologies a developer names in their own words.
  ..."GraphQL JavaScript TypeScript OpenAPI WebSocket OAuth NodeJS GitHub macOS README".split(" "),
]);

/** A hostname such as `example.com`: where the API is, not a name it defines. */
const HOSTNAME = /\.(com|org|net|io|dev|ai|app|co|no|de|uk|eu|me|sh)$/;

/** A file name such as `package.json`: the developer's file, not the API. */
const FILE_NAME =
  /\.(json|jsonc|js|mjs|cjs|ts|tsx|jsx|py|go|md|mdx|html|ya?ml|toml|txt|lock|env|sh|css)$/i;

function isCandidate(name: string): boolean {
  return (
    name.length >= 3 &&
    !COMMON.has(name) &&
    /[A-Za-z]/.test(name) &&
    !HOSTNAME.test(name) &&
    !FILE_NAME.test(name)
  );
}

/** A line that installs or fetches something: its words are packages and URLs. */
const SHELL_LINE =
  /^\s*(\$\s*)?(npm|npx|pnpm|yarn|bun|pip3?|uv|poetry|go|curl|wget|brew|apt|docker|git)\s/;

/** The single name a backtick span holds, e.g. `tone` or `createTheme()`; none for code. */
function spanName(span: string): string | undefined {
  const bare = span.trim().replace(/\(\)$/, "");
  if (!/^(--?)?[A-Za-z_$][\w$]*(?:[.-][A-Za-z_$][\w$]*)*$/.test(bare)) return undefined;
  return isCandidate(bare) ? bare : undefined;
}

/**
 * What the task writer says only the docs teach, from a generated task's
 * `whyDocsNeeded`: every name in backticks, and identifier-shaped words outside
 * them. Plain words count only in backticks, where the writer marked them.
 */
export function namesFromWhyDocsNeeded(text: string): TaughtName[] {
  const names = new Set<string>();
  for (const match of text.matchAll(/`([^`\n]+)`/g)) {
    const name = spanName(match[1] ?? "");
    if (name !== undefined) names.add(name);
  }
  const prose = text.replace(/`[^`\n]*`/g, " ").replace(/\bhttps?:\/\/\S+/g, " ");
  for (const match of prose.matchAll(TOKEN)) {
    const word = match[0].replace(/[.-]+$/, "");
    if (isIdentifierShaped(word) && isCandidate(word)) names.add(word);
  }
  return [...names].map((name) => ({ name, source: "whyDocsNeeded" }));
}

/**
 * Names a docs page defines, for hand-written tasks with no `whyDocsNeeded`:
 * single names in backticks in its prose and tables, and in its code blocks the
 * keys, attributes and calls (`tone:`, `tone=`, `createTheme(`) plus any
 * identifier-shaped token. Its headings are left out: "Badge" is what the
 * developer asks for, not what the docs teach about it.
 */
export function namesFromDocsPage(markdown: string, url: string): TaughtName[] {
  const headings = new Set(
    markdown
      .split("\n")
      .filter((line) => /^#{1,6}\s/.test(line))
      .flatMap((line) => line.replace(/^#+\s*/, "").match(TOKEN) ?? []),
  );
  const names = new Set<string>();
  const add = (name: string | undefined) => {
    if (name !== undefined && isCandidate(name) && !headings.has(name)) names.add(name);
  };

  const blocks = [...markdown.matchAll(/```[^\n]*\n([\s\S]*?)```/g)].map((m) => m[1] ?? "");
  const prose = markdown.replace(/```[\s\S]*?```/g, " ");
  for (const match of prose.matchAll(/`([^`\n]+)`/g)) add(spanName(match[1] ?? ""));
  for (const code of blocks) {
    // Strings and comments are values and remarks, not names the API defines.
    const bare = code
      .split("\n")
      .filter((line) => !SHELL_LINE.test(line))
      .join("\n")
      .replace(/(["'])(?:\\.|(?!\1).)*\1/g, '""')
      .replace(/\/\/.*$|#.*$/gm, "");
    for (const m of bare.matchAll(/([A-Za-z_$][\w$-]*)\s*(?::(?!:)|=(?!=)|\()/g)) add(m[1]);
    for (const m of bare.matchAll(TOKEN)) if (isIdentifierShaped(m[0])) add(m[0]);
  }
  return [...names].map((name) => ({ name, source: url }));
}

/**
 * Each taught name the prompt contains as a whole word, case-sensitive, in the
 * order given. One leak per name, even if two sources teach it. A name that is
 * only part of a value doesn't count: inside an id or path (`NSR:StopPlace:1`,
 * `America/New_York`, a URL). An output placeholder named after an API field
 * (`<aimedDepartureTime>`) does count: it tells the agent which field to read.
 */
export function findPromptLeaks(prompt: string, taught: readonly TaughtName[]): PromptLeak[] {
  const seen = new Set<string>();
  const leaks: PromptLeak[] = [];
  for (const entry of taught) {
    if (seen.has(entry.name)) continue;
    const index = wholeWordIndex(prompt, entry.name, (at) => !inValue(prompt, at, entry.name));
    if (index === -1) continue;
    seen.add(entry.name);
    const kind = isIdentifierShaped(entry.name) ? "identifier" : "word";
    leaks.push({ ...entry, line: lineAt(prompt, index), kind });
  }
  return leaks;
}

/** Whether the occurrence at `at` is part of an id or a path. */
function inValue(text: string, at: number, name: string): boolean {
  const before = text[at - 1];
  const after = text.slice(at + name.length, at + name.length + 2);
  if (before === ":" || before === "/") return true;
  return /^[:/][A-Za-z0-9_]/.test(after);
}

/**
 * Where `name` first appears with no name character on either side, and
 * `counts` agrees; -1 if nowhere.
 */
export function wholeWordIndex(
  text: string,
  name: string,
  counts: (index: number) => boolean = () => true,
): number {
  for (let from = 0; ; ) {
    const index = text.indexOf(name, from);
    if (index === -1) return -1;
    const before = text[index - 1];
    const after = text[index + name.length];
    const free = (c: string | undefined) => c === undefined || !NAME_CHAR.test(c);
    if (free(before) && free(after) && counts(index)) return index;
    from = index + 1;
  }
}

function lineAt(text: string, index: number): string {
  const start = text.lastIndexOf("\n", index - 1) + 1;
  const end = text.indexOf("\n", index);
  return text.slice(start, end === -1 ? undefined : end).trim();
}

/** A docs page as the reader saw it. */
export interface DocsPageText {
  url: string;
  markdown: string;
}

/**
 * The code-shaped names a task's prompt gives away that its own docs pages
 * define: the leaks of a hand-written task, which has no whyDocsNeeded.
 * Pages are matched by `key` (e.g. host and path), so a preview's URLs match.
 */
export function identifierLeaksFromDocs(
  prompt: string,
  docsPages: readonly string[],
  pages: readonly DocsPageText[],
  key: (url: string) => string = (url) => url,
  given: readonly string[] = [],
): string[] {
  const wanted = new Set(docsPages.map(key));
  const foreign = foreignImports(pages);
  // Names the task's setup gives the agent, such as a configured secret's
  // variable: the prompt has to name them, even when the docs do too (ADR 0081).
  const supplied = new Set(given);
  const taught = pages
    .filter((page) => wanted.has(key(page.url)))
    .flatMap((page) => namesFromDocsPage(page.markdown, page.url))
    .filter(
      ({ name, source }) => !foreign.has(name) && !isSiteName(name, source) && !supplied.has(name),
    );
  return findPromptLeaks(prompt, taught)
    .filter((leak) => leak.kind === "identifier")
    .map((leak) => leak.name);
}

/** Whether `name` is the docs site's own name, e.g. `eSIMAdvice` on esimadvice.com. */
function isSiteName(name: string, url: string): boolean {
  try {
    return new URL(url).hostname.split(".").includes(name.toLowerCase());
  } catch {
    return false;
  }
}

/**
 * Names the docs import from libraries other than the product, such as
 * `renderToStaticMarkup` from `react-dom/server`. The product's package is the
 * one the pages import from most; anything else imported is someone else's.
 * With no imports, or a tie for most, nothing is treated as foreign.
 */
export function foreignImports(pages: readonly DocsPageText[]): Set<string> {
  const imports: Array<{ names: string[]; from: string }> = [];
  for (const page of pages) {
    for (const block of page.markdown.matchAll(/```[^\n]*\n([\s\S]*?)```/g)) {
      const code = block[1] ?? "";
      for (const m of code.matchAll(
        /import\s+(?:\w+\s*,\s*)?\{([^}]*)\}\s*from\s*["']([^"']+)["']/g,
      )) {
        imports.push({ names: importedNames(m[1] ?? ""), from: m[2] ?? "" });
      }
      for (const m of code.matchAll(/^\s*from\s+([\w.]+)\s+import\s+([\w\s,]+)$/gm)) {
        imports.push({ names: importedNames(m[2] ?? ""), from: m[1] ?? "" });
      }
    }
  }
  const root = (from: string) =>
    from.startsWith("@") ? from.split("/").slice(0, 2).join("/") : (from.split(/[/.]/)[0] ?? from);
  const counts = new Map<string, number>();
  for (const { from } of imports) counts.set(root(from), (counts.get(root(from)) ?? 0) + 1);
  const ranked = [...counts].sort((a, b) => b[1] - a[1]);
  const [top, second] = ranked;
  if (top === undefined || (second !== undefined && second[1] === top[1])) return new Set();
  return new Set(imports.filter((i) => root(i.from) !== top[0]).flatMap((i) => i.names));
}

function importedNames(list: string): string[] {
  return list
    .split(",")
    .map((part) => (part.split(/\s+as\s+/).pop() ?? "").trim())
    .filter((name) => name !== "");
}
