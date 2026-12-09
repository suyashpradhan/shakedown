// Prepares a release that a maintainer publishes by hand (ADR 0065). npm can
// only trust the release workflow for a package that already exists, so a new
// package's first version can't come from CI. The packages always ship
// together, so all of them are published by hand at that version (ADR 0073).
//
// It publishes nothing itself. It:
// 1. refuses unless the packages have a real version and none is on npm at it;
// 2. builds from clean, packs with `changeset pack`, and checks and tests the
//    packed files exactly as the release workflow does;
// 3. prints the `npm publish` commands to run with your own npm login and 2FA,
//    and what to set up on npmjs.com afterwards.
//
//   pnpm release:first

import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
// In dependency order, so each package's dependencies are on npm before it.
const ORDER = ["schemas", "runner", "core", "cli", "shakedown"];

function stop(message) {
  console.error(`\n${message}`);
  process.exit(1);
}

const published = readdirSync(join(root, "packages"))
  .map((folder) => ({
    folder,
    json: JSON.parse(readFileSync(join(root, "packages", folder, "package.json"), "utf8")),
  }))
  .filter(({ json }) => json.private !== true)
  .sort((a, b) => ORDER.indexOf(a.folder) - ORDER.indexOf(b.folder));
const version = published[0]?.json.version;
// npm's trusted publisher must name the repository in each package's
// repository.url, so read it from there.
const repo = /github\.com\/([^/]+)\/([^/.]+)/.exec(published[0]?.json.repository?.url ?? "");
if (repo === null) stop("Can't read the GitHub repository from repository.url in package.json.");

if (published.some(({ folder }) => !ORDER.includes(folder))) {
  stop(
    `A published package isn't in this script's order: ${published.map((p) => p.folder).join(", ")}.`,
  );
}
if (version === "0.0.0") {
  stop(
    "The packages are at 0.0.0. Add a changeset (`pnpm changeset`), then apply it (`pnpm version-packages`), and run this again.",
  );
}

console.log(`Checking npm for ${published.map((p) => `${p.json.name}@${version}`).join(", ")}…`);
const isNew = [];
for (const { json } of published) {
  const response = await fetch(`https://registry.npmjs.org/${json.name.replace("/", "%2f")}`);
  if (response.status === 404) {
    isNew.push(json.name);
    continue;
  }
  if (response.status !== 200)
    stop(`npm answered ${response.status} for ${json.name}. Try again later.`);
  const { versions = {} } = await response.json();
  if (version in versions) {
    stop(
      `${json.name}@${version} is already on npm. The release workflow publishes the rest of this version: re-run it (docs/releasing.md).`,
    );
  }
}
if (isNew.length === 0) {
  stop(
    "Every package is already on npm, so the release workflow can publish this version. Merge the version pull request and approve it.",
  );
}

console.log("Building from clean…");
execFileSync("pnpm", ["-s", "clean"], { cwd: root, stdio: "inherit" });
execFileSync("pnpm", ["-s", "build"], { cwd: root, stdio: "inherit" });

const dir = mkdtempSync(join(tmpdir(), "shakedown-first-release-"));
execFileSync("pnpm", ["exec", "changeset", "pack", "--out-dir", dir], {
  cwd: root,
  stdio: "inherit",
});

for (const args of [
  ["scripts/release-check.mjs", dir, "--require"],
  ["scripts/pack-test.mjs", "--from", dir],
]) {
  const result = spawnSync(process.execPath, args, { cwd: root, stdio: "inherit" });
  if (result.status !== 0) stop("The packed files failed a check. Nothing to publish.");
}

const tarball = (name) =>
  join(dir, "packages", `${name.replace("@", "").replace("/", "-")}-${version}.tgz`);
console.log(`
The packed files for ${version} are ready in:
  ${dir}

1. Sign in to npm as a member of the @shakedownhq org (\`npm whoami\` shows who you are):
     npm login

2. Publish them, in this order. npm asks for your 2FA code:
${published.map(({ json }) => `     npm publish '${tarball(json.name)}' --access public`).join("\n")}

3. Merge the version change to main, if it isn't there yet. The release
   workflow sees ${version} on npm and publishes nothing.

4. Before merging the next "chore: version packages" pull request, on npmjs.com,
   for each package without a trusted publisher (new on npm now: ${isNew.join(", ")}),
   open Settings → Trusted publishing, choose GitHub Actions, and enter:
     Organization or user: ${repo[1]}
     Repository:           ${repo[2]}
     Workflow filename:    release.yml
     Environment name:     npm
   and allow \`npm publish\`. A trusted publisher that hasn't published
   within 2 days of being added expires, so add them just before that merge.
   Then, under Publishing access, choose
   "Require two-factor authentication and disallow tokens".

See docs/releasing.md.
`);
