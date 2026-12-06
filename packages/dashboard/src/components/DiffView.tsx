import { diffLines } from "../model/run.js";

// A unified diff, each line coloured by its first character. Used for what an
// agent changed and for a fix's patch to a docs page.

export function DiffView({ diff }: { diff: string }) {
  const lines = diffLines(diff);
  const added = lines.filter((l) => l.kind === "add").length;
  const removed = lines.filter((l) => l.kind === "remove").length;
  return (
    <div>
      <p className="mb-1 font-mono text-xs text-dim">
        +{added} −{removed} lines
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
    </div>
  );
}
