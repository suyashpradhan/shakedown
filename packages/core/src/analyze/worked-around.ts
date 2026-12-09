import type { HttpExchange, TrajectoryStep } from "@shakedownhq/schemas";
import { docsPageOf } from "../check-session/docs-reads.js";

// Passes that worked around wrong docs (ADR 0078). When the docs disagree with
// a library's code, a careful agent reads the installed source, says so, and
// follows the code. The pass rate can't show that; the transcript can. A run
// is flagged when it has, in this order:
//   1. a docs page read,
//   2. a read of installed package source (or an unpacked package archive),
//   3. after that read, the agent saying the docs and the code differ.
// Deterministic, so the same run always gets the same answer.

/** What a flagged run shows: the agent's words, what it read, and the likely wrong page. */
export interface WorkedAround {
  /** The agent's sentence saying the docs and the code differ. */
  quote: string;
  /** The installed package path, or package archive, it read, as the command named it. */
  sourceFile: string;
  /** The docs page (path) the quote most likely means. Absent if no page body matched and none was read. */
  page?: string;
  /** The trajectory index of the statement. */
  stepIndex: number;
  /** The start of what the source read printed, for the fixer: what the code really says. */
  sourceExcerpt?: string;
}

/** How much of the source read's output is kept. */
export const SOURCE_EXCERPT_CHARS = 1500;

export interface WorkedAroundInput {
  trajectory: readonly TrajectoryStep[];
  http: readonly HttpExchange[];
  docsUrl: string;
}

/** Installed package source: npm (not `.bin`), PyPI, and Go's module cache. */
const PACKAGE_SOURCE =
  /(?:node_modules\/(?!\.bin\b)(?:@[\w.-]+\/)?[\w.-]+(?:\/[^\s'"|;&)]*)?|site-packages\/[^\s'"|;&)]+|\/go\/pkg\/mod\/[^\s'"|;&)]+)/;
