import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";

// The release workflow and its check script (ADR 0065). A mistake here
// publishes the wrong files, or lets code that isn't ours ask for an npm
// publish token, so the rules the ADR relies on are checked here.

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const CHECK = join(ROOT, "scripts", "release-check.mjs");

interface Step {
  name?: string;
  uses?: string;
  run?: string;
  if?: string;
  with?: Record<string, unknown>;
}
interface Job {
  needs?: string | string[];
  if?: string;
  environment?: string;
  permissions?: Record<string, string>;
  steps: Step[];
}
interface Workflow {
  on: Record<string, unknown>;
  permissions: Record<string, string>;
  concurrency: { group: string; "cancel-in-progress": boolean };
  jobs: Record<string, Job>;
}

const workflow = parse(
  readFileSync(join(ROOT, ".github", "workflows", "release.yml"), "utf8"),
) as Workflow;
const jobs = workflow.jobs;
const job = (name: string): Job => {
  const found = jobs[name];
  if (found === undefined) throw new Error(`no ${name} job`);
  return found;
};
const stepIndex = (j: Job, test: (step: Step) => boolean): number => j.steps.findIndex(test);

describe("release workflow", () => {
  it("limits automated releases to main pushes and separates recovery operations", () => {
    expect(Object.keys(workflow.on)).toEqual(["push", "workflow_dispatch"]);
    expect(workflow.on.push).toEqual({ branches: ["main"] });
    expect(job("version").if).toBe("github.event_name == 'push'");
    expect(job("check-npm").if).toContain("github.event_name == 'workflow_dispatch'");
    expect(job("check-npm").if).toContain("github.ref == 'refs/heads/main'");
    expect(job("check-npm").if).toContain("inputs.operation == 'check-npm'");
    expect(job("check-npm").permissions).toEqual({ contents: "read", "id-token": "write" });
    expect(job("check-npm").steps.flatMap((s) => (s.run ? [s.run] : []))).toEqual([
      "node scripts/check-npm-trust.mjs",
    ]);
    expect(workflow.concurrency["cancel-in-progress"]).toBe(false);
  });

  it("grants nothing by default, and each job only what it needs", () => {
    expect(workflow.permissions).toEqual({});
    expect(job("version").permissions).toEqual({ contents: "write", "pull-requests": "write" });
    expect(job("pack").permissions).toEqual({ contents: "read" });
    expect(job("publish").permissions).toEqual({ contents: "write", "id-token": "write" });
  });

  it("keeps both npm identity exchanges behind the npm environment", () => {
    // npm's trusted publishers name the npm environment, so an id token from
    // any other job can't publish. The image job's signs its attestation.
    const withToken = Object.entries(jobs).filter(
      ([, j]) => j.permissions?.["id-token"] !== undefined,
    );
    expect(withToken.map(([name]) => name)).toEqual(["check-npm", "publish", "image"]);
    expect(job("check-npm").environment).toBe("npm");
    expect(job("publish").environment).toBe("npm");
    expect(job("image").environment).toBeUndefined();
  });

  it("runs the jobs in order, publishing only what pack decided to publish", () => {
    expect(job("pack").needs).toBe("version");
    expect(job("pack").if).toBe("needs.version.outputs.has-changesets == 'false'");
    expect(job("publish").needs).toBe("pack");
    expect(job("publish").if).toBe("needs.pack.outputs.publish == 'true'");
  });

  it("pins every action to a full commit SHA", () => {
    const uses = Object.values(jobs).flatMap((j) =>
      j.steps.flatMap((s) => (s.uses ? [s.uses] : [])),
    );
    expect(uses.length).toBeGreaterThan(0);
    for (const use of uses) expect(use).toMatch(/^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/);
  });

  it("uses no dependency cache in any job", () => {
    for (const j of Object.values(jobs)) {
      for (const step of j.steps) {
        if (step.uses?.startsWith("pnpm/action-setup@")) expect(step.with?.cache).toBe(false);
        if (step.uses?.startsWith("actions/setup-node@")) {
          expect(step.with?.["package-manager-cache"]).toBe(false);
        }
      }
    }
  });

  it("runs no build or install scripts in the publish job", () => {
    const runs = job("publish").steps.flatMap((s) => (s.run ? [s.run] : []));
    expect(runs.some((run) => /\bbuild\b|pack-test|changeset pack/.test(run))).toBe(false);
    for (const run of runs.filter((r) => r.includes("pnpm install"))) {
      expect(run).toContain("--ignore-scripts");
    }
  });

  it("tests the packed files before keeping them, and checks them again before publishing", () => {
    const pack = job("pack");
    const packed = stepIndex(pack, (s) => s.run === "pnpm exec changeset pack --out-dir release");
    const tested = stepIndex(pack, (s) => s.run === "node scripts/pack-test.mjs --from release");
    const kept = stepIndex(pack, (s) => s.uses?.startsWith("actions/upload-artifact@") === true);
    expect(packed).toBeGreaterThan(-1);
    expect(tested).toBeGreaterThan(packed);
    expect(kept).toBeGreaterThan(tested);

    const publish = job("publish");
    const fetched = stepIndex(
      publish,
      (s) => s.uses?.startsWith("actions/download-artifact@") === true,
    );
    const checked = stepIndex(
      publish,
      (s) => s.run === "node scripts/release-check.mjs release --require",
    );
    const published = stepIndex(
      publish,
      (s) => s.with?.["publish-script"] === "pnpm exec changeset publish --from-pack-dir release",
    );
    expect(fetched).toBeGreaterThan(-1);
    expect(checked).toBeGreaterThan(fetched);
    const trust = stepIndex(publish, (s) => s.run === "node scripts/check-npm-trust.mjs");
    expect(trust).toBeGreaterThan(checked);
    expect(published).toBeGreaterThan(trust);
  });

  it("guards image recovery and limits automatic delivery to successful npm runs (ADR 0076)", () => {
    expect(job("image").needs).toBe("publish");
    expect(job("image").if).toContain("github.ref == 'refs/heads/main'");
    expect(job("image").if).toContain(
      "github.event_name == 'push' && needs.publish.result == 'success'",
    );
    expect(job("image").if).toContain(
      "github.event_name == 'workflow_dispatch' && inputs.operation == 'image'",
    );
    expect(job("image").permissions).toEqual({
      contents: "read",
      packages: "write",
      "id-token": "write",
      attestations: "write",
    });
    const image = job("image")
      .steps.flatMap((s) => (s.run === undefined ? [] : [s.run]))
      .join("\n");
    expect(image).toContain("--file container/Dockerfile");
    expect(image).toContain("--platform linux/amd64,linux/arm64");
    expect(image).toContain("org.opencontainers.image.revision=$REVISION");
    expect(image).toContain("for platform in linux/amd64 linux/arm64");
    expect(image).toContain('"$IMAGE" demo --json');
    expect(image).toMatch(/tonistiigi\/binfmt@sha256:[0-9a-f]{64}/);
    expect(
      job("image").steps.some((s) => s.uses?.startsWith("actions/attest-build-provenance@")),
    ).toBe(true);
    expect(job("action-tag").needs).toBe("publish");
    expect(job("action-tag").permissions).toEqual({ contents: "write" });
  });

  it.each([
    ["0.2.0", "0.2.0", "tag=v0"],
    ["1.0.0", "1.0.0", "tag=v1"],
    ["0.2.0-rc.2", "0.2.0-rc.2", ""],
    ["0.2.0", "0.1.1", ""],
    ["0.2.0", "0.2.1", ""],
    ["0.2.0", "", ""],
  ])("guards the Action tag for %s with npm latest %s", (version, latest, tag) => {
    const action = job("action-tag");
    const guard = stepIndex(
      action,
      (s) => s.run?.includes("npm view @shakedownhq/shakedown@latest") === true,
    );
    expect(guard).toBeGreaterThanOrEqual(0);
    expect(stepIndex(action, (s) => s.run?.includes("git push") === true)).toBeGreaterThan(guard);
    const dir = mkdtempSync(join(tmpdir(), "action-tag-"));
    temps.push(dir);
    const output = join(dir, "output");
    writeFileSync(output, "");
    // Run only the guard. Stub the manifest and registry, with no network or real tags.
    const script = `node() { echo "$VERSION"; }
npm() { [[ -n "$LATEST" ]] && echo "$LATEST"; }
sleep() { true; }
${action.steps[guard]?.run}`;
    const result = spawnSync("bash", ["-eo", "pipefail", "-c", script], {
      env: { VERSION: version, LATEST: latest, GITHUB_OUTPUT: output },
    });
    expect(result.status).toBe(tag ? 0 : 1);
    expect(readFileSync(output, "utf8").trim()).toBe(tag);
  });

  it("pulls each platform by child digest and refuses missing or ambiguous manifests", () => {
    const verify = job("image").steps.find((s) => s.run?.includes("imagetools inspect"));
    expect(verify?.run).toBeDefined();
    const amd = {
      platform: { os: "linux", architecture: "amd64" },
      digest: `sha256:${"a".repeat(64)}`,
    };
    const arm = {
      platform: { os: "linux", architecture: "arm64" },
      digest: `sha256:${"b".repeat(64)}`,
    };
    const script = `docker() {
      if [[ "$1" == buildx ]]; then echo "$MANIFEST"; return; fi
      local args=" $* "
      case "$args" in
        *" --platform linux/amd64 ghcr.io/example@${amd.digest} "*) ;;
        *" --platform linux/arm64 ghcr.io/example@${arm.digest} "*) ;;
        *) return 1;;
      esac
      if [[ "$args" == *" --version "* ]]; then echo "0.2.0"; else echo '{"ok":true,"recorded":true,"check":{"passed":4}}'; fi
    }
    ${verify?.run}`;
    const run = (manifests: unknown[]) =>
      spawnSync("bash", ["-ec", script], {
        encoding: "utf8",
        env: {
          PATH: process.env.PATH,
          MANIFEST: JSON.stringify({ manifests }),
          VERSION: "0.2.0",
          INDEX: `ghcr.io/example@sha256:${"c".repeat(64)}`,
        },
      });
    const result = run([arm, { platform: { os: "unknown", architecture: "unknown" } }, amd]);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain(amd.digest);
    expect(result.stdout).toContain(arm.digest);
    expect(run([amd]).status).not.toBe(0);
    expect(run([amd, arm, arm]).status).not.toBe(0);
  });

  it("accepts only a reachable stable tag at npm latest for manual image recovery", () => {
    const image = job("image");
    const commit = stepIndex(image, (s) => s.run?.includes("git merge-base") === true);
    const latest = stepIndex(image, (s) => s.run?.includes("npm view") === true);
    const login = stepIndex(image, (s) => s.run?.includes("docker login") === true);
    expect(commit).toBeGreaterThan(-1);
    expect(latest).toBeGreaterThan(commit);
    expect(login).toBeGreaterThan(latest);
    const sha = "a".repeat(40);
    const dir = mkdtempSync(join(tmpdir(), "image-guard-"));
    temps.push(dir);
    const script = `git() {
      case "$1" in
        merge-base) test "$3" = "$ANCESTOR";;
        checkout) test "$2" = --detach;;
        rev-parse) if [[ "$2" == HEAD ]]; then echo "$IMAGE_COMMIT"; else echo "$TAG"; fi;;
        *) return 1;;
      esac
    }
    node() { echo "$VERSION"; }
    npm() { echo "$LATEST"; }
    ${image.steps[commit]?.run}
    ${image.steps[latest]?.run}`;
    const run = (patch: NodeJS.ProcessEnv) =>
      spawnSync("bash", ["-ec", script], {
        env: {
          GITHUB_EVENT_NAME: "workflow_dispatch",
          GITHUB_OUTPUT: join(dir, "out"),
          GITHUB_SHA: "b".repeat(40),
          IMAGE_COMMIT: sha,
          TAG: sha,
          ANCESTOR: sha,
          VERSION: "0.2.0",
          LATEST: "0.2.0",
          ...patch,
        },
      }).status;
    expect(run({})).toBe(0);
    for (const patch of [
      { IMAGE_COMMIT: "main" },
      { TAG: "wrong" },
      { ANCESTOR: "wrong" },
      { LATEST: "0.2.1" },
      { VERSION: "0.2.0-rc.2", LATEST: "0.2.0-rc.2" },
    ]) {
      expect(run(patch)).toBe(1);
    }
  });

  it("checks every npm identity exchange without sending package data or leaking credentials", () => {
    const module = join(ROOT, "scripts", "check-npm-trust.mjs");
    const script = `
      import { checkTrust } from "./scripts/check-npm-trust.mjs";
      import assert from "node:assert/strict";
      const calls = [];
      const env = { ACTIONS_ID_TOKEN_REQUEST_URL: "https://example.test/oidc?foo=bar", ACTIONS_ID_TOKEN_REQUEST_TOKEN: "test-bearer" };
      const request = async (url, options) => {
        assert.equal(options.redirect, "error");
        assert.equal(options.body, undefined);
        if (url instanceof URL) {
          assert.equal(url.searchParams.get("audience"), "npm:registry.npmjs.org");
          assert.equal(url.searchParams.get("foo"), "bar");
          assert.equal(options.headers.Authorization, "Bearer test-bearer");
          return Response.json({value:"test-identity"});
        }
        assert.equal(options.method, "POST");
        assert.equal(options.headers.Authorization, "Bearer test-identity");
        calls.push(url);
        return url.endsWith("schemas") ? new Response("test-secret", {status:404}) : Response.json({token:"test-secret"}, {status:201});
      };
      await assert.rejects(checkTrust(["@org/schemas","@org/cli"], env, request), new RegExp("@org/schemas .*404"));
      assert.deepEqual(calls, ["schemas","cli"].map(name => "https://registry.npmjs.org/-/npm/v1/oidc/token/exchange/package/%40org%2F" + name));
      await assert.rejects(checkTrust(["@org/cli"], {}, request), /id-token/);
    `;
    expect(existsSync(module)).toBe(true);
    const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
      cwd: ROOT,
      encoding: "utf8",
    });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("@org/cli");
    expect(result.stdout + result.stderr).not.toMatch(/test-(secret|bearer|identity)/);
  });

  it("never publishes from the version job", () => {
    for (const step of job("version").steps) expect(step.with?.["publish-script"]).toBeUndefined();
  });
});

