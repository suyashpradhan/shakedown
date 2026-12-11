import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type AgentProgress,
  type DockerCliOptions,
  ensureImage,
  makePlaceholder,
  OPENCODE_AGENT,
  type OpenCodeModel,
  type OpenCodeRunResult,
  PROXY_IMAGE,
  type ProxyConfigInput,
  RunEnvironment,
  runOpenCode,
  SANDBOX_WORKDIR,
  type Sandbox,
  servedRoute,
  sweepStaleResources,
  type WorkspaceFile,
} from "@shakedownhq/runner";
import {
  type AgentName,
  type AllowedMethod,
  type ExitReason,
  type Model,
  type RunMeta,
  SCHEMA_VERSION,
  type ShakedownConfig,
  ShakedownError,
  type Verdict,
} from "@shakedownhq/schemas";
import { throwIfAborted } from "./abort.js";
import { Allowlist, canonicalHost, parseAllowHost } from "./allowlist.js";
import { decideVerdict, parseHttpRecords, runChecks } from "./checks.js";
import type { LoadedConfig } from "./config.js";
import { aboutDuration, HostPauseWatch } from "./host-pause.js";
import { applyJudge, type JudgeInput, type RunJudge } from "./judge/judge.js";
import { openCodeModel, resolveModel } from "./model-providers.js";
import { newRunId, RunStore } from "./run-store.js";
import {
  PROFILE_REGISTRIES,
  profileImage,
  REGISTRY_HOSTS,
  REGISTRY_METHODS,
  taskProfile,
} from "./sandbox-profiles.js";
import type { ResolvedSecret } from "./secrets.js";
import type { Task } from "./tasks.js";
import { SHAKEDOWN_VERSION } from "./version.js";

// The orchestrator: expands tasks × agents × models × repeats into runs, runs
// a few at a time, and takes each one from an empty sandbox to a saved verdict
// (ADR 0024).

/** Each run uses two Docker networks, and Docker's default address pools hold a few dozen. */
export const MAX_CONCURRENCY = 8;
export const DEFAULT_CONCURRENCY = 2;

/**
 * The git baseline lives outside the workspace, so it isn't among the agent's
 * files and its git commands don't touch it. The agent could still find it in
 * its home folder; that would only spoil the diff, never the verdict.
 */
const BASELINE_GIT_DIR = "/home/node/.shakedown/baseline.git";
/** The diff kept with a run is cut at this size. */
const MAX_DIFF_BYTES = 1024 * 1024;

/** A docs page the proxy answers itself, in place of the live one (ADR 0042). */
export interface ServedPage {
  url: string;
  body: string;
  contentType: string;
}

/**
 * One side of an experiment (ADR 0042): what its runs see that the other
 * side's don't. Recorded in each run's `meta.json`.
 */
export interface RunArm {
  experiment: { id: string; fixId: string; arm: "baseline" | "fix" };
  /** Pages the proxy serves instead of fetching them, recorded with the arm's name. */
  serve?: readonly ServedPage[];
  /** Files added at the top of the workspace. */
  files?: readonly WorkspaceFile[];
}

export interface PlannedRun {
  task: Task;
  agent: AgentName;
  model: Model;
  repeatIndex: number;
  /** Set for an experiment's runs. */
  arm?: RunArm;
}

/**
 * Every task × agent × model × repeat, in that order of nesting. With arms,
 * each repeat runs once per arm, arms innermost: an experiment's two sides
 * alternate, so a change over time (the API, the model provider) affects both alike.
 */
export function planRuns(
  tasks: readonly Task[],
  config: LoadedConfig["config"],
  arms: readonly RunArm[] = [],
): PlannedRun[] {
  const plan: PlannedRun[] = [];
  for (const task of tasks) {
    for (const agent of config.agents) {
      for (const model of config.models) {
        for (let repeatIndex = 0; repeatIndex < config.repeats; repeatIndex++) {
          if (arms.length === 0) plan.push({ task, agent, model, repeatIndex });
          for (const arm of arms) plan.push({ task, agent, model, repeatIndex, arm });
        }
      }
    }
  }
  return plan;
}

