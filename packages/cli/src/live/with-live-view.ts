import type { CliContext } from "../context.js";

/**
 * Runs `work` with the live view on, when the context has a terminal for it
 * (ADR 0049); otherwise just runs it, and progress stays one line per event.
 *
 * While it's on, nothing may write to the terminal behind Ink's back: the
 * context `work` gets sends its stderr lines, and its stdout lines when stdout
 * is the same terminal, to the view, which prints them above the board. When
 * stdout is a pipe or a file, results still go there as they come.
 */
export async function withLiveView<T>(
  ctx: CliContext,
  work: (ctx: CliContext) => Promise<T>,
): Promise<T> {
  const target = ctx.io.live;
  if (target === undefined) return work(ctx);
  // Ink and React take about 150 ms to load: only commands that show the view pay for it.
  const { startLiveView } = await import("./view.js");
  const view = startLiveView(target);
  const shared = target.stdoutIsTerminal;
  const live: CliContext = {
    ...ctx,
    io: {
      stdout: shared ? view.log : ctx.io.stdout,
      stderr: view.log,
      color: shared ? target.color : (ctx.io.color ?? false),
    },
    live: { ...view, stdoutIsTerminal: shared },
  };
  try {
    return await work(live);
  } finally {
    await view.stop();
  }
}
