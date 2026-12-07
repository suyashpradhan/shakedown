// Packs every published package as npm would publish it, installs the packed
// files into an empty project with npm, and uses them as a user would
// (ADR 0064). Run after `pnpm build`: `pnpm test:pack`.
//
// `--from <dir>` tests tarballs already packed by `changeset pack --out-dir
// <dir>` instead of packing again. The release workflow uses it, so the files
// it publishes are the files this tested (ADR 0065).
//
// It catches what the repo's own tests can't, because they run inside the
// workspace: a file left out of `files`, a test file shipped, a `workspace:`
// version left in, a path that only resolves from the repo.
//
// Needs the npm registry for third-party dependencies. Needs no Docker and no
// keys: `doctor` reports both as missing, and nothing spends money.

import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = join(import.meta.dirname, "..");
const work = mkdtempSync(join(tmpdir(), "shakedown-pack-test-"));
const packed = join(work, "packed");
const project = join(work, "project");
const failures = [];
const keep = process.argv.includes("--keep");
const fromIndex = process.argv.indexOf("--from");
const from = fromIndex === -1 ? undefined : process.argv[fromIndex + 1];
if (fromIndex !== -1 && (from === undefined || from.startsWith("--"))) {
  console.error("--from needs a folder: the --out-dir given to `changeset pack`.");
  process.exit(2);
}

function check(ok, what) {
  console.log(`${ok ? "✓" : "✗"} ${what}`);
  if (!ok) failures.push(what);
}

/** Files every published package must ship, and ones none may. */
const MUST_HAVE = ["package/package.json", "package/README.md", "package/LICENSE"];
const MUST_NOT_HAVE = [
  /\.test\.[cm]?[jt]sx?$/,
  /\.test-helpers\./,
  /(^|\/)fixtures\//,
  /(^|\/)test_[^/]*\.py$/,
  /\.tsbuildinfo$/,
  /(^|\/)\.env/,
  /(^|\/)\.shakedown\//,
];
/** What each package needs beyond that, as paths in its tarball. */
const NEEDS = {
  schemas: ["package/dist/index.js", "package/dist/index.d.ts"],
  runner: [
    "package/dist/index.js",
    "package/images/proxy/Dockerfile",
    "package/images/proxy/shakedown_proxy.py",
    "package/images/sandbox/Dockerfile",
    "package/images/sandbox/env-proxy.cjs",
  ],
  core: ["package/dist/index.js", "package/dist/index.d.ts"],
  cli: ["package/dist/bin.js", "package/dist/dashboard/index.html"],
};