/** What the orchestrator needs from an agent adapter. `runOpenCode` is one. */
export type AgentRunner = (
  sandbox: Sandbox,
  spec: {
    /** The model as OpenCode addresses it, with its provider entry (ADR 0070). */
    model: OpenCodeModel;
    prompt: string;
    timeoutMs: number;
    taskId: string;
    maxSteps?: number;
    maxUsd?: number;
    signal?: AbortSignal;
    onProgress?: (progress: AgentProgress) => void;
  },
) => Promise<
  Pick<
    OpenCodeRunResult,
    "agent" | "exitReason" | "steps" | "usage" | "errors" | "rawEvents" | "stopReason"
  >
>;

export interface FinishedRun {
  runId: string;
  run: PlannedRun;
  exitReason: ExitReason;
  verdict: Verdict;
  /** The agent's model cost. */
  costUsd: number;
  /** The judge's model cost; 0 when it didn't run or answered from the cache. */
  judgeCostUsd: number;
  durationMs: number;
}

export type RunEvent =
  /** Every run this call will try, in order, before any starts (ADR 0049). */
  | { type: "planned"; runs: readonly PlannedRun[] }
  | { type: "started"; runId: string; run: PlannedRun; position: number; total: number }
  /** The agent finished a tool call or a model call (ADR 0049). */
  | ({ type: "progress"; runId: string } & AgentProgress)
  /** The run passed its checks and the judge is reading it. */
  | { type: "judging"; runId: string }
  | ({ type: "finished"; position: number; total: number } & FinishedRun)
  /** No new runs will start: the budget is spent, or the provider refused the key. */
  | { type: "stopping"; reason: string }
  /** Something went wrong that doesn't change the run's verdict, e.g. a leftover container. */
  | { type: "warning"; runId: string; message: string };

export interface RunAllOptions {
  loaded: LoadedConfig;
  tasks: readonly Task[];
  /** From `resolveSecrets`: the model provider's key and the config's secrets. */
  secrets: readonly ResolvedSecret[];
  concurrency?: number;
  onEvent?: (event: RunEvent) => void;
  /** Default: OpenCode. Tests pass a scripted agent. */
  agent?: AgentRunner;
  /** Judges runs that pass their checks (ADR 0032). Default: no judge. */
  judge?: RunJudge;
  /** Extra Docker labels on every resource. */
  labels?: Readonly<Record<string, string>>;
  docker?: DockerCliOptions;
  /** An experiment's sides: each planned run runs once per arm (ADR 0042). */
  arms?: readonly RunArm[];
  /**
   * Stops everything: no run starts, runs going stop their agent and remove
   * their containers, and runAll throws ABORTED. Runs already finished stay saved.
   */
  signal?: AbortSignal;
  /** Notices the computer sleeping (ADR 0043). Default: one started for this call. Tests pass their own. */
  hostPause?: HostPauseWatch;
  /**
   * The whole budget the user set, when the agents get only a share of it
   * (a check keeps some for analysis and fixes). The stop message then names
   * both, so a $0.05 check doesn't say its budget was $0.045 (ADR 0085).
   */
  wholeBudgetUsd?: number;
}

export interface RunAllResult {
  runs: FinishedRun[];
  /** Planned runs that never started, and why. */
  skipped: number;
  stopReason?: string;
  /** The agents' model cost. */
  totalCostUsd: number;
  /** The judge's model cost. */
  totalJudgeCostUsd: number;
}

/**
 * Runs every planned run, at most `concurrency` at a time, and saves each to
 * `<outDir>/runs/<runId>/`.
 *
 * Stops starting new runs when the total budget is spent, or when the model
 * provider refuses the key (401, 402, 403): every later run would fail the
 * same way. Runs already going finish normally.
 *
 * @throws ShakedownError `DOCKER_UNAVAILABLE` or `IMAGE_BUILD_FAILED` when Docker fails,
 *   and `INTERNAL` for a bug such as a secret guard refusal. Runs already going
 *   finish and clean up first.
 */
