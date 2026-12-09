import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// The container image's build files (ADR 0076). CI builds the image and runs
// it through the socket on a Linux engine; these catch mistakes before that.

const root = fileURLToPath(new URL("../../../", import.meta.url));
const dockerfile = readFileSync(`${root}container/Dockerfile`, "utf8");
const ignored = readFileSync(`${root}.dockerignore`, "utf8").split("\n");

describe("the container image", () => {
  it("pins every base image by digest", () => {
    const froms = dockerfile.match(/^FROM .+$/gm) ?? [];
    expect(froms.length).toBe(3);
    for (const from of froms) expect(from).toMatch(/@sha256:[0-9a-f]{64}( AS \w+)?$/);
  });

  it("uses the same Node as the sandbox image", () => {
    const sandbox = readFileSync(`${root}packages/runner/images/sandbox/Dockerfile`, "utf8");
    const node = (text: string) => text.match(/^FROM (node:\S+)/m)?.[1];
    expect(node(dockerfile)).toBe(node(sandbox));
  });

  it("runs shakedown, and carries only the docker client, not an engine", () => {
    expect(dockerfile).toContain('ENTRYPOINT ["shakedown"]');
    expect(dockerfile).toContain("COPY --from=docker /usr/local/bin/docker /usr/local/bin/docker");
    expect(dockerfile).not.toMatch(/dockerd|docker:\S+-dind/);
  });

  it("keeps secrets and stale builds out of the build context", () => {
    // A copied tsconfig.tsbuildinfo makes `tsc -b` skip a package whose dist/
    // was left out, and the build fails.
    for (const entry of [
      ".env",
      ".env.*",
      "**/node_modules",
      "**/dist",
      "**/*.tsbuildinfo",
      ".git",
    ]) {
      expect(ignored).toContain(entry);
    }
  });
});
