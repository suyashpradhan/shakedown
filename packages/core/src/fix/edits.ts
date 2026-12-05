import type { DocsEdit } from "@shakedown-dev/schemas";
import { createTwoFilesPatch } from "diff";
import { unfence } from "../fence.js";

// Docs patches as anchored edits (ADR 0041). The model quotes text from the
// page and says what to put in its place or after it. Code finds each quote,
// insists it occurs exactly once, and builds the patched page. A quote that
// isn't there, or is there twice, is a problem the model is told about, never
// a guess about where it meant.

export interface AppliedEdits {
  /** The patched page, when every edit applied. */
  text?: string;
  /** The edits as applied: quotes as they appear on the page. */
  edits: DocsEdit[];
  problems: string[];
}

/** Every start index of `needle` in `haystack`. */
function occurrences(haystack: string, needle: string): number[] {
  const found: number[] = [];
  for (let i = haystack.indexOf(needle); i !== -1; i = haystack.indexOf(needle, i + 1)) {
    found.push(i);
  }
  return found;
}

/**
 * Applies `edits` to `page`. Each quote must occur exactly once (as written,
 * or with the prompt's fence escaping undone); edits may not overlap, and the
 * page must change.
 */
export function applyEdits(page: string, edits: readonly DocsEdit[]): AppliedEdits {
  const problems: string[] = [];
  const located: Array<{ start: number; end: number; edit: DocsEdit; index: number }> = [];
  edits.forEach((edit, i) => {
    const n = `edit ${i + 1}`;
    if (edit.quote.trim() === "") {
      problems.push(`${n}: the quote is empty`);
      return;
    }
    if (edit.op === "insert_after" && edit.text.trim() === "") {
      problems.push(`${n}: it inserts nothing`);
      return;
    }
    if (edit.op === "replace" && edit.text === edit.quote) {
      problems.push(`${n}: it replaces the quote with itself`);
      return;
    }
    let quote = edit.quote;
    let at = occurrences(page, quote);
    if (at.length === 0 && unfence(quote) !== quote) {
      quote = unfence(quote);
      at = occurrences(page, quote);
    }
    if (at.length === 0) {
      problems.push(
        `${n}: the quote isn't on the page; copy it exactly, character for character: "${preview(edit.quote)}"`,
      );
      return;
    }
    if (at.length > 1) {
      problems.push(
        `${n}: the quote occurs ${at.length} times on the page; quote more of the text around it so it occurs once: "${preview(edit.quote)}"`,
      );
      return;
    }
    const start = at[0] as number;
    located.push({ start, end: start + quote.length, edit: { ...edit, quote }, index: i });
  });

  const sorted = [...located].sort((a, b) => a.start - b.start);
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1];
    const cur = sorted[i];
    if (prev !== undefined && cur !== undefined && cur.start < prev.end) {
      problems.push(
        `edits ${prev.index + 1} and ${cur.index + 1} quote overlapping text; merge them into one edit`,
      );
    }
  }
  const applied = located.map((l) => l.edit);
  if (problems.length > 0) return { edits: applied, problems };

  let text = page;
  for (const { start, end, edit } of [...sorted].reverse()) {
    const replacement = edit.op === "replace" ? edit.text : `${edit.quote}${edit.text}`;
    text = text.slice(0, start) + replacement + text.slice(end);
  }
  if (text === page) return { edits: applied, problems: ["the edits don't change the page"] };
  return { text, edits: applied, problems: [] };
}

/** The text a fix adds: what replaces or follows each quote. */
export function addedText(edits: readonly DocsEdit[]): string {
  return edits.map((e) => e.text).join("\n");
}

function words(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

/**
 * The first run of `length` words that `text` shares with `source`, if any.
 * Used to catch a fix that copies the task's prompt: a fix should describe the
 * product for anyone, not answer this task.
 */
export function sharedPhrase(text: string, source: string, length = 8): string | undefined {
  const src = words(source);
  if (src.length < length) return undefined;
  const grams = new Set<string>();
  for (let i = 0; i + length <= src.length; i++) grams.add(src.slice(i, i + length).join(" "));
  const own = words(text);
  for (let i = 0; i + length <= own.length; i++) {
    const gram = own.slice(i, i + length).join(" ");
    if (grams.has(gram)) return gram;
  }
  return undefined;
}

/**
 * The task-specific values in a task's prompt: identifiers (a digit with `:`,
 * `.` or `_`, like `NSR:StopPlace:59872` or `59.911`, or a run of 5 or more
 * digits) and file names (`trip.mjs`). URLs are left out: where the docs and
 * API are is the point of a fix, not an answer.
 */
export function taskValues(prompt: string): string[] {
  const found = new Set<string>();
  for (const raw of prompt.match(/[^\s`'"()<>[\]{},;]+/g) ?? []) {
    const token = raw.replace(/[.:!?]+$/, "");
    if (token.includes("/")) continue;
    const identifier = /\d/.test(token) && (/[:._]/.test(token) || /\d{5,}/.test(token));
    const fileName = /^[a-z][\w-]*\.(?:mjs|cjs|js|ts|py|json|csv|txt)$/.test(token);
    if (identifier || fileName) found.add(token);
  }
  return [...found];
}

/**
 * The task-specific values of `prompt` that `text` contains, whole: a fix that
 * uses the task's own ids or file names is fitted to the task it will be
 * re-run on, even when the docs use the same values.
 */
export function sharedTaskValues(text: string, prompt: string): string[] {
  return taskValues(prompt).filter((value) => {
    const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(?<![\\w:.])${escaped}(?![\\w:])`).test(text);
  });
}

/** A unified diff of a page's markdown, as read and as patched. */
export function docsDiff(url: string, before: string, after: string): string {
  return createTwoFilesPatch(url, url, before, after, "as read", "patched", { context: 3 });
}

function preview(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > 80 ? `${flat.slice(0, 80)}…` : flat;
}