export async function runAll(options: RunAllOptions): Promise<RunAllResult> {
  const concurrency = options.concurrency ?? DEFAULT_CONCURRENCY;
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > MAX_CONCURRENCY) {
    throw new ShakedownError("INVALID_ARGUMENT", `concurrency must be 1 to ${MAX_CONCURRENCY}`);
  }

  // Before Docker: a target on this machine without a usable port fails here, not in every run.
  for (const task of options.tasks) {
    for (const model of options.loaded.config.models) allowFor(task, model, options.loaded.config);
  }

  throwIfAborted(options.signal);
  // Before Docker: every task's toolchain has an image (custom needs a Dockerfile).
  const images = new Map(
    options.tasks.map((task) => {
      const profile = taskProfile(task.manifest, options.loaded.config);
      return [profile, profileImage(profile, options.loaded.config, options.loaded.path)];
    }),
  );

  throwIfAborted(options.signal);
  // Before anything starts: leftovers of crashed runs go, and every image
  // exists, so parallel runs don't race to build them.
  await sweepStaleResources(options.docker ? { docker: options.docker } : {});
  await ensureImage(PROXY_IMAGE, options.docker);
  for (const image of images.values()) await ensureImage(image, options.docker);

  const hostPause = options.hostPause ?? new HostPauseWatch().start();
  try {
    return await runPlan(options, concurrency, hostPause);
  } finally {
    if (options.hostPause === undefined) hostPause.stop();
  }
}

async function runPlan(
  options: RunAllOptions,
  concurrency: number,
  hostPause: HostPauseWatch,
): Promise<RunAllResult> {
  const { loaded, tasks, onEvent = () => {} } = options;
  const store = new RunStore(loaded.paths.outDir);
  const plan = planRuns(tasks, loaded.config, options.arms);
  onEvent({ type: "planned", runs: plan });
  const runs: FinishedRun[] = [];
  let next = 0;
  let totalCostUsd = 0;
  let totalJudgeCostUsd = 0;
  let stopReason: string | undefined;
  // Only when a planned run is still waiting: after the last one has started
  // there is nothing to stop, and "not starting more runs" would be wrong (ADR 0085).
  const stop = (reason: string) => {
    if (stopReason !== undefined || next >= plan.length) return;
    stopReason = reason;
    onEvent({ type: "stopping", reason });
  };

  // Set when a run fails in a way that would fail every run (Docker gone, a
  // secret guard refusal). The other workers stop starting runs, the runs
  // already going finish and clean up, and then the error is thrown.
  let fatal: { error: unknown } | undefined;

  const worker = async (): Promise<void> => {
    while (
      stopReason === undefined &&
      fatal === undefined &&
      options.signal?.aborted !== true &&
      next < plan.length
    ) {
      const position = ++next;
      const run = plan[position - 1];
      if (run === undefined) return;
      let finished: FinishedRun;
      try {
        finished = await runOne(run, {
          ...options,
          store,
          position,
          total: plan.length,
          onEvent,
          hostPause,
        });
      } catch (error) {
        fatal ??= { error };
        return;
      }
      runs.push(finished);
      onEvent({ type: "finished", position, total: plan.length, ...finished });

      totalCostUsd += finished.costUsd;
      totalJudgeCostUsd += finished.judgeCostUsd;
      if (totalCostUsd >= loaded.config.budget.maxUsdTotal) {
        stop(
          `${budgetName(loaded.config.budget.maxUsdTotal, options.wholeBudgetUsd)} is spent ($${totalCostUsd.toFixed(4)})`,
        );
      }
      const refusal = providerRefusal(finished);
      if (refusal !== undefined) stop(`the model provider refused the request: ${refusal}`);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, plan.length) }, worker));
  if (fatal !== undefined) throw fatal.error;
  throwIfAborted(options.signal);

  runs.sort((a, b) => plan.indexOf(a.run) - plan.indexOf(b.run));
  return {
    runs,
    skipped: plan.length - runs.length,
    ...(stopReason === undefined ? {} : { stopReason }),
    totalCostUsd,
    totalJudgeCostUsd,
  };
}

