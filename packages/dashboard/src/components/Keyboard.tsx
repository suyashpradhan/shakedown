import { useNavigate, useParams } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { keyAction, SHORTCUTS, TABS } from "../model/keys.js";

// The keyboard (ADR 0054). Pages mark their items with `data-nav` (and an
// item's main link with `data-nav-open`) and their filter box with
// `data-filter`; this finds them in the page, so pages stay plain props.

/** The items j and k move through: those on the page and not hidden by a filter. */
function navItems(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>("[data-nav]")].filter(
    (el) => el.getClientRects().length > 0,
  );
}

function move(step: 1 | -1) {
  const items = navItems();
  if (items.length === 0) return;
  const active = document.activeElement;
  const current = items.findIndex(
    (el) => el === active || (active !== null && el.contains(active)),
  );
  const next =
    current === -1
      ? step === 1
        ? 0
        : items.length - 1
      : Math.min(items.length - 1, Math.max(0, current + step));
  const item = items[next];
  item?.focus({ preventScroll: true });
  item?.scrollIntoView({ block: "nearest" });
}

/**
 * Follow the selected item's main link, marked `data-nav-open` by its page.
 * Not just its first link: on a task card that's the docs page, which opens a
 * new tab.
 */
function openSelected() {
  const item = navItems().find((el) => el === document.activeElement);
  item?.querySelector<HTMLElement>("[data-nav-open]")?.click();
}

export function Keyboard() {
  const [help, setHelp] = useState(false);
  const navigate = useNavigate();
  const { checkId } = useParams({ strict: false });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const target = e.target instanceof HTMLElement ? e.target : null;
      const action = keyAction({
        key: e.key,
        ctrlKey: e.ctrlKey,
        metaKey: e.metaKey,
        altKey: e.altKey,
        targetTag: target?.tagName ?? "",
        targetEditable: target?.isContentEditable ?? false,
      });
      if (action === null) return;
      if (help && action.kind !== "help" && action.kind !== "close") return;
      switch (action.kind) {
        case "next":
          move(1);
          break;
        case "previous":
          move(-1);
          break;
        case "open":
          openSelected();
          break;
        case "filter": {
          const box = document.querySelector<HTMLInputElement>("[data-filter]");
          if (box === null) return;
          box.focus();
          break;
        }
        case "help":
          setHelp((h) => !h);
          break;
        case "close":
          if (!help) return;
          setHelp(false);
          break;
        case "tab": {
          const tab = TABS[action.index];
          if (checkId === undefined || tab === undefined) return;
          void navigate({ to: tab.path, params: { checkId } });
          break;
        }
      }
      e.preventDefault();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [help, checkId, navigate]);

  return help ? <Shortcuts onClose={() => setHelp(false)} /> : null;
}

function Shortcuts({ onClose }: { onClose: () => void }) {
  const dialog = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialog.current?.focus();
    return () => before?.focus();
  }, []);
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: Esc closes it, handled by Keyboard
    // biome-ignore lint/a11y/noStaticElementInteractions: a click outside the dialog closes it
    <div className="fixed inset-0 z-10 flex items-center justify-center bg-bg/80" onClick={onClose}>
      <div
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-label="Keyboard shortcuts"
        tabIndex={-1}
        className="w-96 border border-line bg-panel p-4"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={() => undefined}
      >
        <h2 className="mb-2 font-mono text-xs uppercase tracking-wider text-dim">
          Keyboard shortcuts
        </h2>
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
          {SHORTCUTS.map(([keys, does]) => (
            <div key={keys} className="contents">
              <dt className="font-mono text-xs">{keys}</dt>
              <dd className="text-dim">{does}</dd>
            </div>
          ))}
        </dl>
      </div>
    </div>
  );
}
