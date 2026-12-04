import {
  analyzeCheck,
  calibrate,
  dockerVersion,
  findCheck,
  findGeneration,
  fixCheck,
  installSignalCleanup,
  labelRuns,
  loadConfig,
  loadConfigOrDefaults,
  loadTask,
  loadTasks,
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

/** Where the CLI writes. Tests pass in buffers instead of the real streams. */
export interface CliIo {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  /** Whether stdout may contain ANSI colors. Default: false. */
  color?: boolean;
}

export const processIo: CliIo = {
  stdout: (text) => process.stdout.write(text),
  stderr: (text) => process.stderr.write(text),
  // hasColors() is false when piped, and honors NO_COLOR and FORCE_COLOR.
  color: process.stdout.isTTY === true && process.stdout.hasColors(),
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
};

/** Shared by every command for one invocation. */
export interface CliContext {
  io: CliIo;
  deps: CliDeps;
  /** A command sets this to report its outcome; `run()` returns it. */
  exitCode: ExitCode;
}

export function createContext(io: CliIo = processIo, deps: CliDeps = defaultDeps): CliContext {
  return { io, deps, exitCode: ExitCode.Success };
}
