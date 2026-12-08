import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import type { LoadedConfig } from "./config.js";

// These tests run loadConfig in a separate `node` process, against the built
// package. Inside Vitest, `import()` goes through Vite, which compiles
// TypeScript itself (enums included), so an in-process test would pass even
// where real Node fails.
const packageRoot = fileURLToPath(new URL("..", import.meta.url));
const coreEntry = pathToFileURL(join(packageRoot, "dist/index.js")).href;

interface Outcome {
  ok?: LoadedConfig;
  error?: { name: string; code: string; message: string; hint?: string };
}

function load(
  cwd: string,
  options: { configPath?: string; defaultModel?: unknown } = {},
  fn: "loadConfig" | "loadConfigOrDefaults" = "loadConfig",
): Outcome {
  return loadWithStderr(cwd, options, fn).outcome;
}

/** As `load`, with what the loader process printed to stderr: Node's warnings land there. */
function loadWithStderr(
  cwd: string,
  options: { configPath?: string; defaultModel?: unknown } = {},
  fn: "loadConfig" | "loadConfigOrDefaults" = "loadConfig",
): { outcome: Outcome; stderr: string } {
  const script = `
    import { ${fn} } from ${JSON.stringify(coreEntry)};
    try {
      console.log(JSON.stringify({ ok: await ${fn}(${JSON.stringify(options)}) }));
    } catch (e) {
      console.log(JSON.stringify({ error: { name: e.name, code: e.code, message: e.message, hint: e.hint } }));
    }`;
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd,
    encoding: "utf8",
    timeout: 10_000,
  });
  if (child.status !== 0 || child.stdout === "") {
    throw new Error(`loader process failed: ${child.stderr}`);
  }
  return { outcome: JSON.parse(child.stdout) as Outcome, stderr: child.stderr };
}

