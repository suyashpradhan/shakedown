# 0049. A live view of runs, drawn with Ink

- Status: accepted
- Date: 2026-12-06

## Context

The spec asks for a live view in the terminal, built with Ink: "each task as a row, repeats as dots that turn into pass/fail marks, current step text, elapsed time, running cost". It also asks for no colours outside a terminal, and for Ctrl+C to stop gracefully, remove containers and keep partial results.

Before this step:
- **Progress was one line per event.** `▶ [3/24] task · model · repeat 2` on stderr as a run started, and a result line on stdout as it finished. With 24 runs, two at a time, a check scrolled about 50 lines, and the state of a task had to be pieced together from them.
- **Nothing was known while an agent worked.** The runner already read OpenCode's events as they arrived to enforce the step and spend limits (ADR 0046), but kept only the count and the cost.
- **Ctrl+C already worked.** `installSignalCleanup` removed every open sandbox and exited 130. Finished runs are saved as they finish.

## Decision

### What's shown

```
Running agents · 3 tasks · 9 runs
  current-temperature-berlin  ✓✓●  $ curl -s "https://api.open-meteo.com/v1/forecast?latitude=52.52…
  air-quality-pm25            ✓●·  fetch https://open-meteo.com/en/docs/air-quality-api
  marine-wave-height          ✗··
4 of 9 runs done · 2 running · 1m 05s · $0.0420
```

That's illustrative: the layout is the real code's, the values are made up.

- **A row per task, a mark per planned run**: `·` waiting, `●` running, `◐` being judged, then `✓` `✗` `!` `?` as in run lines. An experiment's two arms get a row each.
- **The row's text is the newest running agent's last tool call**, in a few words: a command's first line, a fetched URL, an edited file. Long text is cut at the terminal's width.
- **The last line**: runs done, runs going, time since this set of runs started, and cost so far. The cost includes running agents' cost as they spend it, and the judge's.
- **Above the board, printed once and left in the scrollback**: everything else. That's other phases' progress (writing tasks, analysis, fixes), warnings, and a line for each run that didn't pass, with its first reason. Passes show only as marks. When verify measures the next fix, the finished board moves up into the scrollback and a new one starts.

### When it's shown

- **Only when stderr is a terminal, and `CI` isn't set.** Pipes, files and CI logs keep one line per event, which can be read back and searched. Ink would print only its last frame there.
- **On stderr, because it's progress.** Results still go to stdout:
  - When stdout is a pipe, every run's line goes there as before.
  - When stdout is the same terminal, those lines go through the view instead. Anything written straight to the terminal would break Ink's frame.
- **With `--json` too**, on stderr, because stdout holds only the JSON.
- **Colour**: decided once, from the stream, as before (`hasColors()` honours `NO_COLOR` and `FORCE_COLOR`). The board's lines are coloured with `styleText`, not Ink's colour props, so there's one colour decision for the whole CLI.

### How

- **The runner reports progress.** `watchRunLimits` already reads each OpenCode event line. It now also calls `onProgress({modelCalls, costUsd, activity})` after each tool call and each model call. `describeToolCall` turns a tool call into the activity text. The sandbox only ever holds placeholder keys, so none can appear in it.
- **Two new run events.** `runAll` emits `planned`, with every run it will try, before any starts, so the board knows its rows. Each agent call emits `progress` events with the run's id.
- **The board is pure.** `LiveBoard` takes run events and returns lines of text. It's tested without a terminal.
- **Ink only draws.** `startLiveView` renders `<Static>` for the lines above, then the board, and redraws every second for the elapsed time.
- **`withLiveView(ctx, work)`** wraps `run`, `check` and `verify`. It gives `work` a context whose stderr (and stdout, on a shared terminal) prints through the view. `printRunEvent` sends run events to the board. Every other printer works unchanged.
- **Ctrl+C is unchanged.** Ink is started with `exitOnCtrlC: false` and never reads stdin, so SIGINT reaches the existing cleanup. The stop message prints above the board, the containers are removed, the last frame stays on screen, and the exit code is 130.
- **Loaded only when shown.** Ink and React take about 150 ms to import. `withLiveView` imports the view only when it turns it on, so `--version` and other commands start in 0.19 s, as before, not 0.32 s.

### Dependencies

`ink` 8.0.0 and `react` 19.3.1 (the oldest React ink 8 accepts), with `@types/react` 19.3.3 for development. They add 39 packages in all. The biggest is `yoga-layout`, Ink's flexbox engine.

## Alternatives considered

- **Redraw with ANSI codes, no dependencies.** It's possible for a few lines, but then Shakedown owns cursor movement, line wrapping, width changes and restoring the cursor on exit. Ink does all of that, the spec names it, and the dashboard (step 4.4) uses React too.
- **One screen for every phase**, a row each for writing tasks, analysis and fixes. It's more code, and those phases' details would stop scrolling into the history, where they're useful afterwards. Their lines are short and few.
- **Ink everywhere, including CI.** CI would get only the last frame, losing the record of what happened when.
- **A line for every finished run above the board.** It repeats what the marks show. Failures keep their line because it carries the reason.
- **Ink's own `<Text color>`.** Ink's colour library makes its own terminal check, which could disagree with ours about `NO_COLOR`.

## Consequences

- A check in a terminal is now a board with a short history above it, not a long scroll. The final summary (ADR 0048) prints after the board.
- There's always one blank line between the lines above and what comes next when no runs were planned. That's Ink's empty last frame. It separates the summary.
- The activity text comes from OpenCode's events. Another agent adapter has to give `onProgress` the same three things, or its rows show only marks.
- `runAll`'s event stream gained two kinds. Code that handled every other kind as "stopping" stopped compiling, which is how the one such place was found.
- First checked with scripted events in a real pseudo-terminal, including Ctrl+C. Then a real run (2026-12-06, the Open-Meteo example, `-r 2`): 6 of 6 passed in 48 s for $0.0101, and the last board stayed on screen above the summary. Ctrl+C hasn't been tried in a real run yet.