/**
 * The agent's error when the model provider refused the key or the account
 * (401, 402, 403). Only an infrastructure error's reasons are the agent's own
 * errors: a failed check's reasons quote the workspace and command output,
 * where "(403)" means nothing about the key.
 */
function providerRefusal(run: FinishedRun): string | undefined {
  if (run.exitReason !== "infra_error") return undefined;
  return run.verdict.reasons.find((r) => /\((401|402|403)\)/.test(r));
}

/** Why a run the computer slept through is an infrastructure error. */
export function hostPausedReason(pausedMs: number): string {
  return `Infrastructure error: the computer slept or paused for ${aboutDuration(pausedMs)} during the run, so the sandbox froze and the agent's connections and time ran out. The run says nothing about the docs.`;
}

interface RunOneContext extends RunAllOptions {
  hostPause: HostPauseWatch;
  store: RunStore;
  position: number;
  total: number;
  onEvent: (event: RunEvent) => void;
}

/** One run, from an empty sandbox to a saved verdict. Never throws for a run's own failure. */
async function runOne(run: PlannedRun, ctx: RunOneContext): Promise<FinishedRun> {
  const { task, model, repeatIndex, arm } = run;
  const runId = newRunId(task.manifest.id, repeatIndex, new Date(), arm?.experiment.arm);
  const started = Date.now();
  const startedAt = new Date(started).toISOString();
  const meta: RunMeta = {
    schemaVersion: SCHEMA_VERSION,
    runId,
    taskId: task.manifest.id,
    taskVersion: task.manifest.version,
    taskHash: task.hash,
    agent: { ...OPENCODE_AGENT },
    // Not the address or key name: a run's files can be shared (ADR 0058).
    model: {
      provider: model.provider,
      id: model.id,
      ...(model.price === undefined ? {} : { price: model.price }),
    },
    repeatIndex,
    configHash: ctx.loaded.hash,
    shakedownVersion: SHAKEDOWN_VERSION,
    startedAt,
    ...(arm === undefined ? {} : { experiment: { ...arm.experiment } }),
  };
  const writer = ctx.store.create(
    meta,
    ctx.secrets.map((s) => s.secret),
  );
  ctx.onEvent({ type: "started", runId, run, position: ctx.position, total: ctx.total });

  let env: RunEnvironment | undefined;
  let exitReason: ExitReason = "infra_error";
  let costUsd = 0;
  let verdict: Verdict;
  let judgeInput: JudgeInput | undefined;
  try {
    const { proxy, sandboxEnv } = networkPolicy(task, model, ctx, arm);
    const profile = taskProfile(task.manifest, ctx.loaded.config);
    env = await RunEnvironment.start({
      runId,
      proxy,
      env: sandboxEnv,
      sandboxImage: profileImage(profile, ctx.loaded.config, ctx.loaded.path),
      ...(task.fixturesDir === undefined ? {} : { workspace: task.fixturesDir }),
      ...(arm?.files === undefined ? {} : { files: arm.files }),
      ...(ctx.labels === undefined ? {} : { labels: ctx.labels }),
      ...(ctx.docker === undefined ? {} : { docker: ctx.docker }),
    });
    await baseline(env);

    const agent = ctx.agent ?? runOpenCode;
    const agentStarted = ctx.hostPause.now();
    const result = await agent(env, {
      model: openCodeModel(resolveModel(model)),
      prompt: task.prompt,
      timeoutMs: task.manifest.timeoutSec * 1000,
      taskId: task.manifest.id,
      // Enforced while the agent runs (ADR 0046).
      maxSteps: task.manifest.maxSteps,
      maxUsd: ctx.loaded.config.budget.maxUsdPerRun,
      onProgress: (progress) => ctx.onEvent({ type: "progress", runId, ...progress }),
      ...(ctx.signal === undefined ? {} : { signal: ctx.signal }),
    });
    // Stopped by the caller: the run is cut, not finished. It's left without
    // endedAt, like any run that didn't finish, and its containers go below.
    throwIfAborted(ctx.signal);
    exitReason = result.exitReason;
    costUsd = result.usage.costUsd;
    writer.writeMeta({ ...meta, agent: { ...result.agent } });
    writer.writeTrajectory(result.steps);
    writer.writeAgentRaw(result.rawEvents);

    // The agent's traffic, taken before checks run: a check's own requests aren't the agent's.
    const http = await copyRecords(env);
    const records = readRecords(http);
    writer.writeHttp(http);
    const results = await runChecks(task.manifest.checks, { sandbox: env, http: records });
    const workspaceDiff = await diff(env);
    writer.writeDiff(workspaceDiff);
    // From the agent's start to its checks' end: a pause in there froze the
    // sandbox and cut the agent's connections, whatever the checks then saw.
    const pausedMs = ctx.hostPause.pausedMs(agentStarted);
    if (pausedMs > 0) exitReason = "infra_error";
    verdict = decideVerdict({ runId, exitReason, checks: task.manifest.checks, results });
    if (pausedMs > 0) verdict = { ...verdict, reasons: [hostPausedReason(pausedMs)] };
    // Say which limit stopped it, in place of the generic "stopped" line.
    if (pausedMs === 0 && result.stopReason !== undefined && verdict.status === "incomplete") {
      verdict = { ...verdict, reasons: [result.stopReason, ...verdict.reasons.slice(1)] };
    }
    judgeInput = {
      manifest: task.manifest,
      prompt: task.prompt,
      steps: result.steps,
      http: records,
      diff: workspaceDiff,
      results,
    };
    if (exitReason === "infra_error" && result.errors.length > 0) {
      verdict = { ...verdict, reasons: [...verdict.reasons, ...result.errors] };
    }
  } catch (error) {
    // A broken Docker or a bug (a secret guard refusal is INTERNAL) isn't one
    // run's problem: stop everything. The run is left without endedAt, which
    // marks it as one that didn't finish.
    if (
      error instanceof ShakedownError &&
      (error.code === "DOCKER_UNAVAILABLE" ||
        error.code === "IMAGE_BUILD_FAILED" ||
        error.code === "ABORTED" ||
        error.code === "INTERNAL")
    ) {
      throw error;
    }
    if (!(error instanceof ShakedownError)) throw error;
    exitReason = "infra_error";
    verdict = {
      ...decideVerdict({ runId, exitReason, checks: task.manifest.checks, results: [] }),
      reasons: [`Infrastructure error: ${error.message}`],
    };
  } finally {
    await closeEnvironment(env, runId, ctx);
  }

  // The judge reads only passing runs, after the sandbox is gone: it needs
  // the run's record, not its containers.
  let judgeCostUsd = 0;
  if (ctx.judge !== undefined && verdict.status === "pass" && judgeInput !== undefined) {
    ctx.onEvent({ type: "judging", runId });
    const judged = await ctx.judge(judgeInput);
    if (judged.status === "judged") judgeCostUsd = judged.costUsd;
    verdict = applyJudge(verdict, judged);
  }
  writer.finish({ endedAt: new Date().toISOString(), exitReason }, verdict);
  return {
    runId,
    run,
    exitReason,
    verdict,
    costUsd,
    judgeCostUsd,
    durationMs: Date.now() - started,
  };
}

