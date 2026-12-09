import type { Finding, FixRecord, ReportBundle } from "@shakedownhq/schemas";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { Filter } from "../components/Filter.js";
import { Command, LocalOnly, Panel, Problems } from "../components/ui.js";
import { findingText } from "../model/filter.js";
import { fixAnchor, fixForFinding, groupFindings, targetText } from "../model/findings.js";
import { webHref } from "../model/format.js";
import { matchesFilter } from "../model/keys.js";
import { categoryLabel } from "../model/run.js";
import { classifiedCounts } from "../model/summary.js";

// Why runs failed, grouped by cause (ADR 0053). Each finding links into the
// runs it explains, at their failure step, and to the fix written for it.

export function FindingsPage({ bundle }: { bundle: ReportBundle }) {
  const { analysis } = bundle;
  const failed = bundle.check.runs.filter((r) => r.status === "fail" || r.status === "incomplete");
  const [query, setQuery] = useState("");
  const all = analysis?.findings ?? [];
  const shown = all.filter((f) => matchesFilter(query, ...findingText(f)));
  return (
    <div className="space-y-4">
      <Problems problems={bundle.problems} />
      {analysis === null ? (
        <Panel title="Findings">
          <p className="text-sm text-dim">
            This check hasn't been analysed yet.
            <LocalOnly>
              {" "}
              To find out why runs failed, run{" "}
              <Command>{`shakedown analyze ${bundle.checkId}`}</Command>
            </LocalOnly>
          </p>
        </Panel>
      ) : analysis.findings.length === 0 ? (
        <Panel title="Findings">
          <p className="text-sm text-dim">
            {failed.length === 0 ? "No run failed, so there's nothing to explain." : "No findings."}
          </p>
        </Panel>
      ) : (
        <>
          <Intro bundle={bundle} findings={analysis.findings.length} />
          {all.length > 1 ? (
            <Filter
              value={query}
              onChange={setQuery}
              shown={shown.length}
              total={all.length}
              noun="findings"
            />
          ) : null}
          {groupFindings(shown).map((group, i, groups) => (
            <section key={group.category} className="space-y-2">
              {group.notTheDocs && !groups[i - 1]?.notTheDocs ? (
                <div className="border-t border-line pt-3">
                  <h2 className="font-medium">Not about the docs</h2>
                  <p className="text-sm text-dim">
                    Blamed on the task or on Shakedown's sandbox: left out of the score, and not
                    fixed in the docs.
                  </p>
                </div>
              ) : null}
              <h3 className="font-mono text-xs uppercase tracking-wider text-dim">
                {categoryLabel(group.category)} ({group.findings.length})
              </h3>
              {group.findings.map((finding) => (
                <FindingCard
                  key={finding.id}
                  bundle={bundle}
                  finding={finding}
                  fix={fixForFinding(bundle, finding.id)}
                />
              ))}
            </section>
          ))}
        </>
      )}
    </div>
  );
}

