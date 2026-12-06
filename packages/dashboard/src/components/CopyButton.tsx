import { useEffect, useState } from "react";

// Puts text on the clipboard, and says so for a moment. The clipboard API needs
// a secure context; 127.0.0.1 is one, and so is an https share page.

type State = "idle" | "copied" | "failed";

export function CopyButton({ label, text }: { label: string; text: () => string }) {
  const [state, setState] = useState<State>("idle");
  useEffect(() => {
    if (state === "idle") return;
    const timer = setTimeout(() => setState("idle"), 2000);
    return () => clearTimeout(timer);
  }, [state]);
  return (
    <button
      type="button"
      className="border border-line px-2 py-0.5 font-mono text-xs hover:border-dim"
      onClick={() => {
        // `navigator.clipboard` is missing outside a secure context.
        const clipboard = navigator.clipboard as Clipboard | undefined;
        if (!clipboard) {
          setState("failed");
          return;
        }
        clipboard.writeText(text()).then(
          () => setState("copied"),
          () => setState("failed"),
        );
      }}
    >
      {state === "copied" ? "Copied" : state === "failed" ? "Couldn't copy" : label}
    </button>
  );
}
