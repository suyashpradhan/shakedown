import type { RunEvent } from "@shakedown-dev/core";
import { Box, type Instance, render, Static, Text } from "ink";
import type { LiveSink, LiveTarget } from "../context.js";
import { LiveBoard } from "./board.js";

// The Ink side of the live view (ADR 0049). Two areas:
// - <Static>: lines printed once, above, and left in the scrollback: other
//   phases' progress, warnings, failed runs, and each finished board.
// - below it, redrawn in place: the current board, ticking every second.

type Item = { id: number; lines: readonly string[] };

function LiveScreen(props: { items: readonly Item[]; board: readonly string[] }) {
  return (
    <>
      <Static items={[...props.items]}>
        {(item) => (
          <Box key={item.id} flexDirection="column">
            {item.lines.map((line, i) => (
              // A line's position in its item is its identity: items never change.
              // biome-ignore lint/suspicious/noArrayIndexKey: see above
              <Text key={i}>{line}</Text>
            ))}
          </Box>
        )}
      </Static>
      {props.board.length > 0 && (
        <Box flexDirection="column">
          {props.board.map((line, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: rows keep their place
            <Text key={i} wrap="truncate-end">
              {line}
            </Text>
          ))}
        </Box>
      )}
    </>
  );
}

export interface LiveViewOptions {
  now?: () => number;
  /** Redraw this often, for the elapsed time. Default: every second. */
  tickMs?: number;
}

/** Starts drawing on `target.stream`. Call `stop()` before printing anything else there. */
export function startLiveView(target: LiveTarget, options: LiveViewOptions = {}): LiveSink {
  const now = options.now ?? Date.now;
  const items: Item[] = [];
  let board: LiveBoard | undefined;
  let stopped = false;

  const frame = () => (
    <LiveScreen items={items} board={board === undefined ? [] : board.lines(now(), target.color)} />
  );
  const instance: Instance = render(frame(), {
    stdout: target.stream,
    // Ctrl+C reaches the signal cleanup as usual: Ink never puts stdin in raw mode.
    exitOnCtrlC: false,
    patchConsole: false,
  });
  const redraw = () => {
    if (!stopped) instance.rerender(frame());
  };
  const timer = setInterval(redraw, options.tickMs ?? 1000);
  timer.unref();

  const print = (lines: readonly string[]) => {
    items.push({ id: items.length, lines });
  };

  return {
    update(event: RunEvent) {
      if (event.type === "planned") {
        // A new set of runs (verify measures one fix at a time): keep the
        // finished board in the scrollback and start a new one.
        if (board !== undefined) print(board.lines(now(), target.color));
        board = new LiveBoard(event.runs, now());
      } else {
        board?.apply(event);
      }
      redraw();
    },
    log(text: string) {
      const body = text.endsWith("\n") ? text.slice(0, -1) : text;
      print(body.split("\n"));
      redraw();
    },
    async stop() {
      if (stopped) return;
      redraw();
      stopped = true;
      clearInterval(timer);
      instance.unmount();
      await instance.waitUntilExit();
    },
  };
}
