import type { TrendPoint } from "../model/derive.js";
import { percent, when } from "../model/format.js";

const W = 320;
const H = 64;
const PAD = 6;

/**
 * The score (or, before scores existed, the pass rate) across checks of the
 * same site, as a line on a 0–100 scale. A gap where a check has no value.
 */
export function Trend({ points, currentId }: { points: readonly TrendPoint[]; currentId: string }) {
  if (points.length < 2) {
    return (
      <p className="text-sm text-dim">
        The first check of this site. Run another after changing the docs to see the trend.
      </p>
    );
  }
  const useScore = points.some((p) => p.score !== null);
  const values = points.map((p) =>
    useScore ? p.score : p.passRate === null ? null : p.passRate * 100,
  );
  const x = (i: number) => PAD + (i * (W - 2 * PAD)) / (points.length - 1);
  const y = (v: number) => H - PAD - (v / 100) * (H - 2 * PAD);

  // Consecutive points with values make one line; a missing value breaks it.
  const segments: string[] = [];
  let current: string[] = [];
  values.forEach((v, i) => {
    if (v === null) {
      if (current.length > 1) segments.push(current.join(" "));
      current = [];
    } else current.push(`${x(i).toFixed(1)},${y(v).toFixed(1)}`);
  });
  if (current.length > 1) segments.push(current.join(" "));

  return (
    <figure>
      <svg
        width={W}
        height={H}
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label={`${useScore ? "Score" : "Pass rate"} over ${points.length} checks`}
      >
        <line
          x1={PAD}
          x2={W - PAD}
          y1={y(50)}
          y2={y(50)}
          className="stroke-line"
          strokeDasharray="2 3"
        />
        {segments.map((s) => (
          <polyline key={s} points={s} fill="none" className="stroke-dim" strokeWidth={1.5} />
        ))}
        {[0, values.length - 1].map((i) => {
          const v = values[i];
          if (v === null || v === undefined) return null;
          return (
            <text
              key={`label-${i}`}
              x={x(i)}
              y={y(v) + (v > 80 ? 14 : -6)}
              textAnchor={i === 0 ? "start" : "end"}
              className="fill-dim font-mono text-[10px]"
            >
              {useScore ? v : percent(v / 100)}
            </text>
          );
        })}
        {values.map((v, i) =>
          v === null ? null : (
            <circle
              // biome-ignore lint/suspicious/noArrayIndexKey: points are fixed and ordered
              key={i}
              cx={x(i)}
              cy={y(v)}
              r={points[i]?.checkId === currentId ? 3.5 : 2}
              className={points[i]?.checkId === currentId ? "fill-accent" : "fill-dim"}
            >
              <title>{`${when(points[i]?.startedAt)}: ${useScore ? v : percent(v / 100)}`}</title>
            </circle>
          ),
        )}
      </svg>
      <figcaption className="mt-1 font-mono text-xs text-dim">
        {useScore ? "Shakedown Score" : "Pass rate"} across {points.length} checks of this site,
        oldest first
        {useScore && values.some((v) => v === null) ? "; gaps are checks with no score" : ""}
      </figcaption>
    </figure>
  );
}
