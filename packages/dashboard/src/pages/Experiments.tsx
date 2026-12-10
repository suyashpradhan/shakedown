import type { ArmTally, ExperimentRecord, FixKind, ReportBundle } from "@shakedownhq/schemas";
import { Link } from "@tanstack/react-router";
import { Command, LocalOnly, Panel, Problems, RateBar } from "../components/ui.js";
import { liftText } from "../model/findings.js";
import { duration, percent, usd } from "../model/format.js";

// Each fix measured (ADR 0053): its tasks run without the fix and with it, the
// pass rates side by side, the lift with its 95% interval, and whether it holds.

type Measured = Extract<ExperimentRecord, { status: "measured" }>;

/** What "reached" means for each kind of fix (ADR 0042). */
const REACHED_WORDS: Record<FixKind, string> = {
  docs_patch: "fetched the patched page",
  agents_file: "were sent the AGENTS.md",
  error_message: "met the error",
};

export function ExperimentsPage({ bundle }: { bundle: ReportBundle }) {
  const records = bundle.experiments?.experiments ?? [];
  const proposed = bundle.fixes?.fixes.filter((f) => f.status === "proposed") ?? [];
  return (
    <div className="space-y-4">
      <Problems problems={bundle.problems} />
      {records.length === 0 ? (
        <Panel title="Experiments">
          <p className="text-sm text-dim">
            {proposed.length === 0 ? (
              "No fix to measure yet."
            ) : (
              <>
                No fix measured yet.
                <LocalOnly>
                  {" "}
                  To measure them, run{" "}
                  <Command>{`shakedown verify --check ${bundle.checkId}`}</Command>
                </LocalOnly>
              </>
            )}
          </p>
        </Panel>
      ) : (
        records.map((record) => (
          <ExperimentCard key={record.fixId} bundle={bundle} record={record} />
        ))
      )}
    </div>
  );
}

function ExperimentCard({ bundle, record }: { bundle: ReportBundle; record: ExperimentRecord }) {
  const fix = bundle.fixes?.fixes.find((f) => f.status === "proposed" && f.id === record.fixId);
  const title = fix?.status === "proposed" ? fix.summary : record.fixId;
  const outdated = bundle.outdatedExperiments.includes(record.fixId);
  return (
    <article
      id={record.fixId}
      data-nav=""
      tabIndex={-1}
      className="scroll-mt-4 border border-line bg-panel target:border-accent"
    >
      <header className="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-b border-line px-3 py-2">
        <h2 className="font-medium">
          <Link
            to="/checks/$checkId/fixes"
            params={{ checkId: bundle.checkId }}
            hash={record.fixId}
            data-nav-open=""
            className="hover:text-accent"
          >
            {title}
          </Link>
        </h2>
        {record.status === "measured" ? <Outcome record={record} /> : null}
      </header>
      <div className="space-y-3 p-3">
        {outdated ? (
          <p role="alert" className="border border-accent/60 bg-accent/10 px-2 py-1 text-sm">
            This measured an earlier version of the fix, or a fix that's no longer in fixes.json.
            <LocalOnly>
              {" "}
              To measure the fix as it is now, run{" "}
              <Command>{`shakedown verify ${record.fixId} --check ${bundle.checkId}`}</Command>
            </LocalOnly>
          </p>
        ) : null}
        {record.status === "measured" ? (
          <MeasuredBody bundle={bundle} record={record} />
        ) : (
          <p className="text-sm text-dim">
            {record.status === "not_verifiable" ? "Can't be measured: " : "Not run: "}
            {record.reason}
          </p>
        )}
      </div>
    </article>
  );
}

function Outcome({ record }: { record: Measured }) {
  const words = {
    improved: "Improved: the lift holds",
    worse: "Worse: the fix hurt",
    inconclusive: "Inconclusive: could be chance",
  } as const;
  return (
    <span
      className={`border px-1.5 font-mono text-xs ${
        record.outcome === "worse"
          ? "border-accent text-accent"
          : record.outcome === "improved"
            ? "border-fg"
            : "border-line text-dim"
      }`}
    >
      {words[record.outcome]}
    </span>
  );
}

