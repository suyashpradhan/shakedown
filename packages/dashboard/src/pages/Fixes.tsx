import type { Finding, FixKind, FixRecord, ReportBundle } from "@shakedown-dev/schemas";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { CopyButton } from "../components/CopyButton.js";
import { DiffView } from "../components/DiffView.js";
import { Filter } from "../components/Filter.js";
import { Command, ExternalLink, LocalOnly, Panel, Problems } from "../components/ui.js";
import { fixText } from "../model/filter.js";
import {
  experimentForFix,
  findingOf,
  fixAnchor,
  fixCitation,
  issueMarkdown,
  liftText,
  type ProposedFix,
  patchText,
} from "../model/findings.js";
import { usd } from "../model/format.js";
import { matchesFilter } from "../model/keys.js";
import { categoryLabel } from "../model/run.js";

// What the fixer proposed for each finding (ADR 0053): the change itself, why,
// whether an experiment measured it, and buttons to copy it out.

const KIND_WORDS: Record<FixKind, string> = {
  docs_patch: "Docs patch",
  agents_file: "AGENTS.md",
  error_message: "Error message",
};

export function FixesPage({ bundle }: { bundle: ReportBundle }) {
  const records = bundle.fixes?.fixes ?? [];
  const [query, setQuery] = useState("");
  const shown = records.filter((fix) => matchesFilter(query, ...fixText(bundle, fix)));
  return (
    <div className="space-y-4">
      <Problems problems={bundle.problems} />
      {records.length > 1 ? (
        <Filter
          value={query}
          onChange={setQuery}
          shown={shown.length}
          total={records.length}
          noun="fixes"
        />
      ) : null}
      {records.length === 0 ? (
        <Panel title="Fixes">
          <p className="text-sm text-dim">
            {bundle.analysis === null ? (
              <>
                Fixes are written from the check's findings, and it hasn't been analysed yet.
                <LocalOnly>
                  {" "}
                  Run <Command>{`shakedown analyze ${bundle.checkId}`}</Command>
                </LocalOnly>
              </>
            ) : bundle.analysis.findings.length === 0 ? (
              "There are no findings, so there's nothing to fix."
            ) : (
              <>
                No fixes written yet.
                <LocalOnly>
                  {" "}
                  To write them, run <Command>{`shakedown fix --check ${bundle.checkId}`}</Command>
                </LocalOnly>
              </>
            )}
          </p>
        </Panel>
      ) : (
        shown.map((fix) => <FixCard key={fixAnchor(fix)} bundle={bundle} fix={fix} />)
      )}
    </div>
  );
}

function FixCard({ bundle, fix }: { bundle: ReportBundle; fix: FixRecord }) {
  const finding = findingOf(bundle, fix.findingId);
  const title =
    fix.status === "proposed"
      ? fix.summary
      : fix.status === "not_fixable"
        ? "No fix"
        : fix.status === "rejected"
          ? "No fix: the answers broke the fixer's rules"
          : "Not written";
  return (
    <article
      id={fixAnchor(fix)}
      data-nav=""
      tabIndex={-1}
      className="scroll-mt-4 border border-line bg-panel target:border-accent"
    >
      <header className="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-b border-line px-3 py-2">
        <h2 className="font-medium">{title}</h2>
        {fix.status === "proposed" || fix.status === "rejected" ? (
          <span className="border border-line px-1.5 font-mono text-xs text-dim">
            {KIND_WORDS[fix.status === "proposed" ? fix.change.kind : fix.kind]}
          </span>
        ) : null}
        {fix.status === "proposed" ? (
          <span className="ml-auto flex gap-2">
            <CopyButton label="Copy patch" text={() => patchText(fix)} />
            <CopyButton label="Copy as GitHub issue" text={() => issueMarkdown(bundle, fix)} />
          </span>
        ) : null}
      </header>
      <div className="space-y-3 p-3">
        <p className="font-mono text-xs">
          <span className="text-dim">For </span>
          <Link
            to="/checks/$checkId/findings"
            params={{ checkId: bundle.checkId }}
            hash={fix.findingId}
            className="hover:text-accent"
          >
            {finding?.title ?? fix.findingId}
          </Link>
        </p>
        <Body bundle={bundle} fix={fix} finding={finding} />
      </div>
    </article>
  );
}

