import type {
  ExitReason,
  HttpExchange,
  JudgeResult,
  ReportBundle,
  RunClassification,
  RunDetail,
  TextPreview,
  VerdictStatus,
} from "@shakedown-dev/schemas";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { Command, Panel } from "../components/ui.js";
import { duration, NONE, usd, webHref, when } from "../model/format.js";
import {
  categoryLabel,
  checkRunOf,
  citationAnchor,
  classificationOf,
  diffLines,
  exchangeFailed,
  offset,
  requests,
  runDurationMs,
  type TimelineStep,
  timeline,
  usage,
} from "../model/run.js";

// One run, start to finish: why it failed, what was checked, what the judge
// said, every step the agent took, every request it made, and what it changed.
// Props only, like every page, so a share page can render it from a file.

const MARKS: Record<VerdictStatus, string> = { pass: "✓", fail: "✗", incomplete: "!", error: "?" };
const STATUS_WORDS: Record<VerdictStatus, string> = {
  pass: "Passed",
  fail: "Failed",
  incomplete: "Didn't finish",
  error: "Shakedown error",
};
const EXIT_WORDS: Record<ExitReason, string> = {
  completed: "finished on its own",
  timeout: "ran out of time",
  max_steps: "ran out of steps",
  aborted: "stopped (Ctrl+C or a spend limit)",
  infra_error: "Shakedown's sandbox or proxy failed",
};

export function RunPage({ bundle, run }: { bundle: ReportBundle; run: RunDetail }) {
  const classification = classificationOf(bundle, run.runId);
  const failureStep =
    classification?.status === "classified" ? classification.failureStep : undefined;
  return (
    <div className="space-y-4">
      <RunHeader bundle={bundle} run={run} />
      <Cause bundle={bundle} run={run} classification={classification} />
      <div className="grid gap-4 lg:grid-cols-2">
        <Checks bundle={bundle} run={run} />
        {run.verdict?.judge ? <Judge judge={run.verdict.judge} run={run} /> : null}
      </div>
      <Timeline run={run} failureStep={failureStep} />
      <HttpLog run={run} />
      <Diff diff={run.diff} />
    </div>
  );
}

function RunHeader({ bundle, run }: { bundle: ReportBundle; run: RunDetail }) {
  const { meta, verdict } = run;
  const task = bundle.tasks.find((t) => t.manifest.id === meta.taskId);
  const summary = bundle.check.tasks.find((t) => t.taskId === meta.taskId);
  const title = task?.manifest.title ?? summary?.title ?? meta.taskId;
  const own = checkRunOf(bundle, run.runId);
  const spent = usage(run.trajectory);
  return (
    <header className="space-y-2">
      <Link
        to="/checks/$checkId/tasks"
        params={{ checkId: bundle.checkId }}
        hash={meta.taskId}
        className="font-mono text-xs text-dim hover:text-fg"
      >
        ← {title}
      </Link>
      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
        <h1 className="text-lg font-medium">{title}</h1>
        {verdict ? (
          <span
            className={`border px-1.5 font-mono text-sm ${
              verdict.status === "pass" ? "border-line" : "border-accent text-accent"
            }`}
          >
            {MARKS[verdict.status]} {STATUS_WORDS[verdict.status]}
          </span>
        ) : (
          <span className="border border-accent px-1.5 font-mono text-sm text-accent">
            Never finished
          </span>
        )}
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-0.5 font-mono text-xs sm:grid-cols-[auto_1fr_auto_1fr]">
        <dt className="text-dim">Model</dt>
        <dd>{meta.model.id}</dd>
        <dt className="text-dim">Agent</dt>
        <dd>
          {meta.agent.name} {meta.agent.version}
        </dd>
        <dt className="text-dim">Repeat</dt>
        <dd>{meta.repeatIndex + 1}</dd>
        <dt className="text-dim">Started</dt>
        <dd>{when(meta.startedAt)}</dd>
        <dt className="text-dim">Took</dt>
        <dd>{duration(runDurationMs(meta))}</dd>
        <dt className="text-dim">Stopped because</dt>
        <dd>{meta.exitReason ? EXIT_WORDS[meta.exitReason] : NONE}</dd>
        <dt className="text-dim">Tokens</dt>
        <dd>
          {spent.inputTokens.toLocaleString("en")} in, {spent.outputTokens.toLocaleString("en")} out
        </dd>
        <dt className="text-dim">Cost</dt>
        <dd>{usd(spent.costUsd)}</dd>
        <dt className="text-dim">Docs pages read</dt>
        <dd>{own ? own.docsPagesRead : NONE}</dd>
        {meta.experiment ? (
          <>
            <dt className="text-dim">Experiment</dt>
            <dd>
              {meta.experiment.arm === "fix" ? "with the fix" : "baseline"} ({meta.experiment.id})
            </dd>
          </>
        ) : null}
        <dt className="text-dim">Run</dt>
        <dd className="break-all text-dim">{run.runId}</dd>
      </dl>
      {own === undefined && meta.experiment === undefined ? (
        <p className="text-sm text-dim">This run isn't one of this check's runs.</p>
      ) : null}
    </header>
  );
}