// --- scripts/release-check.mjs, on made-up repos and pack folders ---

const NAMES = [
  "@shakedownhq/schemas",
  "@shakedownhq/runner",
  "@shakedownhq/core",
  "@shakedownhq/cli",
];
const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

interface Setup {
  version?: string;
  versions?: Record<string, string>;
  /** Packages in the plan (default: all four). */
  planned?: string[];
  /** Change a plan entry after packing. */
  edit?: (release: PlanRelease) => void;
  /** Change a tarball after packing. */
  tamper?: string;
  /** What a tarball holds instead of its own name and version. */
  inside?: Record<string, { name: string; version: string }>;
}
interface PlanRelease {
  kind: string;
  name: string;
  version: string;
  tarball: { path: string; integrity: string };
}

function setup(options: Setup = {}): { root: string; dir: string } {
  const root = mkdtempSync(join(tmpdir(), "release-check-"));
  temps.push(root);
  const version = options.version ?? "0.1.0";
  for (const name of NAMES) {
    const folder = join(root, "packages", name.split("/")[1] ?? "");
    mkdirSync(folder, { recursive: true });
    const v = options.versions?.[name] ?? version;
    writeFileSync(join(folder, "package.json"), JSON.stringify({ name, version: v }));
  }
  const privateFolder = join(root, "packages", "dashboard");
  mkdirSync(privateFolder);
  writeFileSync(
    join(privateFolder, "package.json"),
    JSON.stringify({ name: "@shakedownhq/dashboard", version: "0.0.0", private: true }),
  );

  const dir = join(root, "release");
  mkdirSync(join(dir, "packages"), { recursive: true });
  const plan: PlanRelease[] = [];
  for (const name of options.planned ?? NAMES) {
    const file = `${name.replace("@", "").replace("/", "-")}-${version}.tgz`;
    const staging = mkdtempSync(join(tmpdir(), "release-check-pkg-"));
    temps.push(staging);
    mkdirSync(join(staging, "package"));
    writeFileSync(
      join(staging, "package", "package.json"),
      JSON.stringify(options.inside?.[name] ?? { name, version }),
    );
    const tar = spawnSync("tar", ["-czf", join(dir, "packages", file), "-C", staging, "package"]);
    expect(tar.status).toBe(0);
    const integrity = `sha256-${createHash("sha256")
      .update(readFileSync(join(dir, "packages", file)))
      .digest("base64")}`;
    const release: PlanRelease = {
      kind: "publish",
      name,
      version,
      tarball: { path: `packages/${file}`, integrity },
    };
    options.edit?.(release);
    plan.push(release);
    if (options.tamper === name) writeFileSync(join(dir, "packages", file), "not the packed file");
  }
  writeFileSync(join(dir, "publish-plan.json"), JSON.stringify({ version: 1, plan: [plan] }));
  return { root, dir };
}