function FindingCard(props: {
  bundle: ReportBundle;
  finding: Finding;
  fix: FixRecord | undefined;
}) {
  const { bundle, finding, fix } = props;
  const checkId = bundle.checkId;
  const target = targetText(finding);
  const href = finding.target.kind === "docs_page" ? webHref(finding.target.url) : undefined;
  const titles = new Map(bundle.check.tasks.map((t) => [t.taskId, t.title]));
  return (
    <article
      id={finding.id}
      data-nav=""
      tabIndex={-1}
      className="scroll-mt-4 border border-line bg-panel target:border-accent"
    >
      <header className="space-y-1 border-b border-line px-3 py-2">
        <h4 className="font-medium">{finding.title}</h4>
        <p className="flex flex-wrap gap-x-3 font-mono text-xs text-dim">
          <span>
            {finding.runs.length} {finding.runs.length === 1 ? "run" : "runs"}
          </span>
          <span>
            confidence: {finding.confidence.high} high, {finding.confidence.medium} medium,{" "}
            {finding.confidence.low} low
          </span>
          <span>{finding.id}</span>
        </p>
      </header>
      <div className="space-y-3 p-3">
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-0.5 font-mono text-xs">
          <dt className="text-dim">Where the fix goes</dt>
          <dd className="break-all">
            {href ? (
              <a
                href={href}
                target="_blank"
                rel="noreferrer noopener"
                className="hover:text-accent"
              >
                {target}
              </a>
            ) : (
              target
            )}
          </dd>
          <dt className="text-dim">Tasks</dt>
          <dd>
            {finding.tasks.map((t, i) => (
              <span key={t.taskId}>
                {i > 0 ? ", " : ""}
                <Link
                  to="/checks/$checkId/tasks"
                  params={{ checkId }}
                  hash={t.taskId}
                  className="hover:text-accent"
                >
                  {titles.get(t.taskId) ?? t.taskId}
                </Link>{" "}
                <span className="text-dim">
                  ({t.failedRuns}
                  {t.totalRuns ? ` of ${t.totalRuns}` : ""} runs{" "}
                  {finding.category === "docs_contradict_code"
                    ? "passed by working around the docs"
                    : "failed"}
                  )
                </span>
              </span>
            ))}
          </dd>
          <dt className="text-dim">Fix</dt>
          <dd>
            <FixLine checkId={checkId} finding={finding} fix={fix} />
          </dd>
        </dl>

        {finding.rootCauses.length > 1 ? (
          <div>
            <h5 className="font-mono text-xs uppercase tracking-wider text-dim">Root causes</h5>
            <ul className="mt-1 list-disc space-y-0.5 pl-4 text-sm">
              {finding.rootCauses.map((c) => (
                <li key={c.text}>
                  {c.text}{" "}
                  <span className="font-mono text-xs text-dim">
                    ({c.runIds.length} {c.runIds.length === 1 ? "run" : "runs"})
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        <div>
          <h5 className="font-mono text-xs uppercase tracking-wider text-dim">Runs</h5>
          <ul className="mt-1 divide-y divide-line">
            {finding.runs.map((run, i) => (
              <li key={run.runId} className="space-y-0.5 py-1.5">
                <p className="text-sm">{run.rootCause}</p>
                <p className="flex flex-wrap gap-x-3 font-mono text-xs text-dim">
                  <Link
                    to="/checks/$checkId/runs/$runId"
                    params={{ checkId, runId: run.runId }}
                    {...(run.failureStep === undefined ? {} : { hash: `S${run.failureStep}` })}
                    {...(i === 0 ? { "data-nav-open": "" } : {})}
                    className="text-fg hover:text-accent"
                  >
                    {run.runId}
                    {run.failureStep === undefined ? "" : ` at S${run.failureStep}`}
                  </Link>
                  <span>{run.confidence} confidence</span>
                  <span>{run.source === "rule" ? `rule ${run.rule ?? ""}` : "classifier"}</span>
                  {run.evidence.length > 0 ? (
                    <span>
                      evidence:{" "}
                      {run.evidence.map((label, i) => (
                        <span key={label}>
                          {i > 0 ? ", " : ""}
                          <Evidence checkId={checkId} runId={run.runId} label={label} />
                        </span>
                      ))}
                    </span>
                  ) : null}
                </p>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </article>
  );
}

/** A step or request label links into the run; a docs page label (`P2`) is text. */
function Evidence({ checkId, runId, label }: { checkId: string; runId: string; label: string }) {
  if (!/^[SH]\d+$/.test(label)) return <span>{label}</span>;
  return (
    <Link
      to="/checks/$checkId/runs/$runId"
      params={{ checkId, runId }}
      hash={label}
      className="underline decoration-line hover:text-accent"
    >
      {label}
    </Link>
  );
}

function FixLine(props: { checkId: string; finding: Finding; fix: FixRecord | undefined }) {
  const { checkId, finding, fix } = props;
  if (fix === undefined) {
    if (finding.category === "task_defect")
      return <span className="text-dim">Fix or drop the task.</span>;
    if (finding.category === "environment") {
      return <span className="text-dim">A problem in Shakedown's sandbox, not the docs.</span>;
    }
    return (
      <span className="text-dim">
        None written yet.
        <LocalOnly>
          {" "}
          To write one: <Command>{`shakedown fix ${finding.id} --check ${checkId}`}</Command>
        </LocalOnly>
      </span>
    );
  }
  const link = (text: string) => (
    <Link
      to="/checks/$checkId/fixes"
      params={{ checkId }}
      hash={fixAnchor(fix)}
      className="hover:text-accent"
    >
      {text}
    </Link>
  );
  switch (fix.status) {
    case "proposed":
      return link(fix.summary);
    case "not_fixable":
      return <span className="text-dim">{fix.reason}</span>;
    case "rejected":
      return link("The fixer's answers broke its rules twice");
    case "skipped":
      return link(`Not written: ${fix.reason}`);
  }
}

/** How many findings, from how many runs, and the failed runs no finding covers. */
function Intro({ bundle, findings }: { bundle: ReportBundle; findings: number }) {
  if (bundle.analysis === null) return null;
  const { classified, skipped } = classifiedCounts(bundle.analysis);
  const reasons = [
    ...new Set(
      bundle.analysis.classifications.flatMap((c) => (c.status === "skipped" ? [c.reason] : [])),
    ),
  ];
  return (
    <div className="space-y-1 text-sm text-dim">
      <p>
        {findings} {findings === 1 ? "finding" : "findings"} from {classified} classified failed{" "}
        {classified === 1 ? "run" : "runs"}, ranked by how many runs each explains.
      </p>
      {skipped > 0 ? (
        <p>
          <span className="text-accent">
            {skipped} more failed {skipped === 1 ? "run wasn't" : "runs weren't"} classified, so no
            finding covers {skipped === 1 ? "it" : "them"}
          </span>
          : {reasons.join("; ")}.
          <LocalOnly>
            {" "}
            To try again with a bigger budget, run{" "}
            <Command>{`shakedown analyze ${bundle.checkId} --budget 2`}</Command>
          </LocalOnly>
        </p>
      ) : null}
    </div>
  );
}
