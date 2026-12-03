import { readFileSync } from "node:fs";

function readOwnVersion(): string {
  // dist/version.js -> ../package.json is this package's manifest, both in the
  // workspace and when installed from npm.
  const manifest: unknown = JSON.parse(
    readFileSync(new URL("../package.json", import.meta.url), "utf8"),
  );
  if (
    typeof manifest === "object" &&
    manifest !== null &&
    "version" in manifest &&
    typeof manifest.version === "string"
  ) {
    return manifest.version;
  }
  throw new Error("@shakedown-dev/core: package.json has no string `version` field");
}

/** The installed Shakedown version. Recorded in every run's meta.json for reproducibility. */
export const SHAKEDOWN_VERSION: string = readOwnVersion();