function check(root: string, dir: string, ...extra: string[]) {
  const output = join(root, "github-output");
  writeFileSync(output, "");
  const result = spawnSync(process.execPath, [CHECK, dir, "--root", root, ...extra], {
    encoding: "utf8",
    env: { ...process.env, GITHUB_OUTPUT: output },
  });
  return {
    status: result.status,
    text: `${result.stdout}${result.stderr}`,
    output: readFileSync(output, "utf8"),
  };
}

describe("release-check", () => {
  it("is ready when all four packages are packed, unchanged, at the repo's version", () => {
    const { root, dir } = setup();
    const result = check(root, dir, "--require");
    expect(result.status).toBe(0);
    expect(result.output).toBe("publish=true\n");
    expect(result.text).toContain("Ready to publish @shakedownhq/cli@0.1.0");
  });

  it("publishes nothing when everything is already on npm, and fails that with --require", () => {
    const { root, dir } = setup({ planned: [] });
    expect(check(root, dir)).toMatchObject({ status: 0, output: "publish=false\n" });
    expect(check(root, dir, "--require").status).toBe(1);
  });

  it("never publishes 0.0.0", () => {
    const { root, dir } = setup({ version: "0.0.0" });
    const result = check(root, dir);
    expect(result).toMatchObject({ status: 0, output: "publish=false\n" });
    expect(result.text).toContain("published by hand");
  });

  it("refuses a tarball changed after packing", () => {
    const { root, dir } = setup({ tamper: "@shakedownhq/core" });
    const result = check(root, dir);
    expect(result.status).toBe(1);
    expect(result.text).toContain("@shakedownhq/core's tarball changed after it was packed");
    expect(result.output).toBe("");
  });

  it("refuses a plan missing a package", () => {
    const { root, dir } = setup({ planned: NAMES.slice(1) });
    const result = check(root, dir);
    expect(result.status).toBe(1);
    expect(result.text).toContain("but the repo publishes");
  });

  it("refuses a plan with a package the repo doesn't publish", () => {
    const { root, dir } = setup({ planned: [...NAMES, "@shakedownhq/dashboard"] });
    expect(check(root, dir).status).toBe(1);
  });

  it("refuses packages that don't share one version", () => {
    const { root, dir } = setup({ versions: { "@shakedownhq/cli": "0.2.0" } });
    const result = check(root, dir);
    expect(result.status).toBe(1);
    expect(result.text).toContain("don't share one version");
  });

  it("refuses a plan at another version than the repo", () => {
    const { root, dir } = setup({
      edit: (release) => {
        if (release.name === "@shakedownhq/runner") release.version = "0.0.9";
      },
    });
    const result = check(root, dir);
    expect(result.status).toBe(1);
    expect(result.text).toContain("@shakedownhq/runner is at 0.0.9 in the plan, 0.1.0 in the repo");
  });

  it("refuses a tarball path outside the folder", () => {
    const { root, dir } = setup({
      edit: (release) => {
        if (release.name === "@shakedownhq/cli") release.tarball.path = "../outside.tgz";
      },
    });
    const result = check(root, dir);
    expect(result.status).toBe(1);
    expect(result.text).toContain("points outside");
  });

  it("refuses a tarball holding another package", () => {
    const { root, dir } = setup({
      inside: { "@shakedownhq/schemas": { name: "@shakedownhq/schemas", version: "9.9.9" } },
    });
    const result = check(root, dir);
    expect(result.status).toBe(1);
    expect(result.text).toContain("holds @shakedownhq/schemas@9.9.9");
  });
});
