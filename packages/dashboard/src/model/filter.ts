import type { Finding, FixRecord, ReportBundle } from "@shakedown-dev/schemas";
import type { TaskRow } from "./derive.js";
import { findingOf } from "./findings.js";
import { categoryLabel } from "./run.js";

// What each page's filter searches (ADR 0054): the words a reader would look
// for, not every field. matchesFilter (keys.ts) does the matching.

/** What the filter searches in a task. */
export function taskText(row: TaskRow): string[] {
  return [
    row.title,
    row.taskId,
    row.task?.prompt ?? "",
    ...(row.task?.manifest.checks.map((c) => c.description) ?? []),
  ];
}

/** What the filter searches in a finding. */
export function findingText(f: Finding): string[] {
  return [
    f.title,
    f.id,
    categoryLabel(f.category),
    ...f.tasks.map((t) => t.taskId),
    ...f.runs.flatMap((r) => [r.runId, r.rootCause]),
  ];
}

/** What the filter searches in a fix. */
export function fixText(bundle: ReportBundle, fix: FixRecord): string[] {
  const finding = findingOf(bundle, fix.findingId);
  return [
    fix.findingId,
    finding?.title ?? "",
    ...(fix.status === "proposed"
      ? [fix.summary, fix.rationale]
      : [fix.status === "rejected" ? "" : fix.reason]),
  ];
}
