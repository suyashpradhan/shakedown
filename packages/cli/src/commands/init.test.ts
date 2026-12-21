import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_AGENT_MODEL, loadConfig } from "@shakedownhq/core";
import { afterEach, describe, expect, it } from "vitest";
import { ExitCode } from "../exit-codes.js";
import { run } from "../program.js";
import {
  CONFIG_FORMATS,
  configTemplate,
  ignores,
  initProject,
  jsonConfigTemplate,
  yamlConfigTemplate,
} from "./init.js";

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function temp(): string {
  const dir = mkdtempSync(join(tmpdir(), "shakedown-init-"));
  temps.push(dir);
  return dir;
}
const read = (dir: string, name: string) => readFileSync(join(dir, name), "utf8");
const actions = (dir: string) =>
  Object.fromEntries(initProject(dir, "ts").files.map((file) => [file.path, file.action]));

describe("initProject", () => {
  it("starts an empty folder with a config that loads, .env.example and .gitignore", async () => {
    const dir = temp();
    expect(actions(dir)).toEqual({
      "shakedown.config.ts": "created",
      ".env.example": "created",
      ".gitignore": "created",
    });
    const loaded = await loadConfig({ cwd: dir });
    expect(loaded.config.models).toEqual([{ provider: "openrouter", id: DEFAULT_AGENT_MODEL }]);
    expect(loaded.config.repeats).toBe(3);
    expect(loaded.config.budget).toEqual({ maxUsdPerRun: 0.5, maxUsdTotal: 5 });
    expect(read(dir, ".env.example")).toMatch(/^OPENROUTER_API_KEY=$/m);
    expect(read(dir, ".gitignore").split("\n")).toEqual(
      expect.arrayContaining([".env", ".shakedown/"]),
    );
  });

  it("changes nothing when run again", () => {
    const dir = temp();
    initProject(dir, "ts");
    const before = [".gitignore", ".env.example", "shakedown.config.ts"].map((f) => read(dir, f));
    expect(Object.values(actions(dir))).toEqual(["unchanged", "unchanged", "unchanged"]);
    expect([".gitignore", ".env.example", "shakedown.config.ts"].map((f) => read(dir, f))).toEqual(
      before,
    );
  });

  it("keeps a config of any accepted name, and writes no second one", () => {
    const dir = temp();
    writeFileSync(join(dir, "shakedown.config.mjs"), "export default { models: [] };\n");
    const result = initProject(dir);
    expect(result.files[0]).toMatchObject({ path: "shakedown.config.mjs", action: "unchanged" });
    expect(result.configPath).toBe(join(dir, "shakedown.config.mjs"));
    expect(() => read(dir, "shakedown.config.ts")).toThrow();
    expect(read(dir, "shakedown.config.mjs")).toBe("export default { models: [] };\n");
  });

  it("writes shakedown.config.mts in a CommonJS project, and it loads", async () => {
    const dir = temp();
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "x", type: "commonjs" }));
    expect(initProject(dir).files[0]).toMatchObject({ path: "shakedown.config.mts" });
    expect((await loadConfig({ cwd: dir })).config.repeats).toBe(3);
  });

  it("adds only what .gitignore lacks, however it's written there, keeping the rest", () => {
    const dir = temp();
    writeFileSync(join(dir, ".gitignore"), "node_modules\n/.env");
    expect(initProject(dir).files[2]).toMatchObject({
      action: "updated",
      note: "ignores .shakedown/",
    });
    const text = read(dir, ".gitignore");
    expect(text.startsWith("node_modules\n/.env\n")).toBe(true);
    expect(text.split("\n").filter((line) => line.includes(".env"))).toEqual(["/.env"]);
    expect(text).toMatch(/^\.shakedown\/$/m);

    const other = temp();
    writeFileSync(join(other, ".gitignore"), ".env\n.shakedown\n");
    expect(initProject(other).files[2]).toMatchObject({ action: "unchanged" });
  });

  it("knows Next.js's .env* already ignores .env, unless a later line un-ignores it (ADR 0079)", () => {
    const next = temp();
    writeFileSync(join(next, ".gitignore"), "# env files\n.env*\n!.env.example\n");
    expect(initProject(next).files[2]).toMatchObject({
      action: "updated",
      note: "ignores .shakedown/",
    });
    expect(
      read(next, ".gitignore")
        .split("\n")
        .filter((l) => l === ".env"),
    ).toEqual([]);

    expect(ignores("/.env*", ".env")).toBe(true);
    expect(ignores(".shakedown*/", ".shakedown/")).toBe(true);
    expect(ignores(".env*\n!.env", ".env")).toBe(false);
    expect(ignores(".env.local", ".env")).toBe(false);
    expect(ignores("*", ".env")).toBe(false);
    expect(ignores("# .env", ".env")).toBe(false);
  });

  it("adds the key to an .env.example that lacks it, and leaves one that has it", () => {
    const dir = temp();
    writeFileSync(join(dir, ".env.example"), "STRIPE_SECRET_KEY=");
    expect(initProject(dir).files[1]).toMatchObject({ action: "updated" });
    expect(read(dir, ".env.example")).toMatch(
      /^STRIPE_SECRET_KEY=\n\n(#.*\n)+OPENROUTER_API_KEY=\n$/,
    );

    const other = temp();
    writeFileSync(join(other, ".env.example"), "OPENROUTER_API_KEY=x\n");
    expect(initProject(other).files[1]).toMatchObject({ action: "unchanged" });
    expect(read(other, ".env.example")).toBe("OPENROUTER_API_KEY=x\n");
  });

  it("never writes or reads .env itself", () => {
    const dir = temp();
    writeFileSync(join(dir, ".env"), "OPENROUTER_API_KEY=sk_or_fake_init_test\n");
    initProject(dir);
    expect(read(dir, ".env")).toBe("OPENROUTER_API_KEY=sk_or_fake_init_test\n");
    expect(read(dir, ".env.example")).not.toContain("sk_or_fake");
  });

  it("creates a folder that doesn't exist yet", () => {
    const dir = join(temp(), "a", "b");
    initProject(dir, "ts");
    expect(read(dir, "shakedown.config.ts")).toBe(configTemplate());
  });

  it("names no type import that would run: the config works without @shakedownhq/shakedown installed", () => {
    const imports = configTemplate()
      .split("\n")
      .filter((line) => line.startsWith("import"));
    expect(imports).toEqual([
      'import type { ShakedownConfigInput } from "@shakedownhq/shakedown";',
    ]);
  });
});