function MeasuredBody({ bundle, record }: { bundle: ReportBundle; record: Measured }) {
  const titles = new Map(bundle.check.tasks.map((t) => [t.taskId, t.title]));
  return (
    <>
      <div className="grid gap-3 sm:grid-cols-3">
        <Arm label="Without the fix" tally={record.baseline} measure={record.measure} />
        <Arm label="With the fix" tally={record.fix} measure={record.measure} />
        <div>
          <p className="font-mono text-xs text-dim">Lift</p>
          <p className="font-mono text-lg">{record.lift ? liftText(record.lift) : "—"}</p>
        </div>
      </div>
      <p className="text-sm text-dim">
        Measured on the tasks the fix was written from, so it's an optimistic estimate of how the
        fix helps other tasks.
      </p>

      <table className="w-full font-mono text-xs">
        <thead className="text-left text-dim">
          <tr>
            <th className="font-normal">Task</th>
            <th className="font-normal">Without</th>
            <th className="font-normal">With</th>
          </tr>
        </thead>
        <tbody>
          {record.tasks.map((t) => (
            <tr key={t.taskId}>
              <td>
                <Link
                  to="/checks/$checkId/tasks"
                  params={{ checkId: bundle.checkId }}
                  hash={t.taskId}
                  className="hover:text-accent"
                >
                  {titles.get(t.taskId) ?? t.taskId}
                </Link>
              </td>
              <td>{tallyText(t.baseline)}</td>
              <td>{tallyText(t.fix)}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-0.5 font-mono text-xs">
        <dt className="text-dim">Met the fix</dt>
        <dd>
          {record.baseline.reached} of {record.baseline.counted} runs without it,{" "}
          {record.fix.reached} of {record.fix.counted} with it {REACHED_WORDS[record.kind]}
        </dd>
        <dt className="text-dim">Models</dt>
        <dd>{record.models.map((m) => m.id).join(", ")}</dd>
        <dt className="text-dim">Repeats</dt>
        <dd>{record.repeats} per task, model and side</dd>
        <dt className="text-dim">Cost</dt>
        <dd>
          {usd(record.costUsd)},{" "}
          {duration(Date.parse(record.endedAt) - Date.parse(record.startedAt))}
        </dd>
        {record.stopReason ? (
          <>
            <dt className="text-dim">Stopped early</dt>
            <dd className="text-accent">{record.stopReason}</dd>
          </>
        ) : null}
      </dl>

      <div className="grid gap-3 md:grid-cols-2">
        <Runs
          label="Runs without the fix"
          runIds={record.baseline.runIds}
          checkId={bundle.checkId}
        />
        <Runs label="Runs with the fix" runIds={record.fix.runIds} checkId={bundle.checkId} />
      </div>
    </>
  );
}

function tallyText(t: ArmTally): string {
  return `${t.passed} / ${t.counted} (${percent(t.counted > 0 ? t.passed / t.counted : null)})${
    t.errors > 0 ? `, ${t.errors} errors left out` : ""
  }`;
}

function Arm({
  label,
  tally,
  measure,
}: {
  label: string;
  tally: ArmTally;
  measure?: "pass" | "pass_without_workaround" | "pass_without_recovered_error" | undefined;
}) {
  const rate = tally.counted > 0 ? tally.passed / tally.counted : null;
  return (
    <div>
      <p className="font-mono text-xs text-dim">{label}</p>
      <p className="font-mono text-lg">
        {tally.passed} / {tally.counted}{" "}
        <span className="text-sm text-dim">
          {measure === "pass_without_workaround"
            ? "passed without working around the docs"
            : measure === "pass_without_recovered_error"
              ? "passed without hitting the API's error first"
              : "passed"}
        </span>
      </p>
      <RateBar rate={rate} />
      {tally.errors > 0 ? (
        <p className="font-mono text-xs text-dim">{tally.errors} infrastructure errors left out</p>
      ) : null}
    </div>
  );
}

function Runs({ label, runIds, checkId }: { label: string; runIds: string[]; checkId: string }) {
  return (
    <details>
      <summary className="cursor-pointer font-mono text-xs text-dim">
        {label} ({runIds.length})
      </summary>
      <ul className="mt-1 space-y-0.5 font-mono text-xs">
        {runIds.map((runId) => (
          <li key={runId} className="truncate">
            <Link
              to="/checks/$checkId/runs/$runId"
              params={{ checkId, runId }}
              className="hover:text-accent"
            >
              {runId}
            </Link>
          </li>
        ))}
      </ul>
    </details>
  );
}
