// Public API of @shakedownhq/core. Schemas are re-exported so users only
// ever need to install and import this one package.

// The CLI installs this around `runAll`, so Ctrl+C removes a run's containers.
export {
  type AgentProgress,
  dockerVersion,
  installSignalCleanup,
  type SignalCleanupOptions,
} from "@shakedownhq/runner";
export * from "@shakedownhq/schemas";
export {
  ANALYSIS_CONCURRENCY,
  ANALYSIS_FILE,
  type AnalysisEvent,
  type AnalyzeCheckOptions,
  analyzeCheck,
  type CheckAnalysisResult,
  findCheck,
  readCheck,
} from "./analyze/analysis.js";
export {
  CLASSIFIER_LIMITS,
  CLASSIFIER_SYSTEM,
  type ClassifierWire,
  ClassifierWireSchema,
  type ClassifyInput,
  classifierPrompt,
  createClassifier,
  DEFAULT_CLASSIFIER_MODEL,
  interpretClassification,
  pagesFor,
  type RunClassifier,
  type ShownPage,
} from "./analyze/classifier.js";
export {
  type Clustered,
  type ClusterOptions,
  clusterFindings,
  groupOf,
} from "./analyze/findings.js";
export { pageKey } from "./analyze/page-key.js";
export { classifyByRules, type RuleId, type RuleInput, type RuleMatch } from "./analyze/rules.js";
export {
  GUESSED_PASS_CREDIT,
  guessedFirst,
  shakedownScore,
  WORKED_AROUND_PASS_CREDIT,
} from "./analyze/score.js";
export {
  checkKind,
  loadRunSummary,
  requestSteps,
  SUMMARY_LIMITS,
  type SummarizeInput,
  summarizeRun,
} from "./analyze/summary.js";
export {
  type WorkedAround,
  type WorkedAroundInput,
  workedAround,
} from "./analyze/worked-around.js";
export {
  type CheckOptions,
  type CheckPhase,
  createShakedown,
  MAX_CHECK_MODELS,
  MAX_CHECK_REPEATS,
  type RunPurpose,
  type Shakedown,
  type ShakedownEvent,
  type ShakedownOptions,
  type ShakedownReport,
} from "./api.js";
export { agreement, compareLabels, labelMismatches, type Pair } from "./calibration/agreement.js";
export { assembleSet, buildCalibrationSet, type CollectedRun } from "./calibration/build.js";
export { type CalibrateEvent, calibrate } from "./calibration/calibrate.js";
export { type LabelIo, type LabelOutcome, labelRuns } from "./calibration/label.js";
export { EXAMPLE_SOLUTION_COMMANDS, PLANTED_RUNS } from "./calibration/planted.js";
export {
  CALIBRATION_FILES,
  calibrationTask,
  copyRunInto,
  DEFAULT_CALIBRATION_DIR,
  judgeInputFor,
  readCalibrationSet,
  readLabels,
} from "./calibration/set.js";
export {
  COMMITTED_TASKS_MODEL,
  rebaseTask,
  recordCommittedTasks,
} from "./check-session/committed.js";
export { docsPageOf, docsPagesRead } from "./check-session/docs-reads.js";
export {
  ANALYSIS_BUDGET_SHARE,
  CHECK_FILE,
  CHECK_FIX_LIMIT,
  CHECKS_DIR,
  type CheckSessionEvent,
  type CheckSessionResult,
  DEFAULT_AGENT_MODEL,
  DEFAULT_CHECK_BUDGET_USD,
  DEFAULT_CHECK_REPEATS,
  FIX_BUDGET_SHARE,
  JUDGE_BUDGET_SHARE,
  type RunCheckSessionOptions,
  runCheckSession,
  splitBudget,
  summarize,
} from "./check-session/session.js";
export {
  type CheckContext,
  decideVerdict,
  MAX_MATCH_BYTES,
  parseHttpRecords,
  runCheck,
  runChecks,
  type VerdictInput,
} from "./checks.js";
export {
  CONFIG_FILE_NAMES,
  defineConfig,
  type LoadedConfig,
  loadConfig,
  loadConfigOrDefaults,
  readDataConfig,
} from "./config.js";
export { CONFIG_SCHEMA_URL, configJsonSchema } from "./config-json-schema.js";
export {
  DEFAULT_MAX_PAGES,
  DEFAULT_READ_CONCURRENCY,
  DocsScope,
  MAX_MAX_PAGES,
  NARROW_READ_PAGES,
  type NarrowRead,
  narrowRead,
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
export { liftBetween, outcomeOf, wilson } from "./experiment/stats.js";
export {
  agentsMarker,
  type CheckExperimentsResult,
  EXPERIMENTS_FILE,
  type ExperimentPlan,
  experimentFor,
  fixHash,
  planExperiment,
  readExperiments,
  SERVED_CONTENT_TYPE,
  selectFixes,
  VERIFY_REPEATS,
  type VerifyCheckOptions,
  type VerifyEvent,
  verifyCheck,
} from "./experiment/verify.js";
export { type AppliedEdits, addedText, applyEdits, docsDiff, sharedPhrase } from "./fix/edits.js";
export {
  checkDocsFix,
  checkErrorFix,
  createFixer,
  DEFAULT_FIXER_MODEL,
  type DocsFixWire,
  DocsFixWireSchema,
  docsFixerSystem,
  ERROR_FIXER_SYSTEM,
  type ErrorFixWire,
  ErrorFixWireSchema,
  FIXER_LIMITS,
  type Fixer,
  type FixInput,
  type FixPlan,
  type FixTaskContext,
  fixerPrompt,
  fixId,
  fixPagesFor,
  patchable,
  planFix,
  type ShownFixPage,
} from "./fix/fixer.js";
export {
  type CheckFixesResult,
  FIX_CONCURRENCY,
  FIXES_FILE,
  type FixCheckOptions,
  type FixEvent,
  fixCheck,
  readAnalysis,
  readFixes,
  readSolution,
  selectFindings,
} from "./fix/fixes.js";
export {
  GENERATED_DIR,
  GENERATION_FILE,
  type GenerationEvent,
  type GenerationResult,
  newGenerationId,
  PAGES_FILE,
  type RunGenerationOptions,
  runGeneration,
} from "./generate/generation.js";
export {
  DEFAULT_GENERATOR_MODEL,
  DEFAULT_TASK_COUNT,
  type GeneratedTask,
  type GenerateEvent,
  type GenerateTasksOptions,
  type GenerateTasksResult,
  generateTasks,
  MAX_TASK_COUNT,
  type RejectedTask,
  type RepairResult,
  type RepairTaskOptions,
  repairTask,
  type TaskDraft,
} from "./generate/generator.js";
export type { KeyInfo } from "./generate/prompts.js";
export {
  type CommandOutput,
  type Proof,
  type ProveTasksOptions,
  proveTasks,
  referenceAgent,
  taskYaml,
  writeTaskFolder,
} from "./generate/prove.js";
export {
  describeTask,
  findGeneration,
  REVIEW_FILE,
  type ReviewIo,
  type ReviewOutcome,
  readGeneration,
  readReview,
  reviewTasks,
  solutionFor,
} from "./generate/review.js";
export type { SolutionFile, ValidTask } from "./generate/validate.js";
export {
  type HelperModel,
  helperGateway,
  helperModelId,
  productKeys,
  resolveHelper,
} from "./helper-model.js";
export {
  aboutDuration,
  HOST_PAUSE_GAP_MS,
  HOST_PAUSE_SLACK_MS,
  HOST_PAUSE_TICK_MS,
  type HostPause,
  HostPauseWatch,
  type HostPauseWatchOptions,
} from "./host-pause.js";
export {
  buildEvidence,
  dropNoisyFiles,
  EVIDENCE_LIMITS,
  type Evidence,
  type EvidenceInput,
} from "./judge/evidence.js";
export {
  applyJudge,
  createJudge,
  criteriaFor,
  interpretAnswer,
  JUDGE_SYSTEM,
  type JudgeInput,
  type JudgeWire,
  JudgeWireSchema,
  judgePrompt,
  type RunJudge,
} from "./judge/judge.js";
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
  costFromPrice,
  DEFAULT_HELPER_MODEL,
  describePrice,
  helperModelOf,
  isLoopback,
  MODEL_PRESETS,
  type ModelWire,
  modelKeys,
  modelsFromIds,
  openCodeModel,
  type ResolvedModel,
  resolveModel,
} from "./model-providers.js";
export {
  type AgentRunner,
  DEFAULT_CONCURRENCY,
  type FinishedRun,
  hostPausedReason,
  MAX_CONCURRENCY,
  type PlannedRun,
  planRuns,
  type RunAllOptions,
  type RunAllResult,
  type RunArm,
  type RunEvent,
  runAll,
  type ServedPage,
} from "./orchestrator.js";
export { listReports, readReport, readRunDetail } from "./report/bundle.js";
export {
  createRedactor,
  type RedactionKind,
  type Redactor,
  type RedactorOptions,
} from "./report/redact.js";
export {
  buildShareBundle,
  readShareBundle,
  type ShareOptions,
  shareRunIds,
  slimModelExchange,
  slimRegistryExchange,
  type WrittenShare,
  writeShareBundle,
} from "./report/share.js";
export {
  type DeleteOptions,
  deleteShare,
  type Fetch,
  readUpload,
  removeUpload,
  resolveShareServer,
  type SavedUpload,
  SavedUploadSchema,
  SHARE_URL_ENV,
  saveUpload,
  shareIdFrom,
  type UploadOptions,
  uploadShare,
} from "./report/share-client.js";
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
  knownSecrets,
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