function Body(props: { bundle: ReportBundle; fix: FixRecord; finding: Finding | undefined }) {
  const { bundle, fix, finding } = props;
  switch (fix.status) {
    case "not_fixable":
      return (
        <p className="text-sm text-dim">
          {categoryLabel(fix.category)}: {fix.reason}
        </p>
      );
    case "skipped":
      return <p className="text-sm text-dim">{fix.reason}</p>;
    case "rejected":
      return (
        <div>
          <p className="text-sm text-dim">
            Both of {fix.model}'s answers broke rules the fixer checks in code:
          </p>
          <ul className="mt-1 list-disc space-y-0.5 pl-4 font-mono text-xs">
            {fix.problems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        </div>
      );
    case "proposed":
      return <Proposed bundle={bundle} fix={fix} finding={finding} />;
  }
}

function Proposed(props: { bundle: ReportBundle; fix: ProposedFix; finding: Finding | undefined }) {
  const { bundle, fix, finding } = props;
  const { change } = fix;
  return (
    <>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-0.5 font-mono text-xs">
        <dt className="text-dim">Changes</dt>
        <dd className="break-all">
          {change.kind === "docs_patch" ? (
            <ExternalLink url={change.pageUrl} />
          ) : change.kind === "agents_file" ? (
            "AGENTS.md, put in the agent's workspace before it starts"
          ) : (
            `the API's answer to ${change.request}`
          )}
        </dd>
        <dt className="text-dim">Measured</dt>
        <dd>
          <Measured bundle={bundle} fix={fix} />
        </dd>
        <dt className="text-dim">Written by</dt>
        <dd>
          {fix.model}, {usd(fix.costUsd)}
          {fix.cached ? ", from the cache" : ""}
          {fix.attempts > 1 ? ", on the second try" : ""}
        </dd>
      </dl>

      <div>
        <h3 className="font-mono text-xs uppercase tracking-wider text-dim">Why</h3>
        <p className="mt-0.5 text-sm">
          <FixCited text={fix.rationale} checkId={bundle.checkId} finding={finding} />
        </p>
        <p className="mt-0.5 font-mono text-xs text-dim">
          Evidence:{" "}
          {fix.evidence.map((label, i) => (
            <span key={label}>
              {i > 0 ? ", " : ""}
              <FixLabel label={label} checkId={bundle.checkId} finding={finding} />
            </span>
          ))}
        </p>
      </div>

      <div>
        <h3 className="font-mono text-xs uppercase tracking-wider text-dim">The change</h3>
        <div className="mt-1">
          {change.kind === "docs_patch" ? (
            <DiffView diff={change.diff} />
          ) : change.kind === "agents_file" ? (
            <pre className="max-h-[32rem] overflow-auto whitespace-pre-wrap break-words border border-line bg-bg p-2 font-mono text-xs">
              {change.content}
            </pre>
          ) : (
            <div className="grid gap-2 md:grid-cols-2">
              <div>
                <p className="font-mono text-xs text-dim">Now</p>
                <pre className="whitespace-pre-wrap break-words border border-line bg-bg p-2 font-mono text-xs">
                  {change.current}
                </pre>
              </div>
              <div>
                <p className="font-mono text-xs text-dim">Proposed</p>
                <pre className="whitespace-pre-wrap break-words border border-line bg-bg p-2 font-mono text-xs">
                  {change.proposed}
                </pre>
              </div>
            </div>
          )}
        </div>
      </div>
    </>
  );
}

function Measured({ bundle, fix }: { bundle: ReportBundle; fix: ProposedFix }) {
  const verify = `shakedown verify ${fix.id} --check ${bundle.checkId}`;
  if (!fix.verifiable) {
    return (
      <span className="text-dim">
        Can't be, by re-running agents: the change is in the product.
      </span>
    );
  }
  const experiment = experimentForFix(bundle, fix.id);
  if (experiment === undefined) {
    return (
      <span className="text-dim">
        Not yet.
        <LocalOnly>
          {" "}
          To measure it: <Command>{verify}</Command>
        </LocalOnly>
      </span>
    );
  }
  if (experiment.outdated) {
    return (
      <span className="text-accent">
        Only an earlier version of this fix was measured.
        <LocalOnly>
          {" "}
          To measure this one: <Command>{verify}</Command>
        </LocalOnly>
      </span>
    );
  }
  const { record } = experiment;
  const text =
    record.status !== "measured"
      ? `Not measured: ${record.reason}`
      : record.lift === null
        ? `${record.outcome}: no lift could be computed`
        : `${record.outcome}, ${liftText(record.lift)}`;
  return (
    <Link
      to="/checks/$checkId/experiments"
      params={{ checkId: bundle.checkId }}
      hash={fix.id}
      data-nav-open=""
      className={
        record.status === "measured" && record.outcome === "worse"
          ? "text-accent hover:text-fg"
          : "hover:text-accent"
      }
    >
      {text}
    </Link>
  );
}

/** A fixer label: `R1.S5` links to that step of the finding's run; `P1`, `T1` and `REF` are text. */
function FixLabel(props: { label: string; checkId: string; finding: Finding | undefined }) {
  const target = fixCitation(props.label, props.finding);
  if (target === undefined) return <span>{props.label}</span>;
  return (
    <Link
      to="/checks/$checkId/runs/$runId"
      params={{ checkId: props.checkId, runId: target.runId }}
      hash={`S${target.step}`}
      className="underline decoration-line hover:text-accent"
    >
      {props.label}
    </Link>
  );
}

function FixCited(props: { text: string; checkId: string; finding: Finding | undefined }) {
  const parts = props.text.split(/\b(R\d+\.S\d+)\b/);
  return (
    <>
      {parts.map((part, i) =>
        i % 2 === 1 ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one string, in order
          <FixLabel key={i} label={part} checkId={props.checkId} finding={props.finding} />
        ) : (
          part
        ),
      )}
    </>
  );
}
