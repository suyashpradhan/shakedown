import { randomBytes } from "node:crypto";
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import {
  type HttpExchange,
  PathSafeIdSchema,
  type RunMeta,
  RunMetaSchema,
  SCHEMA_VERSION,
  ShakedownError,
  type TrajectoryStep,
  TrajectoryStepSchema,
  type Verdict,
  VerdictSchema,
} from "@shakedown-dev/schemas";
import { parseHttpRecords } from "./checks.js";
import type { Secret } from "./secrets.js";

// The run store: each run is a folder of files under `<outDir>/runs/<runId>/`,
// and the files are the source of truth (ADR 0023). There is no index yet:
// listing reads every run's meta.json, which is fast at Phase 1's scale.
//
// Three guarantees:
// 1. A file is either absent or complete: written to a temporary name,
//    flushed to disk, then renamed over the target.
// 2. No file is written if it contains the value of a secret, whatever the
//    caller passes: a last line of defence behind placeholders.
// 3. A file from a newer Shakedown is refused with a clear message, rather
//    than half-read.

/** The files of a run folder. See docs/report-format.md. */
export const RUN_FILES = {
  meta: "meta.json",
  trajectory: "trajectory.jsonl",
  agentRaw: "agent-raw.jsonl",
  http: "http.jsonl",
  diff: "workspace.diff",
  verdict: "verdict.json",
} as const;
export type RunFile = (typeof RUN_FILES)[keyof typeof RUN_FILES];

/**
 * A new run id: sortable by time, readable, and unique.
 * E.g. `20261203-174512-current-temperature-r0-9f2c`.
 */
export function newRunId(taskId: string, repeatIndex: number, now = new Date()): string {
  const stamp = now.toISOString().slice(0, 19).replace(/[-:]/g, "").replace("T", "-");
  return PathSafeIdSchema.parse(
    `${stamp}-${taskId}-r${repeatIndex}-${randomBytes(2).toString("hex")}`,
  );
}

export interface RunListing {
  runId: string;
  /** Absent when the folder couldn't be read; then `problem` says why. */
  meta?: RunMeta;
  /** Absent while the run is in progress, or if it never finished. */
  verdict?: Verdict;
  problem?: string;
}

export class RunStore {
  /** The output folder, e.g. `<project>/.shakedown`. */
  readonly root: string;
  readonly runsDir: string;

  constructor(root: string) {
    this.root = root;
    this.runsDir = join(root, "runs");
  }

  runDir(runId: string): string {
    return join(this.runsDir, checkRunId(runId));
  }

  /**
   * Creates the run's folder and writes its first `meta.json` (no `endedAt`
   * yet). Fails if a run with this id already exists.
   *
   * @param secrets Real values that must never be written; every write is checked.
   */
  create(meta: RunMeta, secrets: readonly Secret[] = []): RunWriter {
    const parsed = RunMetaSchema.parse(meta);
    this.#ensureRoot();
    const dir = this.runDir(parsed.runId);
    try {
      // Not recursive: if the folder exists, another run has this id.
      mkdirSync(dir, { mode: 0o700 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") {
        throw new ShakedownError("INTERNAL", `run ${parsed.runId} already exists`, {
          cause: error,
        });
      }
      throw error;
    }
    const writer = new RunWriter(dir, parsed, secrets);
    writer.writeMeta(parsed);
    return writer;
  }

  /** Every run, oldest first. A folder that can't be read is listed with its problem, not thrown. */
  list(): RunListing[] {
    if (!existsSync(this.runsDir)) return [];
    const listings = readdirSync(this.runsDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && PathSafeIdSchema.safeParse(entry.name).success)
      .map((entry): RunListing => {
        try {
          const run = this.read(entry.name);
          return {
            runId: entry.name,
            meta: run.meta,
            ...(run.verdict ? { verdict: run.verdict } : {}),
          };
        } catch (error) {
          return { runId: entry.name, problem: (error as Error).message };
        }
      });
    return listings.sort(
      (a, b) =>
        (a.meta?.startedAt ?? "").localeCompare(b.meta?.startedAt ?? "") ||
        a.runId.localeCompare(b.runId),
    );
  }

  /**
   * A run's metadata and verdict.
   *
   * @throws ShakedownError `RUN_UNREADABLE`
   */
  read(runId: string): { meta: RunMeta; verdict?: Verdict } {
    const dir = this.runDir(runId);
    const meta = readJson(join(dir, RUN_FILES.meta), RunMetaSchema);
    const verdictPath = join(dir, RUN_FILES.verdict);
    const verdict = existsSync(verdictPath) ? readJson(verdictPath, VerdictSchema) : undefined;
    return verdict ? { meta, verdict } : { meta };
  }

  /** @throws ShakedownError `RUN_UNREADABLE` */
  readTrajectory(runId: string): TrajectoryStep[] {
    return readJsonl(join(this.runDir(runId), RUN_FILES.trajectory), TrajectoryStepSchema);
  }

  /** The proxy's records for the run; empty if there are none. */
  readHttp(runId: string): HttpExchange[] {
    const path = join(this.runDir(runId), RUN_FILES.http);
    return existsSync(path) ? parseHttpRecords(readFileSync(path, "utf8")) : [];
  }

  /**
   * The output folder can hold recorded HTTP traffic, so it ignores itself
   * in git: nothing is committed by accident, even without a .gitignore entry.
   */
  #ensureRoot(): void {
    mkdirSync(this.runsDir, { recursive: true, mode: 0o700 });
    const gitignore = join(this.root, ".gitignore");
    if (!existsSync(gitignore)) {
      writeFileSync(gitignore, "# Written by Shakedown: run artifacts are never committed.\n*\n");
    }
  }
}