/**
 * A container or network left behind isn't the run's result: the run still
 * finishes with its verdict, and the next start-up's sweep removes the
 * leftovers. Anything else (Docker gone) is thrown as before.
 */
async function closeEnvironment(
  env: RunEnvironment | undefined,
  runId: string,
  ctx: RunOneContext,
): Promise<void> {
  try {
    await env?.close();
  } catch (error) {
    if (!(error instanceof ShakedownError && error.code === "CLEANUP_FAILED")) throw error;
    const hint = error.hint === undefined ? "" : ` ${error.hint}`;
    ctx.onEvent({ type: "warning", runId, message: `${error.message}.${hint}` });
  }
}

/**
 * What the run may reach, and with which keys:
 * - the model's host and port (`llm`), with its key;
 * - the task's docs site and API hosts (`target`);
 * - the config's `allowHosts` (`other`).
 * Each key's real value is sent only to its own hosts. The sandbox gets placeholders.
 * An experiment's served pages are answered by the proxy, labelled with the arm.
 * `localhost` is the user's machine, for the ports named (ADR 0071).
 */
function networkPolicy(task: Task, model: Model, ctx: RunOneContext, arm?: RunArm) {
  const allow = allowFor(task, model, ctx.loaded.config, arm);
  const serve = (arm?.serve ?? []).map((page) => {
    const { host, path } = servedRoute(page.url);
    return {
      host,
      path,
      contentType: page.contentType,
      body: page.body,
      label: arm?.experiment.arm ?? "served",
    };
  });

  const sandboxEnv: Record<string, string> = {};
  const secrets: ProxyConfigInput["secrets"] = ctx.secrets.map(({ secret, hosts }) => {
    const placeholder = makePlaceholder(secret.reveal());
    sandboxEnv[secret.name] = placeholder;
    return { name: secret.name, placeholder, value: secret.reveal(), hosts: [...hosts] };
  });
  const proxy: ProxyConfigInput = {
    allow: proxyAllowEntries(allow, ctx.secrets),
    secrets,
    serve,
  };
  return { proxy, sandboxEnv };
}

