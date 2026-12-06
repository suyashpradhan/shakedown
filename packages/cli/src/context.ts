import {
  analyzeCheck,
  calibrate,
  dockerVersion,
  type Fetch,
  findCheck,
  findGeneration,
  fixCheck,
  installSignalCleanup,
  labelRuns,
  loadConfig,
  loadConfigOrDefaults,
  loadTask,
  loadTasks,
  type RunEvent,
  readAnalysis,
  readCheck,
  readEnvFile,
  readFixes,
  resolveSecrets,
  reviewTasks,
  runAll,
  runCheckSession,
  runDoctor,
  runGeneration,
  verifyCheck,
} from "@shakedown-dev/core";
import { ExitCode } from "./exit-codes.js";
import { openTerminalPrompt, type Prompt } from "./prompt.js";
import { openBrowser, waitForStop } from "./view/open-browser.js";
import type { startViewServer } from "./view/server.js";

/** Where the CLI writes. Tests pass in buffers instead of the real streams. */
export interface CliIo {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  /** Whether stdout may contain ANSI colors. Default: false. */
  color?: boolean;
  /** Whether someone is there to answer a question: stdin and stdout are a terminal. Default: false. */
  interactive?: boolean;
  /** A terminal for the live view of runs (ADR 0049). Unset: one line per event. */
  live?: LiveTarget;
}

/** Where the live view draws: stderr, when it's a terminal and this isn't CI. */
export interface LiveTarget {
  stream: NodeJS.WriteStream;
  /** Whether the stream may contain ANSI colors. */
  color: boolean;
  /** stdout is the same terminal, so results must go through the view too. */
  stdoutIsTerminal: boolean;
}

/** The live view while it's on: run events go to its board. */
export interface LiveSink {
  update: (event: RunEvent) => void;
  /** Prints lines above the board, once. */
  log: (text: string) => void;
  stop: () => Promise<void>;
}

/** CI logs are files: they get one line per event, which can be read back and searched. */
export function inCi(env: NodeJS.ProcessEnv): boolean {
  const ci = env.CI;
  return ci !== undefined && ci !== "" && ci !== "0" && ci.toLowerCase() !== "false";
}

export const processIo: CliIo = {
  stdout: (text) => process.stdout.write(text),
  stderr: (text) => process.stderr.write(text),
  // hasColors() is false when piped, and honors NO_COLOR and FORCE_COLOR.
  color: process.stdout.isTTY === true && process.stdout.hasColors(),
  interactive: process.stdin.isTTY === true && process.stdout.isTTY === true,
  ...(process.stderr.isTTY === true && !inCi(process.env)
    ? {
        live: {
          stream: process.stderr,
          color: process.stderr.hasColors(),
          stdoutIsTerminal: process.stdout.isTTY === true,
        },
      }
    : {}),
};

/** The domain functions commands call. Tests replace them with stand-ins. */
export interface CliDeps {
  runDoctor: typeof runDoctor;
  loadConfig: typeof loadConfig;
  loadTask: typeof loadTask;
  loadTasks: typeof loadTasks;
  readEnvFile: typeof readEnvFile;
  resolveSecrets: typeof resolveSecrets;
  runAll: typeof runAll;
  installSignalCleanup: typeof installSignalCleanup;
  loadConfigOrDefaults: typeof loadConfigOrDefaults;
  runGeneration: typeof runGeneration;
  runCheckSession: typeof runCheckSession;
  dockerVersion: typeof dockerVersion;
  labelRuns: typeof labelRuns;
  calibrate: typeof calibrate;
  findGeneration: typeof findGeneration;
  reviewTasks: typeof reviewTasks;
  findCheck: typeof findCheck;
  readCheck: typeof readCheck;
  analyzeCheck: typeof analyzeCheck;
  readAnalysis: typeof readAnalysis;
  fixCheck: typeof fixCheck;
  readFixes: typeof readFixes;
  verifyCheck: typeof verifyCheck;
  openPrompt: () => Prompt;
  startViewServer: typeof startViewServer;
  openBrowser: (url: string) => Promise<boolean>;
  /** Resolves when `shakedown view` should stop: Ctrl+C or SIGTERM. */
  waitForStop: () => Promise<void>;
  /** How `share` and `unshare` reach the share service. */
  fetch: Fetch;
}

export const defaultDeps: CliDeps = {
  runDoctor,
  loadConfig,
  loadTask,
  loadTasks,
  readEnvFile,
  resolveSecrets,
  runAll,
  installSignalCleanup,
  loadConfigOrDefaults,
  runGeneration,
  runCheckSession,
  dockerVersion,
  labelRuns,
  calibrate,
  findGeneration,
  reviewTasks,
  findCheck,
  readCheck,
  analyzeCheck,
  readAnalysis,
  fixCheck,
  readFixes,
  verifyCheck,
  openPrompt: openTerminalPrompt,
  // Hono loads only for `shakedown view`.
  startViewServer: async (options) => (await import("./view/server.js")).startViewServer(options),
  openBrowser,
  waitForStop,
  fetch: (input, init) => fetch(input, init),
};

/** Shared by every command for one invocation. */
export interface CliContext {
  /** In `--json` mode its stdout is muted and colorless: only the JSON goes to stdout. */
  io: CliIo;
  deps: CliDeps;
  /** A command sets this to report its outcome; `run()` returns it. */
  exitCode: ExitCode;
  /** Set with `--json`: the real stdout, for the one JSON document (ADR 0048). */
  jsonOut?: (text: string) => void;
  /** When the command started, for `durationMs`. */
  startedAt: number;
  /** Set inside `withLiveView` while the live view is on. */
  live?: LiveSink & { stdoutIsTerminal: boolean };
}

export function createContext(
  io: CliIo = processIo,
  deps: CliDeps = defaultDeps,
  options: { json?: boolean; now?: () => number } = {},
): CliContext {
  const startedAt = (options.now ?? Date.now)();
  if (options.json !== true) return { io, deps, exitCode: ExitCode.Success, startedAt };
  return {
    // The live view stays on stderr; results never go through it, only the JSON.
    io: {
      stdout: () => {},
      stderr: io.stderr,
      color: false,
      // A question would land in the JSON on stdout: nothing is asked.
      interactive: false,
      ...(io.live === undefined ? {} : { live: { ...io.live, stdoutIsTerminal: false } }),
    },
    deps,
    exitCode: ExitCode.Success,
    jsonOut: io.stdout,
    startedAt,
  };
}