function Cause(props: {
  bundle: ReportBundle;
  run: RunDetail;
  classification: RunClassification | undefined;
}) {
  const { bundle, run, classification } = props;
  const status = run.verdict?.status;
  if (status !== "fail" && status !== "incomplete") return null;
  if (classification === undefined) {
    return (
      <Panel title="Why it failed">
        {bundle.analysis === null ? (
          <p className="text-sm text-dim">
            Not explained yet. To explain it, run{" "}
            <Command>{`shakedown analyze ${bundle.checkId}`}</Command>
          </p>
        ) : (
          <p className="text-sm text-dim">The check's analysis didn't cover this run.</p>
        )}
      </Panel>
    );
  }
  if (classification.status === "skipped") {
    return (
      <Panel title="Why it failed">
        <p className="text-sm text-dim">Not explained: {classification.reason}</p>
      </Panel>
    );
  }
  const c = classification;
  return (
    <Panel title="Why it failed">
      <div className="space-y-2">
        <p className="flex flex-wrap items-baseline gap-x-3 font-mono text-xs">
          <span className="border border-accent px-1.5 text-accent">
            {categoryLabel(c.category)}
          </span>
          <span className="text-dim">{c.confidence} confidence</span>
          <span className="text-dim">
            {c.source === "rule"
              ? `decided by the rule "${c.rule ?? NONE}"`
              : `explained by ${c.model ?? "the classifier"}`}
          </span>
        </p>
        <p className="font-medium">{c.rootCause}</p>
        {c.explanation ? (
          <p className="text-sm text-dim">
            <Cited text={c.explanation} run={run} />
          </p>
        ) : null}
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-0.5 font-mono text-xs">
          {c.failureStep !== undefined ? (
            <>
              <dt className="text-dim">Failure step</dt>
              <dd>
                <Citation label={`S${c.failureStep}`} run={run} />
              </dd>
            </>
          ) : null}
          {c.docsPage ? (
            <>
              <dt className="text-dim">Docs page</dt>
              <dd className="break-all">
                <ExternalLink url={c.docsPage} />
              </dd>
            </>
          ) : null}
          {c.unknownCitations.length > 0 ? (
            <>
              <dt className="text-dim">Cited, not in the run</dt>
              <dd className="text-dim">{c.unknownCitations.join(", ")}</dd>
            </>
          ) : null}
        </dl>
      </div>
    </Panel>
  );
}

function Checks({ bundle, run }: { bundle: ReportBundle; run: RunDetail }) {
  const { verdict } = run;
  const specs = bundle.tasks.find((t) => t.manifest.id === run.meta.taskId)?.manifest.checks ?? [];
  return (
    <Panel title="Checks">
      {verdict === undefined ? (
        <p className="text-sm text-dim">This run never finished, so nothing was checked.</p>
      ) : verdict.checks.length === 0 ? (
        <ul className="list-disc space-y-0.5 pl-4 text-sm">
          {verdict.reasons.map((r) => (
            <li key={r}>{r}</li>
          ))}
        </ul>
      ) : (
        <ul className="divide-y divide-line">
          {verdict.checks.map((result) => {
            const spec = specs.find((s) => s.id === result.checkId);
            return (
              <li key={result.checkId} className="py-1.5">
                <p className="text-sm">
                  <span className={result.status === "pass" ? "text-dim" : "text-accent"}>
                    {result.status === "pass" ? "✓" : result.status === "fail" ? "✗" : "?"}
                  </span>{" "}
                  {spec?.description ?? result.checkId}
                </p>
                <p className="font-mono text-xs text-dim">
                  {result.checkId}
                  {result.status === "error" ? " · the check itself couldn't run" : ""}
                </p>
                <p className="mt-0.5 whitespace-pre-wrap break-words font-mono text-xs">
                  {result.evidence}
                </p>
              </li>
            );
          })}
        </ul>
      )}
    </Panel>
  );
}