/**
 * The hosts and ports one run may reach (see `networkPolicy`).
 *
 * @throws ShakedownError `INVALID_CONFIG` for a target on this machine without a port of 1024 or above
 */
export function allowFor(
  task: Task,
  model: Model,
  config: Pick<ShakedownConfig, "allowHosts" | "sandbox">,
  arm?: RunArm,
): Allowlist {
  const allow = new Allowlist();
  const llm = resolveModel(model);
  allow.addUrl(llm.baseURL, "llm", `model ${model.id} (${llm.baseURL})`);
  const { target } = task.manifest;
  for (const url of [target.docsUrl, target.llmsTxtUrl, target.openApiUrl]) {
    if (url !== undefined) allow.addUrl(url, "target", `task ${task.manifest.id}'s ${url}`);
  }
  for (const host of task.manifest.hosts) {
    // A task's hosts carry no port; for this machine, allowHosts names them.
    if (canonicalHost(host) === "localhost") continue;
    allow.add(host, "target", undefined, `task ${task.manifest.id}'s host ${host}`);
  }
  for (const entry of config.allowHosts) {
    const { host, port } = parseAllowHost(entry);
    allow.add(host, "other", port, `allowHosts entry ${entry}`);
  }
  // The toolchain's package registry, read-only (ADR 0075).
  for (const host of PROFILE_REGISTRIES[taskProfile(task.manifest, config)]) {
    allow.add(
      host,
      "other",
      undefined,
      `the ${taskProfile(task.manifest, config)} registry ${host}`,
    );
  }
  for (const page of arm?.serve ?? []) allow.addUrl(page.url, "target", `served page ${page.url}`);
  return allow;
}

/**
 * The proxy's allow entries, each with the methods its host accepts: a key's
 * hosts as the config says (ADR 0069), and a package registry only reads,
 * whatever a key says, so an agent can never publish (ADR 0075).
 */
export function proxyAllowEntries(
  allow: Allowlist,
  secrets: readonly ResolvedSecret[],
): ProxyConfigInput["allow"] {
  const methods = hostMethods(secrets);
  return allow.entries().map((entry) => {
    const allowed = REGISTRY_HOSTS.has(entry.host) ? REGISTRY_METHODS : methods.get(entry.host);
    return allowed === undefined ? entry : { ...entry, methods: allowed };
  });
}

/**
 * The methods each key's hosts may receive (ADR 0069). A host no key names
 * isn't limited. A host two keys name gets what either allows: writes are an
 * explicit choice in the config, so one key's `"any"` is honoured.
 */
