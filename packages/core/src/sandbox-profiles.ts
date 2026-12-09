import { dirname, resolve } from "node:path";
import {
  customSandboxImage,
  GO_SANDBOX_IMAGE,
  type ImageSpec,
  PYTHON_SANDBOX_IMAGE,
  SANDBOX_IMAGE,
} from "@shakedownhq/runner";
import {
  READ_ONLY_METHODS,
  type SandboxProfile,
  type ShakedownConfig,
  ShakedownError,
  type TaskManifest,
} from "@shakedownhq/schemas";

// Toolchain profiles (ADR 0075): which sandbox image a task runs in, and which
// package registry it may read from.

/**
 * Each profile's package registries. Allowed for every run in that profile,
 * read-only and with no key, so an agent can install packages but never
 * publish one.
 */
export const PROFILE_REGISTRIES: Readonly<Record<SandboxProfile, readonly string[]>> = {
  node: ["registry.npmjs.org"],
  python: ["pypi.org", "files.pythonhosted.org"],
  go: ["proxy.golang.org", "sum.golang.org"],
  custom: [],
};

/**
 * Every known registry host. Whichever way one is allowed (a profile, a task's
 * hosts, allowHosts, even a key's hosts), it only ever accepts reads.
 */
export const REGISTRY_HOSTS: ReadonlySet<string> = new Set(
  Object.values(PROFILE_REGISTRIES).flat(),
);

/** What a registry host accepts. */
export const REGISTRY_METHODS = [...READ_ONLY_METHODS];

/** The task's own toolchain, else the config's profile, else `node`. */
export function taskProfile(
  manifest: Pick<TaskManifest, "toolchain">,
  config: Pick<ShakedownConfig, "sandbox">,
): SandboxProfile {
  return manifest.toolchain ?? config.sandbox?.profile ?? "node";
}

/**
 * The image for a profile. `custom` builds the config's Dockerfile, a path
 * relative to the config file.
 *
 * @throws ShakedownError `INVALID_CONFIG` for `custom` without `sandbox.dockerfile`
 */
export function profileImage(
  profile: SandboxProfile,
  config: Pick<ShakedownConfig, "sandbox">,
  configPath: string,
): ImageSpec {
  switch (profile) {
    case "node":
      return SANDBOX_IMAGE;
    case "python":
      return PYTHON_SANDBOX_IMAGE;
    case "go":
      return GO_SANDBOX_IMAGE;
    case "custom": {
      const dockerfile = config.sandbox?.dockerfile;
      if (dockerfile === undefined) {
        throw new ShakedownError(
          "INVALID_CONFIG",
          "a task asks for the custom toolchain, but the config has no sandbox.dockerfile",
          {
            hint: 'Add sandbox: { dockerfile: "sandbox/Dockerfile" } to the config, or change the task\'s toolchain.',
          },
        );
      }
      return customSandboxImage(resolve(dirname(configPath), dockerfile));
    }
  }
}
