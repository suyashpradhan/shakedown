import { createInterface } from "node:readline";

/** Line input for interactive commands. Tests pass a scripted one instead. */
export interface Prompt {
  /** One line; `undefined` once input has ended (Ctrl+D) or Ctrl+C was pressed. */
  ask: (question: string) => Promise<string | undefined>;
  close: () => void;
}

/**
 * Reads answers from the terminal, or from whatever is piped in. Lines are
 * queued as they arrive: piped input (or a fast paste) delivers many lines at
 * once, and each must answer the next question, not be lost between them.
 */
export function openTerminalPrompt(
  input: NodeJS.ReadableStream = process.stdin,
  output: NodeJS.WritableStream = process.stdout,
): Prompt {
  const rl = createInterface({ input, output });
  const queued: string[] = [];
  const waiting: Array<(line: string | undefined) => void> = [];
  let closed = false;
  rl.on("line", (line) => {
    const next = waiting.shift();
    if (next === undefined) queued.push(line);
    else next(line);
  });
  rl.on("close", () => {
    closed = true;
    for (const next of waiting.splice(0)) next(undefined);
  });
  // Ctrl+C ends input like Ctrl+D: the command saves what's done and stops.
  rl.on("SIGINT", () => rl.close());
  return {
    ask: (question) => {
      // As the prompt, so line editing redraws the question instead of erasing it.
      rl.setPrompt(question);
      if (!closed) rl.prompt();
      if (queued.length > 0) return Promise.resolve(queued.shift());
      if (closed) return Promise.resolve(undefined);
      return new Promise((resolve) => waiting.push(resolve));
    },
    close: () => rl.close(),
  };
}