// ADR 0074: the config in the format the repository already uses.
describe("initProject formats", () => {
  it("writes TypeScript in a folder with a package.json, YAML in any other", () => {
    const js = temp();
    writeFileSync(join(js, "package.json"), "{}\n");
    expect(initProject(js).files[0]?.path).toBe("shakedown.config.ts");
    expect(initProject(temp()).files[0]?.path).toBe("shakedown.config.yaml");
  });

  it("writes the format asked for, and each loads to the same settings", async () => {
    const loaded = [];
    for (const format of CONFIG_FORMATS) {
      const dir = temp();
      writeFileSync(join(dir, "package.json"), "{}\n");
      const result = initProject(dir, format);
      expect(result.files[0]?.path).toBe(
        { ts: "shakedown.config.ts", yaml: "shakedown.config.yaml", json: "shakedown.config.json" }[
          format
        ],
      );
      loaded.push(await loadConfig({ cwd: dir }));
    }
    const [ts, ...others] = loaded;
    for (const other of others) {
      expect(other.config).toEqual(ts?.config);
      expect(other.hash).toBe(ts?.hash);
    }
  });

  it("points YAML and JSON editors at the published JSON Schema", () => {
    const url = "https://unpkg.com/@shakedownhq/shakedown@0/config.schema.json";
    expect(yamlConfigTemplate().split("\n")[0]).toBe(`# yaml-language-server: $schema=${url}`);
    expect(JSON.parse(jsonConfigTemplate()).$schema).toBe(url);
  });

  it("keeps an existing YAML config instead of adding a TypeScript one", () => {
    const dir = temp();
    writeFileSync(join(dir, "shakedown.config.yml"), "models: []\n");
    expect(initProject(dir, "ts").files[0]).toMatchObject({
      path: "shakedown.config.yml",
      action: "unchanged",
    });
    expect(() => read(dir, "shakedown.config.ts")).toThrow();
  });

  it("says the JSON file is a config, not a commented one", () => {
    expect(initProject(temp(), "json").files[0]?.note).toBe("a config to edit");
  });
});

describe("shakedown init", () => {
  function capture() {
    let out = "";
    return {
      io: {
        stdout: (text: string) => {
          out += text;
        },
        stderr: () => {},
      },
      out: () => out,
    };
  }

  it("prints what it did and what to do next", async () => {
    const dir = temp();
    mkdirSync(join(dir, "docs-check"));
    const { io, out } = capture();
    const code = await run(["node", "shakedown", "init", join(dir, "docs-check")], io);
    expect(code).toBe(ExitCode.Success);
    // No package.json there, so not a JavaScript project: YAML (ADR 0074).
    expect(out()).toMatch(/Created .*shakedown\.config\.yaml: a commented config to edit/);
    expect(out()).toContain("npx @shakedownhq/shakedown doctor");
    expect(out()).toContain("docs/getting-started.md");
    expect(out()).toContain("check <docs URL> --dry-run");
    expect(out()).toContain("check <docs URL> --smoke");
    // After `npx @shakedownhq/shakedown init` there's no `shakedown` command, and
    // `npx shakedown` fetches an unrelated package: every step names the scope.
    const steps = out().split("Next:")[1] ?? "";
    expect(steps.match(/(?<!@shakedownhq\/)\bshakedown (doctor|check)\b/g)).toBeNull();
  });

  it("prints the files as JSON with --json", async () => {
    const dir = temp();
    const { io, out } = capture();
    const code = await run(["node", "shakedown", "init", dir, "--json"], io);
    expect(code).toBe(ExitCode.Success);
    const json = JSON.parse(out().slice(out().indexOf("{")));
    expect(json).toMatchObject({ command: "init", ok: true, dir });
    expect(json.files.map((f: { action: string }) => f.action)).toEqual([
      "created",
      "created",
      "created",
    ]);
  });

  it("takes --format, and refuses one it doesn't know", async () => {
    const dir = temp();
    const { io, out } = capture();
    expect(await run(["node", "shakedown", "init", dir, "--format", "json"], io)).toBe(
      ExitCode.Success,
    );
    expect(out()).toMatch(/Created .*shakedown\.config\.json/);
    const bad = capture();
    const code = await run(["node", "shakedown", "init", temp(), "--format", "toml"], bad.io);
    expect(code).toBe(ExitCode.UsageOrConfigError);
  });

  it("is listed in --help", async () => {
    const { io, out } = capture();
    await run(["node", "shakedown", "--help"], io);
    expect(out()).toMatch(/init \[options\] \[dir\]\s+start a Shakedown project/);
  });
});
