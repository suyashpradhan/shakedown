/**
 * Prefix for the labels Shakedown puts on every Docker resource it creates
 * (networks, containers, volumes), e.g. `io.github.suyashpradhan.shakedown.run=<runId>`.
 * Cleanup finds leftovers by this label, including after a crash.
 *
 * Docker asks third-party tools to use the reverse DNS of a domain they control.
 * `suyashpradhan.github.io` is controlled by the project owner (see ADR 0012).
 */
export const DOCKER_LABEL_PREFIX = "io.github.suyashpradhan.shakedown";

export {
  type DockerCliOptions,
  type DockerResult,
  type DockerVersion,
  dockerVersion,
  runDocker,
} from "./docker.js";
