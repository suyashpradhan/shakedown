# Releasing

How a change reaches npm. Why it works this way: [ADR 0065](decisions/0065-release-workflow.md). Version numbers and changelogs: [ADR 0009](decisions/0009-versioning-with-changesets.md).

The five published packages always share one version. Users install `@shakedownhq/shakedown`; `schemas`, `runner`, `core` and `cli` are its internal parts, on npm because npm needs them to install it ([ADR 0073](decisions/0073-one-public-package.md)).

## Every release

1. **Each pull request that users would notice adds a changeset:**

   ```bash
   pnpm changeset
   ```

   Pick the package(s) the change touches and patch, minor or major, then write one or two sentences for the changelog. Commit the new file in `.changeset/`. Before 1.0.0, a breaking change to the [documented API](api.md) or the CLI is a minor bump.

2. **Merging to main updates a "chore: version packages" pull request.** The [release workflow](../.github/workflows/release.yml) opens it, and keeps it up to date as more changesets land. It holds the new version numbers and the changelog entries, and deletes the changesets it applied.

   CI doesn't run on that pull request on its own, because GitHub doesn't start workflows for pull requests opened by a workflow. It only changes versions and changelogs. The release workflow builds and tests everything again after the merge.

3. **Merging the version pull request starts a release.** The workflow:
   - packs every package whose version isn't on npm yet;
   - checks the packed files (`scripts/release-check.mjs`) and installs and runs them (`scripts/pack-test.mjs --from`);
   - requests the `npm` environment, which is limited to the main branch.

4. **If required reviewers are enabled**, open the Release run and choose **Review deployments → npm → Approve and deploy**.

5. **The publish job then:**
   - checks that the downloaded files are the ones that were tested;
   - checks GitHub's OIDC identity with the npm registry for every public package before uploading any of them,
   - publishes the tested files with npm trusted publishing and provenance without a stored token,
   - pushes a git tag per package, such as `@shakedownhq/shakedown@0.2.0`, and makes the GitHub releases.

6. **After a publish, two more jobs run** ([ADR 0076](decisions/0076-delivery-channels.md)):
   - `image` builds the container image from the same commit for amd64 and arm64, pushes `ghcr.io/suyashpradhan/shakedown:<version>` and `:latest`, and signs its provenance;
   - `action-tag` checks that the public package version is stable and matches npm's `latest` before moving the Action's major tag (`v0`). If the registry lags, confirm `npm view @shakedownhq/shakedown@latest version` and rerun only the failed job. Leave the tag alone for a prerelease or an older workflow run.

7. **Refresh the copyable examples after publication.** Confirm that `npm view @shakedownhq/shakedown dist-tags` and `git ls-remote origin refs/tags/v0` point at the intended version and commit. Update the CLI pins in the README, getting-started and Action guides, scheduled workflow and examples together. Update the Action SHA too. The README test checks that the pins agree. Try the [package README](../packages/shakedown/README.md) commands from an empty directory with a new npm cache.

To see what the version pull request would do, run `pnpm exec changeset status --verbose` locally.

## Check credentials or recover an image

Both manual operations run from `main` in **Actions → Release → Run workflow**. Neither creates versions, publishes npm packages or moves the Action tag.

- Use **check-npm** to test the OIDC exchange for all five public packages. This discards the short-lived credentials. A successful check verifies the connection. Only an actual publish verifies the full release and its provenance.
- Use **image** if the npm release succeeded outside Actions or its image job never ran. Supply the full release SHA as `image_commit`. The commit must be on main's history, match the stable Action tag, and carry npm's current stable version. The job builds from that commit, pushes the version and latest tags to GHCR, checks the CLI and recorded demo on amd64 and arm64, and attests the digest. For a recovery run, the workflow commit can differ from the image's `org.opencontainers.image.revision` label.

