/**
 * Prefix for the labels Shakedown puts on every Docker resource it creates
 * (networks, containers, volumes), e.g. `dev.shakedown.run=<runId>`.
 * Cleanup finds leftovers by this label, including after a crash.
 */
export const DOCKER_LABEL_PREFIX = "dev.shakedown";
