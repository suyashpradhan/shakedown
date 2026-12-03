import { describe, expect, it } from "vitest";
import { DOCKER_LABEL_PREFIX } from "./index.js";

// Rules from https://docs.docker.com/engine/manage-resources/labels/
// ("Key format recommendations"). Docker doesn't enforce them; we do, because
// cleanup relies on filtering by these labels.
describe("DOCKER_LABEL_PREFIX", () => {
  it("begins and ends with a lowercase letter and uses only [a-z0-9.-]", () => {
    expect(DOCKER_LABEL_PREFIX).toMatch(/^[a-z]([a-z0-9.-]*[a-z])?$/);
  });

  it("has no consecutive periods or hyphens", () => {
    expect(DOCKER_LABEL_PREFIX).not.toMatch(/\.\.|--/);
  });

  it("is namespaced (reverse DNS), since un-namespaced keys are reserved for the CLI", () => {
    expect(DOCKER_LABEL_PREFIX.split(".").length).toBeGreaterThanOrEqual(2);
  });

  it("avoids the namespaces Docker reserves for itself", () => {
    for (const reserved of ["com.docker", "io.docker", "org.dockerproject"]) {
      expect(DOCKER_LABEL_PREFIX.startsWith(reserved)).toBe(false);
    }
  });
});