```bash
gh workflow run release.yml --ref main -f operation=check-npm
git ls-remote origin refs/tags/v0
# Set RELEASE_SHA to the full SHA after checking it against the npm release commit
gh workflow run release.yml --ref main -f operation=image -f image_commit="$RELEASE_SHA"
```

## If something goes wrong

| What happened | Why | What to do |
|---|---|---|
| The publish job fails with `ENEEDAUTH` or a 404 | A package's trusted publisher is missing, expired or doesn't match | Check the trusted publisher settings below, then re-run the job |
| Some packages published and some didn't | npm accepted some uploads before one failed | Re-run the failed job. Changesets skips versions already on npm |
| The run never asks for approval | Nothing to publish: every version is already on npm, or the packages are still at 0.0.0 | The "Decide whether there is a release" step says which |
| The `image` job fails after npm published | The image build or push failed; npm is unaffected | Re-run the `image` job. It builds from the same commit |
| `release-check` says a tarball changed | The files the publish job downloaded aren't the ones the pack job tested | Don't publish. Re-run the whole workflow and find out what changed them |

A version on npm can't be replaced. To fix a bad release, publish a new patch version. Use `npm deprecate` on the bad one if users should move off it.

## One-time setup

These need the maintainer's own accounts. Nothing in the repo can do them.

### 1. GitHub

- **Settings → Actions → General → Workflow permissions:** turn on "Allow GitHub Actions to create and approve pull requests". The version pull request needs it.
- **Settings → Environments → New environment `npm`:**
  - **Required reviewers** can be enabled for a manual approval before each publish.
  - **Deployment branches and tags:** selected branches, `main` only.

- **After the first image is pushed,** check that `docker pull ghcr.io/suyashpradhan/shakedown:latest` works signed out. If it asks to sign in, the package is private: open it under your profile's **Packages**, then **Package settings → Change visibility → Public**.

### 2. npm

- Create the free `@shakedownhq` organization on npmjs.com ([ADR 0062](decisions/0062-npm-scope.md)), and turn on 2FA for your account.

### 3. A new package's first version, by hand

npm can only trust a workflow for a package that already exists, so a new package's first version is published from your machine. The packages always ship together, so that version of all of them is published by hand. All five current packages are on npm as of 0.2.0.

1. Get the packages to the version to publish. For the very first release, on a branch, add a changeset and apply it:

   ```bash
   pnpm changeset
   ```

   ```bash
   pnpm version-packages
   ```

   When a package is added later, merge its "chore: version packages" pull request as usual, but **don't approve** the release run's `npm` environment: reject it, or let it wait.

2. On that commit, run:

   ```bash
   pnpm release:first
   ```

   It refuses if the packages are at 0.0.0, if any of them is already on npm at this version, or if none of them is new to npm (then the workflow can publish). Otherwise it:
   - builds from clean;
   - packs, checks and tests the files exactly as the workflow does;
   - prints one `npm publish <file> --access public` command per package, in dependency order.

3. Sign in with `npm login`, and run the commands in the order printed. npm asks for your 2FA code. A version published by hand has no GitHub provenance.

4. If the version change isn't on main yet, merge it through a pull request. The release workflow finds that version on npm and publishes nothing.

### 4. Trusted publishing

Do this just before merging the next version pull request. A [new npm trusted publisher](https://docs.npmjs.com/trusted-publishers/) needs its first successful publish within two days. The manual identity check does not publish a version. If the configuration has expired, recreate it before releasing.

For each package that has none yet (`release:first` lists the new ones), on npmjs.com, go to **Settings → Trusted publishing → GitHub Actions** and enter:

| Field | Value |
|---|---|
| Organization or user | `suyashpradhan` |
| Repository | `shakedown` |
| Workflow filename | `release.yml` |
| Environment name | `npm` |

Allow `npm publish`. Then, under **Publishing access**, choose "Require two-factor authentication and disallow tokens". Run **check-npm** from main to confirm the connection before merging the version pull request.