const ANSWER_WORDS = { met: "met", not_met: "not met", unsure: "unsure" } as const;

function Judge({ judge, run }: { judge: JudgeResult; run: RunDetail }) {
  if (judge.status === "skipped") {
    return (
      <Panel title="Judge">
        <p className="text-sm text-dim">
          The judge ({judge.model}) didn't answer: {judge.reason}. The checks' verdict stands.
        </p>
      </Panel>
    );
  }
  return (
    <Panel title="Judge">
      <p className="mb-2 font-mono text-xs text-dim">
        {judge.model}
        {judge.cached ? " · from the cache" : ""}
      </p>
      <ul className="divide-y divide-line">
        {judge.criteria.map((c) => (
          <li key={c.id} className="space-y-0.5 py-1.5">
            <p className="text-sm">
              <span
                className={`mr-2 border px-1 font-mono text-xs ${
                  c.answer === "not_met" ? "border-accent text-accent" : "border-line text-dim"
                }`}
              >
                {ANSWER_WORDS[c.answer]}
              </span>
              {c.criterion}
            </p>
            <p className="text-sm text-dim">
              <Cited text={c.rationale} run={run} />
            </p>
            {c.evidence.length > 0 ? (
              <p className="font-mono text-xs text-dim">
                Evidence:{" "}
                {c.evidence.map((label, i) => (
                  <span key={label}>
                    {i > 0 ? ", " : ""}
                    <Citation label={label} run={run} />
                  </span>
                ))}
              </p>
            ) : null}
          </li>
        ))}
      </ul>
      {judge.unknownCitations.length > 0 ? (
        <p className="mt-2 font-mono text-xs text-dim">
          Cited, not in the run: {judge.unknownCitations.join(", ")}
        </p>
      ) : null}
    </Panel>
  );
}

