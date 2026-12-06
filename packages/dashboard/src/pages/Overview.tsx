import type { ReportBundle, ReportListing } from "@shakedown-dev/schemas";
import { Link } from "@tanstack/react-router";
import { Trend } from "../components/Trend.js";
import { Command, Counts, Panel, Problems, RateBar, WEAK } from "../components/ui.js";
import { checkDurationMs, costLines, modelRows, siteTrend, taskRows } from "../model/derive.js";
import { duration, NONE, percent, site, usd, when } from "../model/format.js";

/**
 * One check at a glance: the score, pass rate by task and by model, the trend
 * across checks of the same site, and what it cost. `listing` is every check
 * known, for the trend; a share page without it simply shows no trend.
 */
export function OverviewPage({
  bundle,
  listing,
}: {
  bundle: ReportBundle;
  listing?: readonly ReportListing[];
}) {
  const { check } = bundle;
  const tasks = taskRows(bundle);
  const models = modelRows(bundle);
  const costs = costLines(check);

  return (
    <div className="space-y-4">
      <Problems problems={bundle.problems} />

      <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
        <Panel title="Shakedown Score">
          <Score bundle={bundle} />
        </Panel>
        <Panel title="Trend">
          {listing ? (
            <Trend points={siteTrend(listing, bundle)} currentId={bundle.checkId} />
          ) : (
            <p className="text-sm text-dim">Not available for a single shared check.</p>
          )}
        </Panel>
      </div>

      <Panel title="Pass rate by task">
        {tasks.length === 0 ? (
          <p className="text-sm text-dim">No task ran.</p>
        ) : (
          <table className="w-full text-sm">
            <thead className="text-left font-mono text-xs text-dim">
              <tr>
                <th className="pb-1 font-normal">Task</th>
                <th className="pb-1 font-normal">Passed</th>
                <th className="pb-1 font-normal">Runs</th>
                <th className="pb-1 text-right font-normal">Score</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {tasks.map((t) => (
                <tr key={t.taskId} data-nav="" tabIndex={-1}>
                  <td className="py-1.5 pr-3">
                    <Link
                      to="/checks/$checkId/tasks"
                      params={{ checkId: bundle.checkId }}
                      hash={t.taskId}
                      data-nav-open=""
                      className="hover:text-accent"
                    >
                      {t.title}
                    </Link>
                  </td>
                  <td className="whitespace-nowrap py-1.5 pr-3 font-mono">
                    <RateBar rate={t.passRate} />{" "}
                    <span
                      className={
                        t.passRate !== null && t.passRate < WEAK ? "text-accent" : undefined
                      }
                    >
                      {percent(t.passRate)}
                    </span>
                  </td>
                  <td className="py-1.5 pr-3">
                    <Counts {...t} />
                  </td>
                  <td className="py-1.5 text-right font-mono">{t.score ?? NONE}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Panel>

      <div className="grid gap-4 md:grid-cols-2">
        <Panel title="Pass rate by model">
          <table className="w-full text-sm">
            <tbody className="divide-y divide-line">
              {models.map((m) => (
                <tr key={m.model}>
                  <td className="py-1.5 pr-3 font-mono text-xs">{m.model}</td>
                  <td className="whitespace-nowrap py-1.5 pr-3 font-mono">
                    <RateBar rate={m.passRate} width={80} /> {percent(m.passRate)}
                  </td>
                  <td className="py-1.5 pr-3">
                    <Counts {...m} />
                  </td>
                  <td className="py-1.5 text-right font-mono" title="Score from this model's runs">
                    {m.score ?? NONE}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Panel>

        <Panel title="Cost and time">
          <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 font-mono text-sm">
            {costs.map((c) => (
              <div key={c.label} className="contents">
                <dt className="text-dim">{c.label}</dt>
                <dd className="text-right">{usd(c.usd)}</dd>
              </div>
            ))}
            <dt className="border-t border-line pt-1">Total</dt>
            <dd className="border-t border-line pt-1 text-right">{usd(check.costUsd.total)}</dd>
            <dt className="text-dim">Budget</dt>
            <dd className="text-right text-dim">{usd(check.budgetUsd)}</dd>
            <dt className="mt-2 text-dim">Took</dt>
            <dd className="mt-2 text-right">{duration(checkDurationMs(check))}</dd>
            <dt className="text-dim">Runs</dt>
            <dd className="text-right">
              {check.runs.length}
              {check.skippedRuns > 0 ? ` (+${check.skippedRuns} skipped)` : ""}
            </dd>
          </dl>
          {check.stopReason ? (
            <p className="mt-2 text-xs text-accent">Stopped early: {check.stopReason}</p>
          ) : null}
        </Panel>
      </div>
    </div>
  );
}

function Score({ bundle }: { bundle: ReportBundle }) {
  const score = bundle.analysis?.score;
  const passRate = bundle.check.passRate;
  if (score === undefined || score === null) {
    // Not analysed, analysed before the score existed, or nothing could be counted.
    const reason =
      bundle.analysis === null
        ? "This check hasn't been analysed yet."
        : score === null
          ? "No run could be counted: every run hit an error or a problem of its own."
          : "This check was analysed before the score existed.";
    return (
      <div className="space-y-2">
        <p className="font-mono text-4xl text-faint">{NONE}</p>
        <p className="text-sm text-dim">{reason}</p>
        {score === null ? null : (
          <p className="text-sm text-dim">
            To score it, run <Command>{`shakedown analyze ${bundle.checkId}`}</Command>
          </p>
        )}
        <p className="font-mono text-sm">Pass rate {percent(passRate)}</p>
      </div>
    );
  }
  const left = score.leftOut.errors + score.leftOut.taskDefect + score.leftOut.environment;
  return (
    <div className="space-y-2">
      <p
        className={
          score.value < WEAK * 100 ? "font-mono text-5xl text-accent" : "font-mono text-5xl"
        }
      >
        {score.value}
        <span className="text-lg text-faint"> / 100</span>
      </p>
      <p className="text-sm text-dim">
        How often agents succeeded, averaged over tasks. A pass that needed wrong requests first
        counts three quarters.
      </p>
      <dl className="grid grid-cols-[1fr_auto] gap-x-4 font-mono text-xs">
        <dt className="text-dim">Runs counted</dt>
        <dd className="text-right">{score.counted}</dd>
        <dt className="text-dim">Passed</dt>
        <dd className="text-right">{score.passed}</dd>
        <dt className="text-dim">Passed after guessing</dt>
        <dd className="text-right">{score.guessed}</dd>
        {left > 0 ? (
          <>
            <dt className="text-dim">Left out (errors, task or sandbox)</dt>
            <dd className="text-right">{left}</dd>
          </>
        ) : null}
        <dt className="text-dim">Pass rate</dt>
        <dd className="text-right">{percent(passRate)}</dd>
      </dl>
    </div>
  );
}

/** The check's header: what was tested, when, and with what. */
export function CheckHeading({ bundle }: { bundle: ReportBundle }) {
  const { check } = bundle;
  return (
    <div className="mb-4">
      <h1 className="font-mono text-lg">
        <a
          href={check.startUrl}
          target="_blank"
          rel="noreferrer noopener"
          className="hover:text-accent"
        >
          {site(check.startUrl)}
        </a>
      </h1>
      <p className="font-mono text-xs text-dim">
        {when(check.startedAt)} · {check.tasks.length} tasks × {check.models.length}{" "}
        {check.models.length === 1 ? "model" : "models"} × {check.repeats}{" "}
        {check.repeats === 1 ? "repeat" : "repeats"} · {bundle.checkId}
      </p>
    </div>
  );
}
