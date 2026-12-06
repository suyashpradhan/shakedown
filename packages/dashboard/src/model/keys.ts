// The dashboard's keyboard shortcuts (ADR 0054), as a pure function from a key
// press to what it does, so the mapping is tested without a browser.

export type KeyAction =
  | { kind: "next" | "previous" | "open" | "filter" | "help" | "close" }
  | { kind: "tab"; index: number };

export interface KeyPress {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  /** The element the key was pressed in: its tag name, upper case, as the DOM gives it. */
  targetTag: string;
  targetEditable: boolean;
}

/** The check's tabs, in the order 1 to 5 open them. */
export const TABS = [
  { path: "/checks/$checkId", label: "Overview" },
  { path: "/checks/$checkId/tasks", label: "Tasks" },
  { path: "/checks/$checkId/findings", label: "Findings" },
  { path: "/checks/$checkId/fixes", label: "Fixes" },
  { path: "/checks/$checkId/experiments", label: "Experiments" },
] as const;

/** What each key does, for the `?` overlay. */
export const SHORTCUTS: ReadonlyArray<readonly [keys: string, does: string]> = [
  ["j / k", "Next / previous item"],
  ["Enter", "Open the selected item's link"],
  ["/", "Filter this page's list"],
  ["1–5", "Overview, Tasks, Findings, Fixes, Experiments"],
  ["?", "Show or hide these shortcuts"],
  ["Esc", "Close this, or clear the filter"],
];

const TYPING = new Set(["INPUT", "TEXTAREA", "SELECT"]);

/**
 * What a key press does, or null to leave it to the browser: anything typed
 * into a field, anything with Ctrl, Cmd or Alt (the browser's own shortcuts),
 * and Enter on a link or button, which already does the right thing.
 */
export function keyAction(press: KeyPress): KeyAction | null {
  if (press.ctrlKey || press.metaKey || press.altKey) return null;
  if (TYPING.has(press.targetTag) || press.targetEditable) return null;
  switch (press.key) {
    case "j":
      return { kind: "next" };
    case "k":
      return { kind: "previous" };
    case "Enter":
      return press.targetTag === "A" || press.targetTag === "BUTTON" ? null : { kind: "open" };
    case "/":
      return { kind: "filter" };
    case "?":
      return { kind: "help" };
    case "Escape":
      return { kind: "close" };
  }
  const digit = /^[1-5]$/.exec(press.key);
  return digit ? { kind: "tab", index: Number(press.key) - 1 } : null;
}

/** Whether an item's text has every word of the filter, ignoring case. */
export function matchesFilter(query: string, ...texts: ReadonlyArray<string | undefined>): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const haystack = texts.join("\n").toLowerCase();
  return words.every((w) => haystack.includes(w));
}