function Timeline({ run, failureStep }: { run: RunDetail; failureStep: number | undefined }) {
  const steps = timeline(run.trajectory);
  return (
    <Panel title={`Steps (${steps.length})`}>
      {steps.length === 0 ? (
        <p className="text-sm text-dim">The agent took no steps.</p>
      ) : (
        <ol className="space-y-1">
          {steps.map((step) => {
            const failed = step.index === failureStep;
            return (
              <li
                key={step.index}
                id={`S${step.index}`}
                className={`grid scroll-mt-4 grid-cols-[3.5rem_3rem_1fr] gap-x-2 border-l-2 py-0.5 pl-2 target:bg-accent/10 ${
                  failed ? "border-accent" : "border-transparent"
                }`}
              >
                <a href={`#S${step.index}`} className="font-mono text-xs text-dim hover:text-fg">
                  S{step.index}
                </a>
                <span className="font-mono text-xs text-faint">{offset(run.meta, step.at)}</span>
                <div className="min-w-0">
                  {failed ? (
                    <p className="font-mono text-xs text-accent">The failure step</p>
                  ) : null}
                  <StepBody step={step} run={run} />
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </Panel>
  );
}

function StepBody({ step, run }: { step: TimelineStep; run: RunDetail }) {
  switch (step.kind) {
    case "message":
      return (
        <div>
          <p className="font-mono text-xs text-dim">
            {step.role === "assistant" ? "agent" : step.role}
          </p>
          <Pre>{step.text}</Pre>
        </div>
      );
    case "reasoning":
      return (
        <Fold summary="thinking">
          <Pre>{step.text}</Pre>
        </Fold>
      );
    case "tool_call":
      return (
        <div>
          <p className="font-mono text-xs">
            <span className="text-dim">tool</span> {step.tool}
          </p>
          <Pre>{JSON.stringify(step.input, null, 2)}</Pre>
        </div>
      );
    case "tool_result":
      return (
        <Fold summary={step.isError ? "tool error" : "tool result"} alert={step.isError}>
          <Preview preview={step.output} />
        </Fold>
      );
    case "shell": {
      const failed = step.exitCode !== undefined && step.exitCode !== 0;
      return (
        <div>
          <p className="break-all font-mono text-xs">
            <span className="text-dim">$</span> {step.command}{" "}
            <span className={failed ? "text-accent" : "text-faint"}>
              {step.exitCode === undefined ? "(killed or unknown exit)" : `→ exit ${step.exitCode}`}
            </span>
          </p>
          {step.output ? (
            <Fold summary="output">
              <Preview preview={step.output} />
            </Fold>
          ) : null}
        </div>
      );
    }
    case "file_edit":
      return (
        <p className="font-mono text-xs">
          <span className="text-dim">{step.operation}</span> {step.path}
        </p>
      );
    case "http": {
      const found = requests(run.http).product.find((r) => r.exchange.id === step.exchangeId);
      const toModel = run.http.some((h) => h.id === step.exchangeId && h.category === "llm");
      return (
        <p className="font-mono text-xs">
          <span className="text-dim">request</span>{" "}
          {found ? (
            <a href={`#${found.label}`} className="hover:text-accent">
              {found.label} {found.exchange.request.method} {found.exchange.request.url}
            </a>
          ) : toModel ? (
            "to the model provider"
          ) : (
            <span className="text-dim">{step.exchangeId}, which isn't in the request log</span>
          )}
        </p>
      );
    }
    case "error":
      return (
        <p className="font-mono text-xs text-accent">
          {step.source} error: {step.message}
        </p>
      );
  }
}

function HttpLog({ run }: { run: RunDetail }) {
  const { product, model } = requests(run.http);
  const modelHosts = [...new Set(model.map((m) => m.request.host))].join(", ");
  const modelMs = model.reduce((sum, m) => sum + m.durationMs, 0);
  return (
    <Panel title={`Requests (${product.length})`}>
      {product.length === 0 ? (
        <p className="text-sm text-dim">The agent made no request to the product or its docs.</p>
      ) : (
        <ol className="space-y-1">
          {product.map(({ label, exchange }) => (
            <li key={exchange.id}>
              <Exchange label={label} exchange={exchange} run={run} />
            </li>
          ))}
        </ol>
      )}
      {model.length > 0 ? (
        <details className="mt-3 border-t border-line pt-2">
          <summary className="cursor-pointer font-mono text-xs text-dim">
            {model.length} {model.length === 1 ? "request" : "requests"} to the model provider (
            {modelHosts}), {duration(modelMs)} in all
          </summary>
          <ol className="mt-1 space-y-0.5 font-mono text-xs text-dim">
            {model.map((m) => (
              <li key={m.id} className="flex gap-2">
                <span className="text-faint">{offset(run.meta, m.startedAt)}</span>
                <span>{m.request.method}</span>
                <span className="truncate">{m.request.url}</span>
                <span className={exchangeFailed(m) ? "text-accent" : undefined}>
                  {m.response?.status ?? "no answer"}
                </span>
                <span>{duration(m.durationMs)}</span>
              </li>
            ))}
          </ol>
        </details>
      ) : null}
    </Panel>
  );
}

function Exchange({
  label,
  exchange,
  run,
}: {
  label: string;
  exchange: HttpExchange;
  run: RunDetail;
}) {
  const { request, response } = exchange;
  const failed = exchangeFailed(exchange);
  return (
    <details id={label} className="scroll-mt-4 target:bg-accent/10">
      <summary className="flex cursor-pointer gap-2 font-mono text-xs">
        <span className="w-8 shrink-0 text-dim">{label}</span>
        <span className="text-faint">{offset(run.meta, exchange.startedAt)}</span>
        <span>{request.method}</span>
        <span className="min-w-0 flex-1 truncate">{request.url}</span>
        <span className={failed ? "text-accent" : undefined}>
          {exchange.blocked ? "blocked" : (response?.status ?? "no answer")}
        </span>
        <span className="text-dim">{duration(exchange.durationMs)}</span>
      </summary>
      <div className="mt-1 mb-2 space-y-2 border-l border-line pl-3">
        {exchange.served ? (
          <p className="font-mono text-xs text-dim">
            Answered by Shakedown's proxy with the {exchange.served.label} version of the page.
          </p>
        ) : null}
        {exchange.blocked ? (
          <p className="font-mono text-xs text-accent">
            Refused by the rule "{exchange.blocked.rule}": {exchange.blocked.reason}
          </p>
        ) : null}
        {exchange.error ? (
          <p className="font-mono text-xs text-accent">Failed: {exchange.error}</p>
        ) : null}
        {exchange.secrets && exchange.secrets.swapped.length > 0 ? (
          <p className="font-mono text-xs text-dim">
            Real keys sent in place of placeholders: {exchange.secrets.swapped.join(", ")}
          </p>
        ) : null}
        {exchange.secrets && exchange.secrets.withheld.length > 0 ? (
          <p className="font-mono text-xs text-dim">
            Placeholders sent as they were (host not allowed the key):{" "}
            {exchange.secrets.withheld.join(", ")}
          </p>
        ) : null}
        <Message title="Request" headers={request.headers} body={request.body} />
        {response ? (
          <Message
            title={`Response ${response.status}`}
            headers={response.headers}
            body={response.body}
          />
        ) : null}
      </div>
    </details>
  );
}

function Message(props: {
  title: string;
  headers: Record<string, string>;
  body: TextPreview | undefined;
}) {
  const headers = Object.entries(props.headers);
  return (
    <div>
      <h3 className="font-mono text-xs uppercase tracking-wider text-dim">{props.title}</h3>
      {headers.length > 0 ? <Pre>{headers.map(([k, v]) => `${k}: ${v}`).join("\n")}</Pre> : null}
      {props.body ? (
        <Preview preview={props.body} />
      ) : (
        <p className="font-mono text-xs text-faint">No body</p>
      )}
    </div>
  );
}

function Diff({ diff }: { diff: string }) {
  const lines = diffLines(diff);
  const files = lines.filter((l) => l.text.startsWith("diff --git")).length;
  const added = lines.filter((l) => l.kind === "add").length;
  const removed = lines.filter((l) => l.kind === "remove").length;
  return (
    <Panel title="What the agent changed">
      {lines.length === 0 ? (
        <p className="text-sm text-dim">The agent changed no files.</p>
      ) : (
        <>
          <p className="mb-2 font-mono text-xs text-dim">
            {files} {files === 1 ? "file" : "files"}, +{added} −{removed} lines
          </p>
          <pre className="max-h-[32rem] overflow-auto border border-line bg-bg p-2 font-mono text-xs">
            {lines.map((line, i) => (
              <div
                // Diff lines can repeat; their position is their identity.
                // biome-ignore lint/suspicious/noArrayIndexKey: see above
                key={i}
                className={
                  line.kind === "add"
                    ? "bg-fg/5 text-fg"
                    : line.kind === "remove"
                      ? "text-faint"
                      : line.kind === "file"
                        ? "font-semibold text-dim"
                        : line.kind === "hunk"
                          ? "text-faint"
                          : "text-dim"
                }
              >
                {line.text || " "}
              </div>
            ))}
          </pre>
        </>
      )}
    </Panel>
  );
}

/** Text with `S12` and `H3` turned into links to that step or request, when the run has it. */
function Cited({ text, run }: { text: string; run: RunDetail }) {
  const parts = text.split(/\b([SH]\d+)\b/);
  return (
    <>
      {parts.map((part, i) =>
        i % 2 === 1 ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one string, in order
          <Citation key={i} label={part} run={run} />
        ) : (
          part
        ),
      )}
    </>
  );
}

function Citation({ label, run }: { label: string; run: RunDetail }) {
  const anchor = citationAnchor(label, run);
  if (anchor === undefined) return <span className="font-mono">{label}</span>;
  return (
    <a
      href={`#${anchor}`}
      className="font-mono text-fg underline decoration-line hover:text-accent"
    >
      {label}
    </a>
  );
}

/** A link out, or plain text when the address isn't a web address. */
function ExternalLink({ url }: { url: string }) {
  const href = webHref(url);
  if (href === undefined) return <span>{url}</span>;
  return (
    <a href={href} target="_blank" rel="noreferrer noopener" className="hover:text-accent">
      {url}
    </a>
  );
}

function Fold({
  summary,
  alert = false,
  children,
}: {
  summary: string;
  alert?: boolean;
  children: ReactNode;
}) {
  return (
    <details>
      <summary className={`cursor-pointer font-mono text-xs ${alert ? "text-accent" : "text-dim"}`}>
        {summary}
      </summary>
      {children}
    </details>
  );
}

function Pre({ children }: { children: string }) {
  return (
    <pre className="mt-0.5 max-h-64 overflow-auto whitespace-pre-wrap break-words border border-line bg-bg p-1.5 font-mono text-xs">
      {children}
    </pre>
  );
}

/** A recorded body or output, saying when only its start was kept. */
function Preview({ preview }: { preview: TextPreview }) {
  return (
    <div>
      <Pre>{preview.text}</Pre>
      {preview.truncated ? (
        <p className="font-mono text-xs text-faint">
          The first {preview.text.length.toLocaleString("en")} characters of{" "}
          {preview.totalBytes.toLocaleString("en")} bytes were kept.
        </p>
      ) : null}
    </div>
  );
}