/** Unpacking a package archive to look inside: npm's `.tgz`, a wheel. */
const PACKAGE_ARCHIVE =
  /\btar\s+-?[A-Za-z]*x[A-Za-z]*\b[^;&|]*?([^\s'"]+\.(?:tgz|tar\.gz))|\bunzip\b[^;&|]*?([^\s'"]+\.whl)/;
/** A command that reads files, as opposed to installing or deleting them. */
const READS =
  /(?:^|[\s;&|(])(?:cat|sed|head|tail|grep|rg|less|more|find|ls|tree|awk|node\s+-[ep]|python3?\s+-c)\b/;
/** File tools that read, by name. */
const READ_TOOL = /^(?:read|read_file|view|open|cat|str_replace_editor|text_editor)$/i;

/** Words that say the docs and the code differ, near a word for the docs. */
const DOCS = String.raw`\b(?:docs?|documentation|readme)\b`;
const DIFFER = String.raw`\b(?:disagrees?|differs?|different from|mismatch(?:es)?|contradicts?|out of date|outdated|stale|inconsistent)\b`;
const SAYS_DIFFER = new RegExp(`${DOCS}[^.\\n]{0,120}${DIFFER}|${DIFFER}[^.\\n]{0,80}${DOCS}`, "i");

/**
 * The run's workaround, or undefined when it doesn't have all three, in order.
 * The statement must come after the source read: an agent guessing that the
 * docs are wrong before it has looked ("the endpoint may be out of date") is
 * not evidence they are.
 */
export function workedAround(input: WorkedAroundInput): WorkedAround | undefined {
  const source = firstSourceRead(input.trajectory);
  if (source === undefined) return undefined;

  if (docsReadsBefore(input.http, input.docsUrl, source.at).length === 0) return undefined;

  for (const step of input.trajectory) {
    if (step.index <= source.index) continue;
    const text =
      step.kind === "reasoning" || (step.kind === "message" && step.role === "assistant")
        ? step.text
        : undefined;
    if (text === undefined) continue;
    const match = SAYS_DIFFER.exec(text);
    if (match === null) continue;
    const quote = sentenceAround(text, match.index, match[0].length);
    // The sentence often only announces it ("differs in one way"); the names follow.
    // Any page read before the statement can be the one it means, even one read after the source.
    const page = likelyPage(
      text.slice(match.index, match.index + 600),
      docsReadsBefore(input.http, input.docsUrl, step.at),
    );
    const excerpt = sourceOutput(input.trajectory, source);
    return {
      quote,
      sourceFile: source.file,
      ...(page === undefined ? {} : { page }),
      stepIndex: step.index,
      ...(excerpt === undefined ? {} : { sourceExcerpt: excerpt }),
    };
  }
  return undefined;
}

interface SourceRead {
  index: number;
  at: string;
  file: string;
  /** For a file tool: the call whose result holds what it read. */
  callId?: string;
}

/** What the source read printed, cut to `SOURCE_EXCERPT_CHARS`. */
function sourceOutput(
  trajectory: readonly TrajectoryStep[],
  source: SourceRead,
): string | undefined {
  const step = trajectory.find((s) => s.index === source.index);
  let text: string | undefined;
  if (step?.kind === "shell") text = step.output?.text;
  else if (source.callId !== undefined) {
    const result = trajectory.find((s) => s.kind === "tool_result" && s.callId === source.callId);
    if (result?.kind === "tool_result") text = result.output.text;
  }
  if (text === undefined || text.trim() === "") return undefined;
  return text.length <= SOURCE_EXCERPT_CHARS ? text : `${text.slice(0, SOURCE_EXCERPT_CHARS - 1)}…`;
}

function firstSourceRead(trajectory: readonly TrajectoryStep[]): SourceRead | undefined {
  for (const step of trajectory) {
    if (step.kind === "shell") {
      const file = PACKAGE_SOURCE.exec(step.command)?.[0];
      if (file !== undefined && READS.test(step.command)) {
        return { index: step.index, at: step.at, file };
      }
      const archive = PACKAGE_ARCHIVE.exec(step.command);
      const unpacked = archive?.[1] ?? archive?.[2];
      if (unpacked !== undefined) return { index: step.index, at: step.at, file: unpacked };
    } else if (step.kind === "tool_call" && READ_TOOL.test(step.tool)) {
      const file = PACKAGE_SOURCE.exec(JSON.stringify(step.input ?? ""))?.[0];
      if (file !== undefined) return { index: step.index, at: step.at, file, callId: step.callId };
    }
  }
  return undefined;
}

interface PageRead {
  page: string;
  text: string;
}

/** Docs pages read before `at`, oldest first, each with what it said. */
function docsReadsBefore(http: readonly HttpExchange[], docsUrl: string, at: string): PageRead[] {
  return http
    .filter((e) => e.startedAt < at)
    .sort((a, b) => a.startedAt.localeCompare(b.startedAt))
    .flatMap((e) => {
      const page = docsPageOf(e, docsUrl);
      return page === undefined ? [] : [{ page, text: e.response?.body?.text ?? "" }];
    });
}

/**
 * The page the agent means: the one whose text has the most of the names it
 * used from its statement on (backticked, or code-shaped), plus one for each
 * name in its path (`Badge` on `/badge.html`), latest first on a tie. With no names, or
 * none on any page, the last page read.
 */
function likelyPage(said: string, reads: readonly PageRead[]): string | undefined {
  const names = codeNames(said);
  let best: { page: string; score: number } | undefined;
  for (const read of [...reads].reverse()) {
    const path = read.page.toLowerCase();
    const score =
      names.filter((n) => read.text.includes(n)).length +
      names.filter((n) => n.length > 2 && path.includes(n.toLowerCase())).length;
    if (score > 0 && (best === undefined || score > best.score)) best = { page: read.page, score };
  }
  return best?.page ?? reads.at(-1)?.page;
}

/** The code names in a text: backticked ones, or else code-shaped words (`showZero`, `data-tone`). */
export function codeNames(quote: string): string[] {
  const ticked = [...quote.matchAll(/`([^`\s]{2,60})`/g)].map((m) => m[1] as string);
  if (ticked.length > 0) return [...new Set(ticked)];
  return [
    ...new Set([...quote.matchAll(/\b[A-Za-z][\w-]*[a-z0-9][A-Z_-][\w-]*\b/g)].map((m) => m[0])),
  ];
}

/** How long a quote may be. */
const QUOTE_CHARS = 300;

/**
 * The sentence holding [start, start+length), at most 300 characters. A
 * sentence that names no code often only announces it ("Two things differ
 * from the docs:"): then the sentences after it are added, one at a time,
 * until one names some, if that fits in 300 characters.
 */
function sentenceAround(text: string, start: number, length: number): string {
  const before = text.slice(0, start);
  const from = Math.max(before.lastIndexOf(". "), before.lastIndexOf("\n")) + 1;
  let to = sentenceEnd(text, start + length);
  const sentence = text.slice(from, to).trim();
  if (sentence.length > QUOTE_CHARS) return `${sentence.slice(0, QUOTE_CHARS - 1)}…`;
  let longer = sentence;
  while (codeNames(longer).length === 0 && to < text.length) {
    to = sentenceEnd(text, to);
    longer = text
      .slice(from, to)
      .replace(/\s*\n+\s*/g, " ")
      .trim();
    if (longer.length > QUOTE_CHARS) return sentence;
  }
  return codeNames(longer).length > 0 ? longer : sentence;
}

/** Just past the end of the sentence (or line) that is under way at `at`. */
function sentenceEnd(text: string, at: number): number {
  const rest = text.slice(at);
  const stop = rest.search(/\.(\s|$)|\n/);
  // Always at least one character on, so a caller looping over sentences moves.
  return stop === -1 ? text.length : at + stop + 1;
}
