import type { CheckRun, CheckSpec, ReportBundle } from "@shakedownhq/schemas";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { Filter } from "../components/Filter.js";
import { Counts, CountsLegend, Problems, RateBar, WEAK } from "../components/ui.js";
import { type TaskRow, taskRows } from "../model/derive.js";
import { taskText } from "../model/filter.js";
import { NONE, percent } from "../model/format.js";
import { matchesFilter } from "../model/keys.js";
import { runsOfTask } from "../model/run.js";

/** Every task the check ran: its prompt, its checks, how often agents passed it. */
export function TasksPage({ bundle }: { bundle: ReportBundle }) {
  const rows = taskRows(bundle);
  const [query, setQuery] = useState("");
  const shown = rows.filter((row) => matchesFilter(query, ...taskText(row)));
  return (
    <div className="space-y-4">
      <Problems problems={bundle.problems} />
      {rows.length === 0 ? <p className="text-sm text-dim">No task ran.</p> : null}
      {rows.length > 1 ? (
        <Filter
          value={query}
          onChange={setQuery}
          shown={shown.length}
          total={rows.length}
          noun="tasks"
        />
      ) : null}
      {rows.length > 0 ? <CountsLegend /> : null}
      {shown.map((row) => (
        <TaskCard
          key={row.taskId}
          row={row}
          runs={runsOfTask(bundle, row.taskId)}
          checkId={bundle.checkId}
        />
      ))}
    </div>
  );
}

