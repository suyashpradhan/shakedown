// Reads the folder `changeset pack --out-dir <dir>` wrote and decides whether
// there is a release to publish (ADR 0065). If there is, it checks the folder
// holds exactly what the repo says it should:
//
// - every published package, and nothing else;
// - each at the repo's version, which isn't 0.0.0;
// - each tarball unchanged since it was packed (its sha256 matches the plan),
//   with the name and version inside it matching too.
//
// The release workflow runs it in the job that packs, and again in the job
// that publishes, which only downloads the folder and never builds.
//
//   node scripts/release-check.mjs <dir>            prints the decision
//   node scripts/release-check.mjs <dir> --require  fails if there's nothing to publish
//
// `--root <repo>` reads the packages from another repo folder (for tests).
//
// In GitHub Actions it also writes `publish=true|false` to $GITHUB_OUTPUT.
// Needs only Node and `tar`: no dependencies, no network.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";

const args = process.argv.slice(2);
const rootIndex = args.indexOf("--root");
const root =
  rootIndex === -1 ? join(import.meta.dirname, "..") : resolve(args[rootIndex + 1] ?? "");
const dirArg = args.find((arg, i) => !arg.startsWith("--") && args[i - 1] !== "--root");
const requireRelease = args.includes("--require");

if (dirArg === undefined || dirArg.startsWith("--")) {
  console.error("Usage: node scripts/release-check.mjs <dir> [--require]");
  process.exit(2);
}
const dir = resolve(dirArg);

function decide(publish, reason) {
  console.log(reason);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `publish=${publish}\n`);
  if (!publish && requireRelease) {
    console.error("Nothing to publish, but --require was given.");
    process.exit(1);
  }
  process.exit(0);
}

function fail(problems) {
  for (const problem of problems) console.error(`✗ ${problem}`);
  console.error(`\n${problems.length} problem(s): not publishing.`);
  process.exit(1);
}

const planFile = join(dir, "publish-plan.json");
if (!existsSync(planFile))
  fail([`no publish-plan.json in ${dirArg}: run \`changeset pack --out-dir ${dirArg}\``]);
const planJson = JSON.parse(readFileSync(planFile, "utf8"));
if (planJson?.version !== 1 || !Array.isArray(planJson.plan))
  fail(["publish-plan.json isn't a version 1 plan"]);
const releases = planJson.plan.flat().filter((release) => release.kind === "publish");

// What the repo says should be published.
const expected = readdirSync(join(root, "packages"))
  .map((folder) => JSON.parse(readFileSync(join(root, "packages", folder, "package.json"), "utf8")))
  .filter((json) => json.private !== true);
const versions = [...new Set(expected.map((json) => json.version))];
if (versions.length !== 1)
  fail([`the published packages don't share one version: ${versions.join(", ")}`]);
const [version] = versions;

if (releases.length === 0)
  decide(false, `Every package is already on npm at ${version}. Nothing to publish.`);
if (version === "0.0.0") {
  decide(
    false,
    "The packages are at 0.0.0, which is never published. The first version is published by hand: see docs/releasing.md.",
  );
}

const problems = [];
const names = releases.map((release) => release.name).sort();
const wanted = expected.map((json) => json.name).sort();
if (names.join() !== wanted.join()) {
  problems.push(
    `the plan publishes ${names.join(", ") || "nothing"}, but the repo publishes ${wanted.join(", ")}`,
  );
}
for (const release of releases) {
  if (release.version !== version)
    problems.push(`${release.name} is at ${release.version} in the plan, ${version} in the repo`);
  const path = resolve(dir, release.tarball?.path ?? "");
  if (release.tarball?.path === undefined || !path.startsWith(`${dir}${sep}`)) {
    problems.push(`${release.name}'s tarball path points outside ${dirArg}`);
    continue;
  }
  if (!existsSync(path)) {
    problems.push(`${release.name}'s tarball is missing: ${relative(dir, path)}`);
    continue;
  }
  const integrity = `sha256-${createHash("sha256").update(readFileSync(path)).digest("base64")}`;
  if (integrity !== release.tarball.integrity) {
    problems.push(`${release.name}'s tarball changed after it was packed`);
    continue;
  }
  let inside;
  try {
    inside = JSON.parse(
      execFileSync("tar", ["-xzOf", path, "package/package.json"], {
        encoding: "utf8",
        stdio: "pipe",
      }),
    );
  } catch {
    problems.push(`${relative(dir, path)} has no readable package/package.json`);
    continue;
  }
  if (inside.name !== release.name || inside.version !== release.version) {
    problems.push(
      `${relative(dir, path)} holds ${inside.name}@${inside.version}, not ${release.name}@${release.version}`,
    );
  }
}
if (problems.length > 0) fail(problems);

decide(true, `Ready to publish ${wanted.map((name) => `${name}@${version}`).join(", ")}.`);
