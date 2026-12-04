// Public API of @shakedown-dev/core. Schemas are re-exported so users only
// ever need to install and import this one package.

// The CLI installs this around `runAll`, so Ctrl+C removes a run's containers.
export { installSignalCleanup, type SignalCleanupOptions } from "@shakedown-dev/runner";
export * from "@shakedown-dev/schemas";
export {
  type CheckContext,
  decideVerdict,
  MAX_MATCH_BYTES,
  parseHttpRecords,
  runCheck,
  runChecks,
  type VerdictInput,
} from "./checks.js";
export { CONFIG_FILE_NAMES, defineConfig, type LoadedConfig, loadConfig } from "./config.js";
export {
  DEFAULT_MAX_PAGES,
  DEFAULT_READ_CONCURRENCY,
  DocsScope,
  MAX_MAX_PAGES,
  type ReadDocsOptions,
  readDocs,
} from "./docs/reader.js";
export {
  compareVersions,
  type DoctorCheck,
  type DoctorOptions,
  type DoctorStatus,
  MIN_NODE_VERSION,
  runDoctor,
} from "./doctor.js";
export {
  DEFAULT_GENERATOR_MODEL,
  DEFAULT_TASK_COUNT,
  type GenerateEvent,
  type GenerateTasksOptions,
  type GenerateTasksResult,
  generateTasks,
  MAX_TASK_COUNT,
  type RejectedTask,
} from "./generate/generator.js";
export type { KeyInfo } from "./generate/prompts.js";
export type { GeneratedTask, SolutionFile } from "./generate/validate.js";
export {
  LLM_CACHE_VERSION,
  LlmGateway,
  type LlmGatewayOptions,
  type LlmUsage,
  OPENROUTER_BASE_URL,
  type StructuredRequest,
  type StructuredResult,
} from "./llm-gateway.js";
export {
  type AgentRunner,
  DEFAULT_CONCURRENCY,
  type FinishedRun,
  MAX_CONCURRENCY,
  type PlannedRun,
  planRuns,
  type RunAllOptions,
  type RunAllResult,
  type RunEvent,
  runAll,
} from "./orchestrator.js";
export {
  newRunId,
  RUN_FILES,
  type RunFile,
  type RunListing,
  RunStore,
  RunWriter,
} from "./run-store.js";
export {
  inspectSecrets,
  MODEL_PROVIDERS,
  type ResolvedSecret,
  readEnvFile,
  resolveSecrets,
  Secret,
  type SecretStatus,
} from "./secrets.js";
export {
  FIXTURES_DIR,
  loadTask,
  loadTasks,
  PROMPT_FILE,
  TASK_FILE,
  type Task,
} from "./tasks.js";
export { SHAKEDOWN_VERSION } from "./version.js";
