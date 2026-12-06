import type { ReportProblem } from "@shakedown-dev/schemas";
import type { ReactNode } from "react";
import { percent, webHref } from "../model/format.js";
import { useShare } from "../source.js";

// Small pieces every page uses. No inline styles anywhere: the server's
// Content-Security-Policy forbids them, so sizes are SVG attributes.

/** Below this a pass rate or score is shown in red. */
export const WEAK = 0.5;

export function Panel({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="border border-line bg-panel">
      <h2 className="border-b border-line px-3 py-1.5 font-mono text-xs uppercase tracking-wider text-dim">
        {title}
      </h2>
      <div className="p-3">{children}</div>
    </section>
  );
}

/** A pass rate as a bar: grey when healthy, red when weak, empty when there's nothing to show. */
export function RateBar({ rate, width = 120 }: { rate: number | null; width?: number }) {
  const filled = rate === null ? 0 : Math.round(rate * width);
  return (
    <svg
      width={width}
      height={8}
      viewBox={`0 0 ${width} 8`}
      role="img"
      aria-label={rate === null ? "no pass rate" : `${percent(rate)} passed`}
      className="inline-block align-middle"
    >
      <rect width={width} height={8} className="fill-line" />
      <rect
        width={filled}
        height={8}
        className={rate !== null && rate < WEAK ? "fill-accent" : "fill-dim"}
      />
    </svg>
  );
}

/** Pass, fail, incomplete and error counts, the way the CLI marks them. */
export function Counts(props: { pass: number; fail: number; incomplete: number; error: number }) {
  return (
    <span className="whitespace-nowrap font-mono text-xs text-dim">
      <span title="passed">✓{props.pass}</span>{" "}
      <span title="failed" className={props.fail > 0 ? "text-accent" : undefined}>
        ✗{props.fail}
      </span>
      {props.incomplete > 0 ? <span title="stopped early"> !{props.incomplete}</span> : null}
      {props.error > 0 ? <span title="Shakedown's own error"> ?{props.error}</span> : null}
    </span>
  );
}

/** What the marks in `Counts` mean, under a table that uses them. */
export function CountsLegend() {
  return (
    <p className="mt-2 font-mono text-xs text-faint">
      ✓ passed · ✗ failed · ! stopped early (time, step or spend limit) · ? Shakedown's own error,
      not counted
    </p>
  );
}

/** Files of the check that couldn't be read: the page still shows the rest. */
export function Problems({ problems }: { problems: readonly ReportProblem[] }) {
  if (problems.length === 0) return null;
  return (
    <div role="alert" className="border border-accent/60 bg-accent/10 px-3 py-2 text-sm">
      <p className="font-medium">Some of this check's files couldn't be read.</p>
      <ul className="mt-1 space-y-1 font-mono text-xs">
        {problems.map((p) => (
          <li key={p.file}>
            <span className="text-accent">{p.file}</span>: {p.message}
            {p.hint ? <span className="block text-dim">{p.hint}</span> : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** A command to run, shown so it can be copied. */
/**
 * Shown only in the local dashboard. A hint to run a command means nothing to
 * someone reading a shared report (ADR 0059).
 */
export function LocalOnly({ children }: { children: ReactNode }) {
  return useShare() ? null : children;
}

export function Command({ children }: { children: string }) {
  return <code className="bg-line px-1.5 py-0.5 font-mono text-xs text-fg">{children}</code>;
}

/**
 * A link out, or plain text when the address isn't a web address: some
 * addresses come from a model's answer, and `javascript:` must never be a link.
 */
export function ExternalLink({ url }: { url: string }) {
  const href = webHref(url);
  if (href === undefined) return <span>{url}</span>;
  return (
    <a href={href} target="_blank" rel="noreferrer noopener" className="hover:text-accent">
      {url}
    </a>
  );
}