try {
  // 1. Pack: pnpm swaps `workspace:*` for the real version, as `pnpm publish`
  // does. Or, with --from, take the tarballs `changeset pack` already made.
  mkdirSync(packed);
  const published = readdirSync(join(root, "packages"))
    .map((folder) => ({
      folder,
      json: JSON.parse(readFileSync(join(root, "packages", folder, "package.json"), "utf8")),
    }))
    .filter(({ json }) => json.private !== true);
  check(
    published
      .map((p) => p.folder)
      .sort()
      .join() === Object.keys(NEEDS).sort().join(),
    `the published packages are ${Object.keys(NEEDS).join(", ")}`,
  );
  const tarballs = [];
  for (const { folder, json } of published) {
    const name = `${json.name.replace("@", "").replace("/", "-")}-${json.version}.tgz`;
    if (from !== undefined) {
      const file = join(resolve(from), "packages", name);
      check(existsSync(file), `found ${json.name}@${json.version} in ${from}`);
      tarballs.push({ folder, json, file });
      continue;
    }
    execFileSync("pnpm", ["pack", "--pack-destination", packed], {
      cwd: join(root, "packages", folder),
      stdio: "pipe",
    });
    const file = join(packed, name);
    check(existsSync(file), `packed ${json.name}`);
    tarballs.push({ folder, json, file });
  }

  // 2. What's in each tarball.
  for (const { folder, json, file } of tarballs) {
    const entries = execFileSync("tar", ["-tzf", file], { encoding: "utf8" }).trim().split("\n");
    const missing = [...MUST_HAVE, ...(NEEDS[folder] ?? [])].filter((f) => !entries.includes(f));
    check(
      missing.length === 0,
      `${json.name} ships what it needs${missing.length ? `: missing ${missing.join(", ")}` : ""}`,
    );
    const unwanted = entries.filter((e) => MUST_NOT_HAVE.some((pattern) => pattern.test(e)));
    check(
      unwanted.length === 0,
      `${json.name} ships no tests, fixtures or local files${unwanted.length ? `: ${unwanted.slice(0, 5).join(", ")}` : ""}`,
    );
    const license = execFileSync("tar", ["-xzOf", file, "package/LICENSE"], { encoding: "utf8" });
    check(
      license === readFileSync(join(root, "LICENSE"), "utf8"),
      `${json.name} ships the repo's LICENSE, unchanged`,
    );
    const manifest = JSON.parse(
      execFileSync("tar", ["-xzOf", file, "package/package.json"], { encoding: "utf8" }),
    );
    const ours = Object.entries(manifest.dependencies ?? {}).filter(([name]) =>
      name.startsWith("@shakedownhq/"),
    );
    check(
      ours.every(([, version]) => version === json.version),
      `${json.name} depends on its siblings at its own version (${json.version}), not workspace:`,
    );
  }

  // 3. Install into an empty project, as `npm init` leaves it: no "type".
  mkdirSync(project);
  writeFileSync(
    join(project, "package.json"),
    `${JSON.stringify({ name: "pack-test", private: true }, null, 2)}\n`,
  );
  const install = spawnSync(
    "npm",
    ["install", "--no-audit", "--no-fund", "--loglevel=error", ...tarballs.map((t) => t.file)],
    { cwd: project, encoding: "utf8" },
  );
  check(
    install.status === 0,
    `npm installs the packed files${install.status === 0 ? "" : `: ${install.stderr.trim()}`}`,
  );

  const env = { ...process.env, CI: "1", NO_COLOR: "1" };
  delete env.OPENROUTER_API_KEY;
  const shakedown = (...args) =>
    spawnSync(join(project, "node_modules", ".bin", "shakedown"), args, {
      cwd: project,
      encoding: "utf8",
      env,
    });
  const version = tarballs.find((t) => t.folder === "cli")?.json.version;

  // 4. The command.
  const v = shakedown("--version");
  check(v.status === 0 && v.stdout.trim() === version, `shakedown --version prints ${version}`);
  const help = shakedown("--help");
  check(
    help.status === 0 && help.stdout.includes("check [options] <url>"),
    "shakedown --help lists the commands",
  );

  writeFileSync(
    join(project, "shakedown.config.ts"),
    `import { defineConfig } from "@shakedownhq/core";\n\nexport default defineConfig({\n  models: [{ provider: "openrouter", id: "anthropic/claude-haiku-5.5" }],\n});\n`,
  );
  const doctor = shakedown("doctor");

  // `shakedown init` in a new folder: the config it writes loads as it is.
  const started = shakedown("init", "started");
  check(started.status === 0, "shakedown init starts a project");
  const startedDoctor = spawnSync(join(project, "node_modules", ".bin", "shakedown"), ["doctor"], {
    cwd: join(project, "started"),
    encoding: "utf8",
    env,
  });
  check(
    /✓ Config shakedown\.config\.ts: 1 model, 1 agent, 3 repeats/.test(
      `${startedDoctor.stdout}${startedDoctor.stderr}`,
    ),
    "and doctor loads the config it wrote",
  );
  const doctorOut = `${doctor.stdout}${doctor.stderr}`;
  check(
    doctor.status === 0 || doctor.status === 3,
    `shakedown doctor runs (exit ${doctor.status})`,
  );
  check(
    /✓ Config shakedown\.config\.ts/.test(doctorOut),
    "a TypeScript config importing @shakedownhq/core loads",
  );
  check(!doctorOut.includes("MODULE_TYPELESS_PACKAGE_JSON"), "loading it prints no Node warning");
  check(/OPENROUTER_API_KEY is not set/.test(doctorOut), "doctor says the key is missing");

  // 5. The library.
  writeFileSync(
    join(project, "api.mjs"),
    `import { createShakedown, ShakedownError } from "@shakedownhq/core";
try {
  await createShakedown({ env: { OPENROUTER_API_KEY: "sk_or_fake_pack_test" } }).check({
    target: { docsUrl: "https://docs.example.test/" },
    signal: AbortSignal.abort(),
  });
  console.log("resolved");
} catch (error) {
  console.log(error instanceof ShakedownError ? error.code : String(error));
}
`,
  );
  const api = spawnSync(process.execPath, ["api.mjs"], { cwd: project, encoding: "utf8", env });
  check(
    api.stdout.trim() === "ABORTED",
    `createShakedown().check() runs and stops on its signal (${api.stdout.trim() || api.stderr.trim()})`,
  );

  // The library example, as a user runs it: it reaches the installed library
  // and stops at the missing key, before Docker or any spending.
  writeFileSync(
    join(project, "check-docs.ts"),
    readFileSync(join(root, "examples", "library", "check-docs.ts"), "utf8"),
  );
  const example = spawnSync(process.execPath, ["check-docs.ts", "https://docs.example.test/"], {
    cwd: project,
    encoding: "utf8",
    env,
  });
  check(
    example.status === 2 && example.stderr.includes("MISSING_SECRET"),
    `examples/library/check-docs.ts runs and stops at the missing key (${example.stderr.trim().split("\n")[0]})`,
  );

  // 6. The dashboard, served from the installed package.
  const port = await freePort();
  const view = spawn(
    join(project, "node_modules", ".bin", "shakedown"),
    ["view", "--no-open", "--port", String(port)],
    {
      cwd: project,
      env,
      stdio: "ignore",
    },
  );
  try {
    const page = await fetchWhenUp(`http://127.0.0.1:${port}/`);
    check(
      page?.includes("<title>Shakedown</title>") === true,
      "shakedown view serves the dashboard",
    );
    const asset = page?.match(/\/assets\/[^"]+\.js/)?.[0];
    const assetStatus =
      asset === undefined ? 0 : (await fetch(`http://127.0.0.1:${port}${asset}`)).status;
    check(assetStatus === 200, "and its script");
  } finally {
    view.kill();
  }
} catch (error) {
  check(
    false,
    `the pack test itself failed: ${error instanceof Error ? error.message : String(error)}`,
  );
} finally {
  if (keep) console.log(`\nKept: ${work}`);
  else rmSync(work, { recursive: true, force: true });
}

if (failures.length > 0) {
  console.error(`\n${failures.length} failed.`);
  process.exit(1);
}
console.log("\nThe packed packages install and work.");

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function fetchWhenUp(url) {
  for (let i = 0; i < 50; i++) {
    try {
      const response = await fetch(url);
      if (response.ok) return await response.text();
    } catch {
      // Not listening yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  return undefined;
}