export function hostMethods(secrets: readonly ResolvedSecret[]): Map<string, AllowedMethod[]> {
  const unlimited = new Set<string>();
  const limited = new Map<string, Set<AllowedMethod>>();
  for (const { hosts, methods } of secrets) {
    for (const host of hosts) {
      if (methods === "any") {
        unlimited.add(host);
        continue;
      }
      const set = limited.get(host) ?? new Set<AllowedMethod>();
      for (const method of methods) set.add(method);
      limited.set(host, set);
    }
  }
  const result = new Map<string, AllowedMethod[]>();
  for (const [host, set] of limited) {
    if (!unlimited.has(host)) result.set(host, [...set]);
  }
  return result;
}

const git = (...args: string[]) => [
  "git",
  `--git-dir=${BASELINE_GIT_DIR}`,
  `--work-tree=${SANDBOX_WORKDIR}`,
  ...args,
];

/** Commits the starting files to a repository outside the workspace, for the diff afterwards. */
async function baseline(sandbox: Sandbox): Promise<void> {
  const script = [
    `git init -q --bare ${BASELINE_GIT_DIR}`,
    // Installed dependencies would swamp the diff.
    `echo node_modules/ > ${BASELINE_GIT_DIR}/info/exclude`,
    `${git("add", "-A").join(" ")}`,
    `${git("-c", "user.name=shakedown", "-c", "user.email=shakedown@localhost", "commit", "-q", "--allow-empty", "-m", "baseline").join(" ")}`,
  ].join(" && ");
  const result = await sandbox.exec(["sh", "-c", script], { timeoutMs: 60_000 });
  if (result.exitCode !== 0) {
    throw new ShakedownError(
      "SANDBOX_FAILED",
      `couldn't record the workspace baseline: ${result.stderr.trim()}`,
      { hint: "Run shakedown doctor to check Docker and the images, then try again." },
    );
  }
}

/**
 * Everything the agent changed, new files included, cut at 1 MB. The diff goes
 * to a file first: piped into `head`, a failing `git diff` would exit with
 * head's 0 and look like an empty diff.
 */
async function diff(sandbox: Sandbox): Promise<string> {
  const file = `${BASELINE_GIT_DIR}/workspace.diff`;
  const script = [
    git("add", "-A").join(" "),
    `${git("diff", "--cached", "--no-color").join(" ")} > ${file}`,
    `head -c ${MAX_DIFF_BYTES} ${file}`,
  ].join(" && ");
  const result = await sandbox.exec(["sh", "-c", script], { timeoutMs: 60_000 });
  return result.exitCode === 0 ? result.stdout : `(no diff: ${result.stderr.trim()})\n`;
}

/**
 * The agent's traffic shapes the recording, so a recording that won't parse is
 * this run's failure, not a reason to stop every run.
 */
function readRecords(text: string): ReturnType<typeof parseHttpRecords> {
  try {
    return parseHttpRecords(text);
  } catch (error) {
    throw new ShakedownError(
      "SANDBOX_FAILED",
      `the proxy's recording couldn't be read: ${error instanceof Error ? error.message : String(error)}`,
      {
        cause: error,
        hint: "Run shakedown doctor to check Docker and the images, then try again.",
      },
    );
  }
}

async function copyRecords(env: RunEnvironment): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), "shakedown-records-"));
  try {
    const file = join(dir, "http.jsonl");
    await env.copyRecords(file);
    return readFileSync(file, "utf8");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * A dollar amount for a message: at most four decimals, without trailing
 * zeros. Budgets can be computed shares, such as an experiment's part of the
 * total, and printed whole they read like $0.029166666666666664 (ADR 0084).
 */
/** "the total budget of $0.05", or "the agents' $0.045 share of the $0.05 budget". */
function budgetName(agentsUsd: number, wholeUsd: number | undefined): string {
  if (wholeUsd === undefined || wholeUsd <= agentsUsd)
    return `the total budget of $${usd(agentsUsd)}`;
  return `the agents' $${usd(agentsUsd)} share of the $${usd(wholeUsd)} budget`;
}

function usd(amount: number): string {
  return String(Number(amount.toFixed(4)));
}
