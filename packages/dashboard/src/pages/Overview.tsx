import type { ReportBundle, ReportListing } from "@shakedownhq/schemas";
import { Link } from "@tanstack/react-router";
import { Trend } from "../components/Trend.js";
import {
  Command,
  Counts,
  CountsLegend,
  LocalOnly,
  Panel,
  Problems,
  RateBar,
  WEAK,
} from "../components/ui.js";
import { checkDurationMs, costLines, modelRows, siteTrend, taskRows } from "../model/derive.js";
import { liftText } from "../model/findings.js";
import { duration, NONE, percent, site, usd, when } from "../model/format.js";
import { foundSummary, laterCosts } from "../model/summary.js";

/**
 * One check at a glance: the score, what it found and fixed, pass rate by task
 * and by model, the trend across checks of the same site, and what it cost. `listing` is every check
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
  const later = laterCosts(bundle);
  const laterTotal = later.reduce((sum, c) => sum + c.usd, 0);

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

      <Panel title="What it found">
        <Found bundle={bundle} />
      </Panel>

      {(check.unproved?.length ?? 0) > 0 ? (
        <Panel title="Tasks the docs couldn't support">
          <Unproved unproved={check.unproved ?? []} />
        </Panel>
      ) : null}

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
        {tasks.length > 0 ? <CountsLegend /> : null}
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
            {later.length > 0 ? (
              <>
                <dt className="col-span-2 mt-2 font-sans text-xs text-dim">
                  Spent later, by analyze, fix or verify on their own:
                </dt>
                {later.map((c) => (
                  <div key={c.label} className="contents">
                    <dt className="text-dim">{c.label}</dt>
                    <dd className="text-right">{usd(c.usd)}</dd>
                  </div>
                ))}
                <dt className="border-t border-line pt-1">All spending</dt>
                <dd className="border-t border-line pt-1 text-right">
                  {usd(check.costUsd.total + laterTotal)}
                </dd>
              </>
            ) : null}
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

/** The top findings, the fixes, the best measured lift, and what to run next. */
/**
 * Tasks the writer couldn't prove from the docs (ADR 0079): agents never ran
 * them, so they're not in the score, but the API's refusal is the finding.
 */
function Unproved({ unproved }: { unproved: NonNullable<ReportBundle["check"]["unproved"]> }) {
  return (
    <div className="space-y-2" data-testid="unproved">
      <p className="text-sm text-dim">
        The task writer followed the docs and its own solution failed, so agents never ran these and
        they aren't in the score. Where the API refused, the docs likely say something it doesn't
        do.
      </p>
      <ul className="space-y-2 text-sm">
        {unproved.map((t) => (
          <li key={t.taskId ?? t.title}>
            <p>
              {t.title}
              {t.docsPages.map((page) => (
                <a
                  key={page}
                  href={page}
                  target="_blank"
                  rel="noreferrer"
                  className="ml-2 font-mono text-xs text-dim hover:text-accent"
                >
                  {new URL(page).pathname}
                </a>
              ))}
            </p>
            {t.refused ? (
              <p className="font-mono text-xs text-accent">
                {t.refused.method} {t.refused.endpoint} → {t.refused.status}
                {t.refused.code ? ` ${t.refused.code}` : ""}: “{t.refused.message}”
              </p>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Found({ bundle }: { bundle: ReportBundle }) {
  const s = foundSummary(bundle);
  const checkId = bundle.checkId;
  const next = s.next ? (
    <LocalOnly>
      <p className="text-sm text-dim">
        {s.next.why}, run <Command>{s.next.command}</Command>
      </p>
    </LocalOnly>
  ) : null;
  if (bundle.analysis === null) {
    return (
      <div className="space-y-2">
        <p className="text-sm text-dim">
          {s.next
            ? "This check hasn't been analysed yet."
            : "No run failed, so there's nothing to explain."}
        </p>
        {next}
      </div>
    );
  }
  if (s.findings === 0) {
    return (
      <div className="space-y-2">
        <p className="text-sm text-dim">No findings.</p>
        {next}
      </div>
    );
  }
  return (
    <div className="space-y-3">
      <ol className="space-y-1 text-sm">
        {s.top.map((f, i) => (
          <li key={f.id} className="flex gap-2">
            <span className="font-mono text-faint">{i + 1}.</span>
            <Link
              to="/checks/$checkId/findings"
              params={{ checkId }}
              hash={f.id}
              className="hover:text-accent"
            >
              {f.title}
            </Link>
            <span className="whitespace-nowrap font-mono text-xs text-dim">
              {f.runs.length} {f.runs.length === 1 ? "run" : "runs"}
            </span>
          </li>
        ))}
      </ol>
      <p className="font-mono text-xs text-dim">
        <Link to="/checks/$checkId/findings" params={{ checkId }} className="hover:text-accent">
          {s.findings} {s.findings === 1 ? "finding" : "findings"}
        </Link>{" "}
        ·{" "}
        <Link to="/checks/$checkId/fixes" params={{ checkId }} className="hover:text-accent">
          {s.proposed} {s.proposed === 1 ? "fix" : "fixes"} written
        </Link>{" "}
        ·{" "}
        <Link to="/checks/$checkId/experiments" params={{ checkId }} className="hover:text-accent">
          {s.measured} measured
        </Link>
      </p>
      {s.best ? (
        <p className="text-sm">
          Best measured fix: <span className="font-mono">{liftText(s.best.lift)}</span> for{" "}
          <Link
            to="/checks/$checkId/experiments"
            params={{ checkId }}
            hash={s.best.fix.id}
            className="hover:text-accent"
          >
            {s.best.fix.summary}
          </Link>
          {s.best.outcome === "improved" ? null : (
            <span className="text-dim">
              {" "}
              (
              {s.best.outcome === "worse"
                ? "it made things worse"
                : "inconclusive: could be chance"}
              )
            </span>
          )}
        </p>
      ) : null}
      {next}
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
          <LocalOnly>
            <p className="text-sm text-dim">
              To score it, run <Command>{`shakedown analyze ${bundle.checkId}`}</Command>
            </p>
          </LocalOnly>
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
        counts three quarters, and one that had to work around wrong docs counts half. Looking for
        an OpenAPI spec that isn't there doesn't count as a wrong request.
      </p>
      <dl className="grid grid-cols-[1fr_auto] gap-x-4 font-mono text-xs">
        <dt className="text-dim">Runs counted</dt>
        <dd className="text-right">{score.counted}</dd>
        <dt className="text-dim">Passed</dt>
        <dd className="text-right">{score.passed}</dd>
        <dt className="text-dim">Passed after guessing</dt>
        <dd className="text-right">{score.guessed}</dd>
        {(score.workedAround ?? 0) > 0 ? (
          <>
            <dt className="text-dim">Passed by working around wrong docs</dt>
            <dd className="text-right">{score.workedAround}</dd>
          </>
        ) : null}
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
