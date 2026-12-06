// The box `/` focuses (ADR 0054). Esc clears it and gives the page back to the keys.

export function Filter(props: {
  value: string;
  onChange: (value: string) => void;
  shown: number;
  total: number;
  /** What's being filtered, plural: "tasks", "steps". */
  noun: string;
}) {
  return (
    <div className="flex items-center gap-3 font-mono text-xs">
      <input
        type="search"
        data-filter=""
        aria-label={`Filter ${props.noun}`}
        placeholder={`Filter ${props.noun}  /`}
        value={props.value}
        onChange={(e) => props.onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== "Escape") return;
          props.onChange("");
          e.currentTarget.blur();
        }}
        className="w-72 border border-line bg-panel px-2 py-1 text-fg placeholder:text-faint"
      />
      {props.value.trim() !== "" ? (
        <span className="text-dim">
          {props.shown} of {props.total} {props.noun}
        </span>
      ) : null}
    </div>
  );
}