/** Writes one run's files. Each write is atomic and checked for secret values. */
export class RunWriter {
  readonly dir: string;
  readonly runId: string;
  #meta: RunMeta;
  readonly #secrets: readonly Secret[];

  constructor(dir: string, meta: RunMeta, secrets: readonly Secret[]) {
    this.dir = dir;
    this.runId = meta.runId;
    this.#meta = meta;
    this.#secrets = secrets;
  }

  path(file: RunFile): string {
    return join(this.dir, file);
  }

  writeMeta(meta: RunMeta): void {
    const parsed = RunMetaSchema.parse(meta);
    if (parsed.runId !== this.runId) {
      throw new ShakedownError(
        "INTERNAL",
        `meta.json for ${parsed.runId} written to run ${this.runId}`,
      );
    }
    this.#meta = parsed;
    this.#write(RUN_FILES.meta, json(parsed));
  }

  writeTrajectory(steps: readonly TrajectoryStep[]): void {
    steps.forEach((step, i) => {
      if (step.index !== i) {
        throw new ShakedownError("INTERNAL", `trajectory step ${i} has index ${step.index}`);
      }
    });
    this.#write(RUN_FILES.trajectory, jsonl(steps.map((s) => TrajectoryStepSchema.parse(s))));
  }

  /** The agent's own output, exactly as printed. */
  writeAgentRaw(text: string): void {
    this.#write(RUN_FILES.agentRaw, text);
  }

  /** The proxy's `http.jsonl`, validated line by line before it's kept. */
  writeHttp(text: string): void {
    parseHttpRecords(text);
    this.#write(RUN_FILES.http, text);
  }

  writeDiff(text: string): void {
    this.#write(RUN_FILES.diff, text);
  }

  /**
   * Writes the verdict, then completes `meta.json` with when and how the run
   * ended. meta.json goes last: a run whose meta has `endedAt` is complete.
   */
  finish(end: Pick<RunMeta, "endedAt" | "exitReason">, verdict: Verdict): void {
    const parsed = VerdictSchema.parse(verdict);
    if (parsed.runId !== this.runId) {
      throw new ShakedownError(
        "INTERNAL",
        `verdict for ${parsed.runId} written to run ${this.runId}`,
      );
    }
    this.#write(RUN_FILES.verdict, json(parsed));
    this.writeMeta({ ...this.#meta, ...end });
  }

  #write(file: RunFile, text: string): void {
    for (const secret of this.#secrets) {
      const value = secret.reveal();
      if (value !== "" && text.includes(value)) {
        throw new ShakedownError(
          "INTERNAL",
          `refused to write ${file} for run ${this.runId}: it contains the value of ${secret.name}`,
          { hint: "This is a bug in Shakedown: please report it. Nothing was written." },
        );
      }
    }
    writeAtomic(join(this.dir, file), text);
  }
}

/**
 * Write to a temporary file in the same folder, flush it to disk, then rename
 * it over the target. A rename within a filesystem is atomic, so a reader (or
 * a crash) sees the old file or the new one, never half of one.
 */
function writeAtomic(path: string, text: string): void {
  const temporary = `${path}.${process.pid}-${randomBytes(4).toString("hex")}.tmp`;
  const fd = openSync(temporary, "wx", 0o600);
  try {
    writeSync(fd, text);
    fsyncSync(fd);
  } catch (error) {
    closeSync(fd);
    rmSync(temporary, { force: true });
    throw error;
  }
  closeSync(fd);
  renameSync(temporary, path);
}

function json(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

function jsonl(values: readonly unknown[]): string {
  return values.map((v) => `${JSON.stringify(v)}\n`).join("");
}

function checkRunId(runId: string): string {
  const parsed = PathSafeIdSchema.safeParse(runId);
  if (!parsed.success) {
    throw new ShakedownError("INVALID_ARGUMENT", `${JSON.stringify(runId)} is not a run id`);
  }
  return parsed.data;
}

function unreadable(path: string, why: string, options: { hint?: string; cause?: unknown } = {}) {
  return new ShakedownError("RUN_UNREADABLE", `${path}: ${why}`, options);
}

/** Refuses a file from a newer Shakedown before the schema rejects it less helpfully. */
function checkVersion(path: string, value: unknown): void {
  const version = (value as { schemaVersion?: unknown } | null)?.schemaVersion;
  if (typeof version === "number" && version > SCHEMA_VERSION) {
    throw unreadable(
      path,
      `written by a newer Shakedown (schema version ${version}; this version reads up to ${SCHEMA_VERSION})`,
      { hint: "Upgrade Shakedown to read this run." },
    );
  }
}

/** What the readers need from a schema: zod's safeParse, without depending on zod here. */
interface Schema<T> {
  safeParse(value: unknown): { success: true; data: T } | { success: false; error: unknown };
}

function readJson<T>(path: string, schema: Schema<T>): T {
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw unreadable(
      path,
      (error as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "not valid JSON",
      {
        cause: error,
      },
    );
  }
  checkVersion(path, value);
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw unreadable(path, "doesn't match the schema", { cause: parsed.error });
  return parsed.data;
}

function readJsonl<T>(path: string, schema: Schema<T>): T[] {
  if (!existsSync(path)) throw unreadable(path, "missing");
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line, i) => {
      let value: unknown;
      try {
        value = JSON.parse(line);
      } catch (error) {
        throw unreadable(path, `line ${i + 1} is not valid JSON`, { cause: error });
      }
      const parsed = schema.safeParse(value);
      if (!parsed.success) {
        throw unreadable(path, `line ${i + 1} doesn't match the schema`, { cause: parsed.error });
      }
      return parsed.data;
    });
}
