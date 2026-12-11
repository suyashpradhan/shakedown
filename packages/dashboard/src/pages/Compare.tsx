import type { ReportBundle } from "@shakedownhq/schemas";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { Panel } from "../components/ui.js";
import {
  categoryPairs,
  differences,
  headline,
  modelPairs,
  type Pair,
  type TaskMatch,
  taskMatches,
} from "../model/compare.js";
import { duration, NONE, percent, site, usd, when } from "../model/format.js";
import { categoryLabel } from "../model/run.js";

// Two checks side by side (ADR 0054). Props only: a share page can compare two
// uploaded bundles the same way.

export function ComparePage({ a, b }: { a: ReportBundle; b: ReportBundle }) {
  const head = headline(a, b);
  const notes = differences(a, b);
  const tasks = taskMatches(a, b);
  const categories = categoryPairs(a, b);
  return (
    <div className="space-y-4">
      <div className="grid gap-2 font-mono text-xs sm:grid-cols-2">
        <CheckLabel side="A" bundle={a} />
        <CheckLabel side="B" bundle={b} />
      </div>

      {notes.length > 0 ? (
        <ul className="list-disc space-y-0.5 border border-line px-3 py-2 pl-7 text-sm text-dim">
          {notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      ) : null}

      <Panel title="At a glance">
        <Table head={["", "A", "B", "Change"]}>
          <Row
            label="Shakedown Score"
            pair={head.score}
            show={(n) => String(n)}
            change={points}
            better="up"
          />
          <Row
            label="Pass rate"
            pair={head.passRate}
            show={percent}
            change={(n) => points(n * 100)}
            better="up"
          />
          <Row label="Runs" pair={head.runs} show={String} change={signed} />
          <Row
            label="Docs pages read per run"
            pair={head.docsPagesRead}
            show={(n) => n.toFixed(1)}
            change={(n) => signed(Number(n.toFixed(1)))}
          />
          <Row
            label="Passed without docs"
            pair={head.passedWithoutDocs}
            show={String}
            change={signed}
          />
          <Row
            label="Cost"
            pair={head.costUsd}
            show={usd}
            change={(n) => (n < 0 ? `−${usd(-n)}` : `+${usd(n)}`)}
          />
          <Row
            label="Took"
            pair={head.durationMs}
            show={duration}
            change={(n) => (n < 0 ? `−${duration(-n)}` : `+${duration(n)}`)}
          />
        </Table>
      </Panel>

      <Panel title="By model">
        <Table head={["Model", "A", "B", "Change"]}>
          {modelPairs(a, b).map((m) => (
            <Row
              key={m.model}
              label={m.model}
              pair={m.passRate}
              show={percent}
              change={(n) => points(n * 100)}
              better="up"
              missing={(side) => (m.runs[side] === 0 ? "not run" : NONE)}
            />
          ))}
        </Table>
      </Panel>

      <Panel title="By task">
        <Tasks matches={tasks} a={a} b={b} />
      </Panel>

      <Panel title="Runs by cause">
        {categories.length === 0 ? (
          <p className="text-sm text-dim">
            {a.analysis === null || b.analysis === null
              ? "Shown once both checks are analysed."
              : "No finding in either check."}
          </p>
        ) : (
          <>
            <p className="mb-2 text-sm text-dim">
              Runs each cause explains, counted once: runs that failed, and runs that passed only
              after wrong requests.
            </p>
            <Table head={["Cause", "A", "B", "Change"]}>
              {categories.map((c) => (
                <Row
                  key={c.category}
                  label={categoryLabel(c.category)}
                  pair={{ a: c.runs.a, b: c.runs.b, change: c.runs.b - c.runs.a }}
                  show={String}
                  change={signed}
                  better="down"
                />
              ))}
            </Table>
          </>
        )}
      </Panel>
    </div>
  );
}

function CheckLabel({ side, bundle }: { side: "A" | "B"; bundle: ReportBundle }) {
  return (
    <p className="truncate">
      <span className="text-accent">{side}</span>{" "}
      <Link
        to="/checks/$checkId"
        params={{ checkId: bundle.checkId }}
        className="hover:text-accent"
      >
        {site(bundle.check.startUrl)}
      </Link>{" "}
      <span className="text-dim">
        {when(bundle.check.startedAt)} · {bundle.check.models.map((m) => m.id).join(", ")}
      </span>
    </p>
  );
}

function Tasks({ matches, a, b }: { matches: TaskMatch[]; a: ReportBundle; b: ReportBundle }) {
  const same = matches.filter((m): m is Extract<TaskMatch, { kind: "same" }> => m.kind === "same");
  const changed = matches.filter((m) => m.kind === "changed");
  const onlyA = matches.filter((m) => m.kind === "only_a");
  const onlyB = matches.filter((m) => m.kind === "only_b");
  return (
    <div className="space-y-3">
      {same.length > 0 ? (
        <Table head={["The same task in both", "A", "B", "Change"]}>
          {same.map((m) => (
            <Row
              key={m.taskId}
              label={<TaskLink bundle={b} taskId={m.taskId} title={m.title} />}
              pair={m.passRate}
              show={percent}
              change={(n) => points(n * 100)}
              better="up"
            />
          ))}
        </Table>
      ) : (
        <p className="text-sm text-dim">
          The checks have no task in common, so tasks can't be compared one by one.
        </p>
      )}
      {changed.length > 0 ? (
        <TaskList
          title="Same id, but the prompt, checks or limits changed: not compared"
          items={changed}
          bundle={b}
        />
      ) : null}
      {onlyA.length > 0 ? <TaskList title="Only in A" items={onlyA} bundle={a} /> : null}
      {onlyB.length > 0 ? <TaskList title="Only in B" items={onlyB} bundle={b} /> : null}
    </div>
  );
}

function TaskList({
  title,
  items,
  bundle,
}: {
  title: string;
  items: TaskMatch[];
  bundle: ReportBundle;
}) {
  return (
    <div>
      <h3 className="font-mono text-xs uppercase tracking-wider text-dim">{title}</h3>
      <ul className="mt-1 space-y-0.5 text-sm">
        {items.map((m) => (
          <li key={m.taskId}>
            <TaskLink bundle={bundle} taskId={m.taskId} title={m.title} />{" "}
            <span className="font-mono text-xs text-dim">
              {m.kind === "changed" || m.kind === "same"
                ? `${percent(m.passRate.a)} in A, ${percent(m.passRate.b)} in B`
                : percent(m.passRate)}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function TaskLink({
  bundle,
  taskId,
  title,
}: {
  bundle: ReportBundle;
  taskId: string;
  title: string;
}) {
  return (
    <Link
      to="/checks/$checkId/tasks"
      params={{ checkId: bundle.checkId }}
      hash={taskId}
      className="hover:text-accent"
    >
      {title}
    </Link>
  );
}

function Table({ head, children }: { head: string[]; children: ReactNode }) {
  return (
    <table className="w-full text-sm">
      <thead className="text-left font-mono text-xs text-dim">
        <tr>
          {head.map((h, i) => (
            <th key={h || i} className={`pb-1 font-normal ${i > 0 ? "w-24 text-right" : ""}`}>
              {h}
            </th>
          ))}
        </tr>
      </thead>
      <tbody className="divide-y divide-line">{children}</tbody>
    </table>
  );
}

function Row(props: {
  label: ReactNode;
  pair: Pair;
  show: (n: number) => string;
  change: (n: number) => string;
  /** Which way is better, if either; a change the wrong way is red. */
  better?: "up" | "down";
  missing?: (side: "a" | "b") => string;
}) {
  const { pair } = props;
  const value = (side: "a" | "b") => {
    const n = pair[side];
    return n === null ? (props.missing?.(side) ?? NONE) : props.show(n);
  };
  const worse =
    pair.change !== null &&
    ((props.better === "up" && pair.change < 0) || (props.better === "down" && pair.change > 0));
  return (
    <tr>
      <td className="py-1">{props.label}</td>
      <td className="py-1 text-right font-mono">{value("a")}</td>
      <td className="py-1 text-right font-mono">{value("b")}</td>
      <td className={`py-1 text-right font-mono ${worse ? "text-accent" : "text-dim"}`}>
        {pair.change === null ? NONE : props.change(pair.change)}
      </td>
    </tr>
  );
}

/** A change in points: "+33 pts", "−5 pts", "0". */
function points(n: number): string {
  const r = Math.round(n);
  return r === 0 ? "0" : `${r > 0 ? "+" : "−"}${Math.abs(r)} pts`;
}

function signed(n: number): string {
  return n === 0 ? "0" : `${n > 0 ? "+" : "−"}${Math.abs(n)}`;
}