const root = realpathSync(mkdtempSync(join(tmpdir(), "shakedown-config-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));

let counter = 0;
/** A fresh project folder containing the given files. */
function project(files: Record<string, string>): string {
  const dir = join(root, `p${counter++}`);
  mkdirSync(dir);
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(join(dir, name), content);
  }
  return dir;
}

const MODEL = `{ provider: "openrouter", id: "anthropic/claude-sonnet-5.5" }`;

describe("loadConfig (real Node)", () => {
  it("runs a TypeScript config with type annotations and applies defaults", () => {
    const dir = project({
      "shakedown.config.ts": `
        type Model = { provider: "openrouter"; id: string };
        const model: Model = ${MODEL};
        export default { models: [model], repeats: 3 } satisfies Record<string, unknown>;`,
    });
    const { ok } = load(dir);
    expect(ok?.path).toBe(join(dir, "shakedown.config.ts"));
    expect(ok?.config).toMatchObject({
      repeats: 3,
      agents: ["opencode"],
      tasksDir: "tasks",
      budget: { maxUsdPerRun: 2, maxUsdTotal: 10 },
      allowHosts: [],
      secrets: [],
    });
    expect(ok?.paths).toEqual({ tasksDir: join(dir, "tasks"), outDir: join(dir, ".shakedown") });
    expect(ok?.hash).toMatch(/^[a-f0-9]{64}$/);
  });

  it('supports `import { defineConfig } from "@shakedownhq/core"`, as users will write it', () => {
    const dir = project({
      "shakedown.config.ts": `
        import { defineConfig } from "@shakedownhq/core";
        export default defineConfig({ models: [${MODEL}] });`,
    });
    mkdirSync(join(dir, "node_modules/@shakedownhq"), { recursive: true });
    symlinkSync(packageRoot, join(dir, "node_modules/@shakedownhq/core"), "dir");
    expect(load(dir).ok?.config.models).toHaveLength(1);
  });

  it("gives the same hash on any machine and whatever the key order", () => {
    const a = project({
      "shakedown.config.mjs": `export default { repeats: 2, models: [${MODEL}] };`,
    });
    const b = project({
      "shakedown.config.ts": `export default { models: [${MODEL}], repeats: 2 };`,
    });
    expect(load(a).ok?.hash).toBe(load(b).ok?.hash);
  });

  it("changes the hash when a setting changes", () => {
    const a = project({
      "shakedown.config.mjs": `export default { repeats: 2, models: [${MODEL}] };`,
    });
    const b = project({
      "shakedown.config.mjs": `export default { repeats: 3, models: [${MODEL}] };`,
    });
    expect(load(a).ok?.hash).not.toBe(load(b).ok?.hash);
  });

  it("loads the file given with configPath, relative to cwd", () => {
    const dir = project({});
    mkdirSync(join(dir, "conf"));
    writeFileSync(
      join(dir, "conf/custom.mjs"),
      `export default { tasksDir: "../t", models: [${MODEL}] };`,
    );
    const { ok } = load(dir, { configPath: "conf/custom.mjs" });
    expect(ok?.paths.tasksDir).toBe(join(dir, "t")); // relative to the config file, not cwd
  });

  it("CONFIG_NOT_FOUND with a hint when there is no config", () => {
    const { error } = load(project({}));
    expect(error?.code).toBe("CONFIG_NOT_FOUND");
    expect(error?.hint).toContain("--config");
  });

  it("refuses to guess when two config files exist", () => {
    const body = `export default { models: [${MODEL}] };`;
    const { error } = load(project({ "shakedown.config.ts": body, "shakedown.config.mjs": body }));
    expect(error?.code).toBe("INVALID_CONFIG");
    expect(error?.message).toContain("shakedown.config.ts, shakedown.config.mjs");
  });

  it("explains that enums aren't supported", () => {
    const dir = project({
      "shakedown.config.ts": `enum Repeat { Few = 2 }\nexport default { repeats: Repeat.Few, models: [${MODEL}] };`,
    });
    const { error } = load(dir);
    expect(error?.code).toBe("INVALID_CONFIG");
    expect(error?.hint).toContain("enum");
  });

  it("loads a config from a project whose package.json has no type, without Node's warning", () => {
    // What `npm init` writes: no "type". Node loads the config as an ES module
    // anyway, after a warning about the user's project that only alarms.
    const dir = project({
      "package.json": `{ "name": "fresh" }`,
      "shakedown.config.ts": `export default { models: [${MODEL}] };`,
    });
    const { outcome, stderr } = loadWithStderr(dir);
    expect(outcome.ok?.config.models).toHaveLength(1);
    expect(stderr).not.toContain("MODULE_TYPELESS_PACKAGE_JSON");
  });

  it("still lets every other warning through", () => {
    const dir = project({
      "package.json": `{ "name": "fresh" }`,
      "shakedown.config.ts": `process.emitWarning("from the config", { code: "SHAKEDOWN_TEST" });
        export default { models: [${MODEL}] };`,
    });
    const { outcome, stderr } = loadWithStderr(dir);
    expect(outcome.ok?.config.models).toHaveLength(1);
    expect(stderr).toContain("SHAKEDOWN_TEST");
  });

  it("explains the fix when the project is CommonJS", () => {
    const dir = project({
      "package.json": `{ "type": "commonjs" }`,
      "shakedown.config.ts": `export default { models: [${MODEL}] };`,
    });
    expect(load(dir).error?.hint).toContain("shakedown.config.mts");
  });

  it("reports an error thrown by the config file itself", () => {
    const dir = project({ "shakedown.config.mjs": `throw new Error("boom from config");` });
    const { error } = load(dir);
    expect(error?.code).toBe("INVALID_CONFIG");
    expect(error?.message).toContain("boom from config");
  });

  it("requires a default export", () => {
    const { error } = load(project({ "shakedown.config.mjs": "export const config = {};" }));
    expect(error?.message).toContain("no default export");
  });

  it("lists every invalid field with its path", () => {
    const dir = project({
      "shakedown.config.mjs": `export default {
        models: [],
        repeat: 3,
        budget: { maxUsdPerRun: 50, maxUsdTotal: 5 },
        secrets: [{ env: "stripe-key", hosts: [] }],
      };`,
    });
    const { error } = load(dir);
    expect(error?.code).toBe("INVALID_CONFIG");
    for (const fragment of [
      'Unrecognized key: "repeat"',
      "→ at models",
      "→ at budget.maxUsdPerRun",
      "→ at secrets[0].env",
      "→ at secrets[0].hosts",
    ]) {
      expect(error?.message).toContain(fragment);
    }
  });
});

describe("loadConfigOrDefaults (real Node)", () => {
  const defaultModel = { provider: "openrouter", id: "anthropic/claude-sonnet-5.5" };

  it("uses Shakedown's defaults in cwd when there is no config file", () => {
    const dir = project({});
    const { ok } = load(dir, { defaultModel }, "loadConfigOrDefaults");
    expect(ok).toMatchObject({
      path: join(dir, "shakedown.config.ts"),
      fromFile: false,
      paths: { tasksDir: join(dir, "tasks"), outDir: join(dir, ".shakedown") },
      config: { models: [defaultModel], secrets: [], repeats: 1 },
    });
    expect(ok?.hash).toMatch(/^[a-f0-9]{64}$/);
  });

  it("loads the config file when there is one", () => {
    const dir = project({
      "shakedown.config.ts": `export default { tasksDir: "my-tasks", models: [${MODEL}] };`,
    });
    const { ok } = load(dir, { defaultModel }, "loadConfigOrDefaults");
    expect(ok).toMatchObject({ fromFile: true, paths: { tasksDir: join(dir, "my-tasks") } });
  });

  it("still fails when the config named with configPath is missing", () => {
    const { error } = load(
      project({}),
      { configPath: "nope.ts", defaultModel },
      "loadConfigOrDefaults",
    );
    expect(error?.code).toBe("CONFIG_NOT_FOUND");
  });
});

// ADR 0074: YAML and JSON configs, read as data and validated by the same schema.
describe("YAML and JSON configs (real Node)", () => {
  const SAME = {
    ts: `export default {
  models: [{ provider: "anthropic", id: "claude-sonnet-5-5", price: { inputPerMTok: 3, outputPerMTok: 15 } }],
  repeats: 2,
  allowHosts: ["localhost:4010"],
  secrets: [{ env: "TEAM_API_KEY", hosts: ["localhost"], methods: "any" }],
};`,
    yaml: `# a comment
models:
  - provider: anthropic
    id: claude-sonnet-5-5
    price: { inputPerMTok: 3, outputPerMTok: 15 }
repeats: 2
allowHosts: ["localhost:4010"]
secrets:
  - env: TEAM_API_KEY
    hosts: [localhost]
    methods: any
`,
    json: JSON.stringify({
      $schema: "https://unpkg.com/@shakedownhq/shakedown@0/config.schema.json",
      models: [
        {
          provider: "anthropic",
          id: "claude-sonnet-5-5",
          price: { inputPerMTok: 3, outputPerMTok: 15 },
        },
      ],
      repeats: 2,
      allowHosts: ["localhost:4010"],
      secrets: [{ env: "TEAM_API_KEY", hosts: ["localhost"], methods: "any" }],
    }),
  };

  it("loads the same config in all three formats to the same object and hash", () => {
    const ts = load(project({ "shakedown.config.ts": SAME.ts })).ok;
    const yaml = load(project({ "shakedown.config.yaml": SAME.yaml })).ok;
    const yml = load(project({ "shakedown.config.yml": SAME.yaml })).ok;
    const json = load(project({ "shakedown.config.json": SAME.json })).ok;
    expect(ts?.config.repeats).toBe(2);
    for (const other of [yaml, yml, json]) {
      expect(other?.config).toEqual(ts?.config);
      expect(other?.hash).toBe(ts?.hash);
    }
    expect(json?.config).not.toHaveProperty("$schema");
  });

  it("gives the same validation error whatever the format", () => {
    const bad = (format: "ts" | "yaml" | "json") =>
      load(
        project({
          [`shakedown.config.${format}`]: {
            ts: `export default { repeats: 0, models: [${MODEL}] };`,
            yaml: `repeats: 0\nmodels: [{ provider: openrouter, id: anthropic/claude-sonnet-5.5 }]\n`,
            json: `{"repeats": 0, "models": [${JSON.stringify({ provider: "openrouter", id: "anthropic/claude-sonnet-5.5" })}]}`,
          }[format],
        }),
      ).error;
    const [ts, yaml, json] = [bad("ts"), bad("yaml"), bad("json")];
    expect(ts?.code).toBe("INVALID_CONFIG");
    const detail = (message = "") => message.slice(message.indexOf(": ") + 2);
    expect(detail(yaml?.message)).toBe(detail(ts?.message));
    expect(detail(json?.message)).toBe(detail(ts?.message));
    expect(yaml?.message).toContain("repeats");
  });

  it("refuses an unknown key in YAML, as it does in TypeScript", () => {
    const { error } = load(
      project({
        "shakedown.config.yaml": `modles: []\nmodels: [{ provider: openrouter, id: x/y }]\n`,
      }),
    );
    expect(error?.code).toBe("INVALID_CONFIG");
    expect(error?.message).toContain("modles");
  });

  it("says where broken YAML or JSON is", () => {
    const yaml = load(
      project({ "shakedown.config.yaml": "models:\n  - provider: openrouter\n   id: x\n" }),
    ).error;
    expect(yaml?.code).toBe("INVALID_CONFIG");
    expect(yaml?.message).toMatch(/line \d/);
    const json = load(project({ "shakedown.config.json": `{ "models": [], }` })).error;
    expect(json?.code).toBe("INVALID_CONFIG");
    expect(json?.hint).toContain("trailing commas");
    const dup = load(
      project({ "shakedown.config.yaml": "repeats: 1\nrepeats: 2\nmodels: []\n" }),
    ).error;
    expect(dup?.message).toMatch(/unique|duplicate/i);
  });

  it("calls an empty file empty", () => {
    const { error } = load(project({ "shakedown.config.yaml": "# nothing yet\n" }));
    expect(error?.code).toBe("INVALID_CONFIG");
    expect(error?.message).toContain("is empty");
  });

  it("refuses to guess between a TypeScript and a YAML config", () => {
    const { error } = load(
      project({
        "shakedown.config.ts": `export default { models: [${MODEL}] };`,
        "shakedown.config.yaml": "models: [{ provider: openrouter, id: x/y }]\n",
      }),
    );
    expect(error?.code).toBe("INVALID_CONFIG");
    expect(error?.message).toContain("shakedown.config.ts, shakedown.config.yaml");
  });

  it("never runs a YAML config's contents", () => {
    // A tag YAML could use to build objects is just an unknown tag here.
    const { error, ok } = load(
      project({ "shakedown.config.yaml": `models: !!js/function "function () { return 1 }"\n` }),
    );
    expect(ok).toBeUndefined();
    expect(error?.code).toBe("INVALID_CONFIG");
  });
});
