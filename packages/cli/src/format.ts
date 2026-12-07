import { styleText } from "node:util";
import type { VerdictStatus } from "@shakedownhq/core";

export type Style = Parameters<typeof styleText>[0];

/** Colors `text` only when `color` is on: never in pipes, files or with NO_COLOR. */
export function painter(color: boolean): (style: Style, text: string) => string {
  return (style, text) => (color ? styleText(style, text, { validateStream: false }) : text);
}

/** One mark per verdict, as run lines and the live view show it. */
export const VERDICT_MARKS: Record<VerdictStatus, { mark: string; style: Style }> = {
  pass: { mark: "✓", style: "green" },
  fail: { mark: "✗", style: "red" },
  incomplete: { mark: "!", style: "yellow" },
  error: { mark: "?", style: "magenta" },
};

/** `4s`, `3m 05s`, `1h 02m`. */
export function duration(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, "0")}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
}

/** `1 page`, `2 pages`: a count with its noun, plural with an s. */
export function plural(n: number, noun: string): string {
  return `${n} ${n === 1 ? noun : `${noun}s`}`;
}