function TaskCard({ row, runs, checkId }: { row: TaskRow; runs: CheckRun[]; checkId: string }) {
  const manifest = row.task?.manifest;
  return (
    <article
      id={row.taskId}
      data-nav=""
      tabIndex={-1}
      className="scroll-mt-4 border border-line bg-panel target:border-accent"
    >
      <header className="flex flex-wrap items-baseline gap-x-4 gap-y-1 border-b border-line px-3 py-2">
        <h2 className="font-medium">{row.title}</h2>
        <span className="font-mono text-xs text-dim">{row.taskId}</span>
        {row.difficulty ? (
          <span className="border border-line px-1.5 font-mono text-xs text-dim">
            {row.difficulty}
          </span>
        ) : null}
        <span className="ml-auto whitespace-nowrap font-mono text-sm">
          <RateBar rate={row.passRate} width={80} />{" "}
          <span
            className={row.passRate !== null && row.passRate < WEAK ? "text-accent" : undefined}
          >
            {percent(row.passRate)}
          </span>{" "}
          <Counts {...row} />
        </span>
      </header>

      <div className="grid gap-4 p-3 lg:grid-cols-2">
        <div className="space-y-3">
          {row.task ? (
            <details open>
              <summary className="cursor-pointer font-mono text-xs uppercase tracking-wider text-dim">
                Prompt
              </summary>
              <pre className="mt-2 max-h-80 overflow-auto whitespace-pre-wrap break-words border border-line bg-bg p-2 font-mono text-xs">
                {row.task.prompt}
              </pre>
            </details>
          ) : (
            <p className="text-sm text-accent">
              This task's files couldn't be read; the numbers are from the check.
            </p>
          )}
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-0.5 font-mono text-xs">
            <dt className="text-dim">Docs pages read</dt>
            <dd>
              {row.docsPagesRead === null ? NONE : row.docsPagesRead.toFixed(1)} per run on average
            </dd>
            {row.passedWithoutDocs > 0 ? (
              <>
                <dt className="text-dim">Passed without docs</dt>
                <dd>
                  {row.passedWithoutDocs}: it may know this API, or worked it out from the API's
                  answers
                </dd>
              </>
            ) : null}
            {manifest ? (
              <>
                <dt className="text-dim">Limits</dt>
                <dd>
                  {manifest.timeoutSec}s, {manifest.maxSteps} steps
                </dd>
                <dt className="text-dim">Hosts allowed</dt>
                <dd>{manifest.hosts.length > 0 ? manifest.hosts.join(", ") : "docs site only"}</dd>
              </>
            ) : null}
            <dt className="text-dim">Score</dt>
            <dd>{row.score ?? NONE}</dd>
          </dl>
          {manifest && manifest.docsPages.length > 0 ? (
            <div>
              <h3 className="font-mono text-xs uppercase tracking-wider text-dim">Written from</h3>
              <ul className="mt-1 space-y-0.5 font-mono text-xs">
                {manifest.docsPages.map((url) => (
                  <li key={url} className="truncate">
                    <a
                      href={url}
                      target="_blank"
                      rel="noreferrer noopener"
                      className="hover:text-accent"
                    >
                      {url}
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>

        {manifest ? (
          <div className="space-y-3">
            <div>
              <h3 className="font-mono text-xs uppercase tracking-wider text-dim">
                Checks ({manifest.checks.length})
              </h3>
              <ul className="mt-1 divide-y divide-line">
                {manifest.checks.map((c) => (
                  <li key={c.id} className="py-1.5">
                    <p className="text-sm">{c.description}</p>
                    <p className="font-mono text-xs text-dim">
                      {c.id} · {checkDetail(c)}
                    </p>
                  </li>
                ))}
              </ul>
            </div>
            {manifest.rubric.length > 0 ? (
              <div>
                <h3 className="font-mono text-xs uppercase tracking-wider text-dim">
                  Judge's rubric
                </h3>
                <ul className="mt-1 list-disc space-y-0.5 pl-4 text-sm">
                  {manifest.rubric.map((r) => (
                    <li key={r.id}>{r.criterion}</li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
      {runs.length > 0 ? <Runs runs={runs} checkId={checkId} /> : null}
    </article>
  );
}

const RUN_MARKS: Record<CheckRun["status"], string> = {
  pass: "✓",
  fail: "✗",
  incomplete: "!",
  error: "?",
};

/** The task's runs, each linking to its Run detail page. */
function Runs({ runs, checkId }: { runs: CheckRun[]; checkId: string }) {
  return (
    <div className="border-t border-line px-3 py-2">
      <h3 className="font-mono text-xs uppercase tracking-wider text-dim">Runs ({runs.length})</h3>
      <table className="mt-1 w-full font-mono text-xs">
        <thead className="text-left text-dim">
          <tr>
            <th className="w-6 font-normal" aria-label="Status" />
            <th className="font-normal">Model</th>
            <th className="font-normal">Docs pages read</th>
            <th className="font-normal">Run</th>
          </tr>
        </thead>
        <tbody>
          {runs.map((r, i) => (
            <tr key={r.runId}>
              <td
                title={r.status}
                className={r.status === "pass" || r.status === "error" ? "text-dim" : "text-accent"}
              >
                {RUN_MARKS[r.status]}
              </td>
              <td>{r.model.id}</td>
              <td>{r.docsPagesRead}</td>
              <td>
                <Link
                  to="/checks/$checkId/runs/$runId"
                  params={{ checkId, runId: r.runId }}
                  {...(i === 0 ? { "data-nav-open": "" } : {})}
                  className="hover:text-accent"
                >
                  {r.runId}
                </Link>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** What a check looks at, in a line. */
export function checkDetail(check: CheckSpec): string {
  switch (check.type) {
    case "fileExists":
      return `file ${check.path} exists`;
    case "fileContains":
      return `${check.path} contains ${check.regex ? `/${check.pattern}/` : `"${check.pattern}"`}`;
    case "commandSucceeds":
      return `$ ${check.command} succeeds`;
    case "commandOutputMatches":
      return `$ ${check.command} prints /${check.pattern}/`;
    case "httpRequestMade":
      return `request to ${[check.method, check.host + (check.pathPattern ? ` /${check.pathPattern}/` : "")].filter(Boolean).join(" ")}${check.status ? ` answered ${check.status}` : ""}`;
    case "noHttpErrorsFrom":
      return `no HTTP errors from ${check.host}`;
  }
}
