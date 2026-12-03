export {
  installSignalCleanup,
  type SignalCleanupOptions,
  type SweepOptions,
  type SweepResult,
  sweepStaleResources,
} from "./cleanup.js";
export {
  type DockerCliOptions,
  type DockerResult,
  type DockerVersion,
  type RunDockerOptions,
  dockerVersion,
  runDocker,
} from "./docker.js";
export {
  ensureImage,
  type ImageSpec,
  imageExists,
  imageRef,
  PROXY_IMAGE,
  SANDBOX_IMAGE,
} from "./images.js";
export { DOCKER_LABEL_PREFIX } from "./labels.js";
export {
  makePlaceholder,
  PROXY_CA_CERT_PATH,
  PROXY_CONFIG_PATH,
  PROXY_HOSTNAME,
  PROXY_PORT,
  PROXY_READY_LINE,
  PROXY_RECORDS_PATH,
  type ProxyConfig,
  type ProxyConfigInput,
  ProxyConfigSchema,
} from "./proxy.js";
export {
  closeAllRunEnvironments,
  DEFAULT_LIMITS,
  type ExecOptions,
  type ExecResult,
  HOST_LABEL,
  openRunEnvironments,
  PID_LABEL,
  type ResourceLimits,
  ROLE_LABEL,
  RUN_LABEL,
  RunEnvironment,
  type RunEnvironmentSpec,
  withRunEnvironment,
} from "./run-environment.js";
export {
  OPENCODE_VERSION,
  SANDBOX_CA_CERT_PATH,
  SANDBOX_PROXY_URL,
  SANDBOX_USER,
  SANDBOX_WORKDIR,
} from "./sandbox.js";
export { createTar, type TarEntry, tarEntriesFromDirectory } from "./tar.js";
