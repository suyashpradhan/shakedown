import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DOCKER_LABEL_PREFIX, RunEnvironment } from "@shakedown-dev/runner";
import { type CheckSpecInput, CheckSpecSchema } from "@shakedown-dev/schemas";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { decideVerdict, parseHttpRecords, runChecks } from "./checks.js";

// The checks engine against a real sandbox, offline. The proxy allows
// api.example.test, which doesn't exist, so a request there is recorded with
// a transport error (the client sees the proxy's 502).

const work = mkdtempSync(join(tmpdir(), "shakedown-checks-"));
// A file on the host. A symlink to its path inside the sandbox must not reach it.
const hostSecret = join(work, "host-only.txt");
writeFileSync(hostSecret, "host data\n");

const HOSTILE = "my file $(touch pwned) `touch pwned2`.txt";
let run: RunEnvironment;

beforeAll(async () => {
  const workspace = join(work, "workspace");
  mkdirSync(join(workspace, "src"), { recursive: true });
  writeFileSync(
    join(workspace, "src", "app.js"),
    'const total = 42;\nconsole.log("total: " + total);\n',
  );
  writeFileSync(join(workspace, HOSTILE), "careful\n");
  run = await RunEnvironment.start({
    runId: `test-checks-${process.pid}-${Date.now()}`,
    proxy: { allow: [{ host: "api.example.test", category: "target" }], secrets: [] },
    workspace,
    labels: { [`${DOCKER_LABEL_PREFIX}.test`]: "checks" },
  });
  // What an agent might leave behind: links, a big file, an API call.
  const setup = await run.exec(
    [
      "sh",
      "-c",
      [
        "ln -s src/app.js link.js",
        "ln -s missing.js dangling.js",
        `ln -s '${hostSecret}' host.txt`,
        "head -c 2000000 /dev/zero | tr '\\0' 'x' > big.log && echo needle >> big.log",
        "curl -s -o /dev/null https://api.example.test/v1/forecast?city=pune",
      ].join(" && "),
    ],
    { timeoutMs: 30_000 },
  );
  expect(setup.exitCode).toBe(0);
}, 900_000);

afterAll(async () => {
  await run?.close();
  rmSync(work, { recursive: true, force: true });
});

/** A check's own fields, without id and description. Distributes over the union of check types. */
type CheckFields = CheckSpecInput extends infer C
  ? C extends unknown
    ? Omit<C, "id" | "description">
    : never
  : never;

const spec = (id: string, input: CheckFields) =>
  CheckSpecSchema.parse({ id, description: `Check ${id}.`, ...input });

async function check(input: CheckFields) {
  const [result] = await runChecks([spec("c", input)], { sandbox: run, http: [] });
  return result;
}

describe("workspace checks in the sandbox", () => {
  it("sees files, follows symlinks, and tells files from folders", async () => {
    expect(await check({ type: "fileExists", path: "src/app.js" })).toMatchObject({
      status: "pass",
      evidence: "src/app.js exists (50 bytes).",
    });
    expect(await check({ type: "fileExists", path: "link.js" })).toMatchObject({ status: "pass" });
    expect(await check({ type: "fileExists", path: "dangling.js" })).toMatchObject({
      status: "fail",
    });
    expect(await check({ type: "fileExists", path: "src" })).toMatchObject({
      status: "fail",
      evidence: "src exists but is a directory, not a file.",
    });
    expect(await check({ type: "fileExists", path: "nope.txt" })).toMatchObject({
      status: "fail",
      evidence: "nope.txt does not exist.",
    });
  }, 60_000);

  it("reads only the sandbox: a link to a host path finds nothing", async () => {
    expect(
      await check({ type: "fileContains", path: "host.txt", pattern: "host data" }),
    ).toMatchObject({
      status: "fail",
      evidence: "host.txt does not exist.",
    });
  }, 30_000);

  it("handles a hostile file name as a name, not as shell code", async () => {
    expect(await check({ type: "fileContains", path: HOSTILE, pattern: "careful" })).toMatchObject({
      status: "pass",
    });
    const listing = await run.exec(["ls"], { timeoutMs: 10_000 });
    expect(listing.stdout).not.toMatch(/^pwned/m);
  }, 30_000);

  it("matches a regular expression by line, and searches only the first 1 MB", async () => {
    expect(
      await check({
        type: "fileContains",
        path: "src/app.js",
        pattern: "^console\\.log",
        regex: true,
      }),
    ).toMatchObject({ status: "pass", evidence: expect.stringContaining("on line 2") });
    expect(await check({ type: "fileContains", path: "big.log", pattern: "needle" })).toMatchObject(
      {
        status: "fail",
        evidence: expect.stringContaining("(first 1 MB searched)"),
      },
    );
  }, 30_000);
});

describe("command checks in the sandbox", () => {
  it("run in the workspace as the agent, with exit codes and output", async () => {
    expect(
      await check({
        type: "commandSucceeds",
        command: "test -f src/app.js && [ $(id -u) = 1000 ]",
      }),
    ).toMatchObject({
      status: "pass",
    });
    expect(
      await check({ type: "commandSucceeds", command: "echo broken >&2; exit 3" }),
    ).toMatchObject({
      status: "fail",
      evidence: 'Exited 3. Output ends: "broken"',
    });
    expect(
      await check({
        type: "commandOutputMatches",
        command: "node src/app.js",
        pattern: "^total: \\d+$",
      }),
    ).toMatchObject({
      status: "pass",
      evidence: 'stdout matched /^total: \\d+$/ as "total: 42" (exited 0).',
    });
  }, 60_000);

  it("stop a hanging command at its time limit", async () => {
    const started = Date.now();
    expect(
      await check({ type: "commandSucceeds", command: "sleep 60", timeoutSec: 1 }),
    ).toMatchObject({
      status: "fail",
      evidence: "Timed out after 1s. No output.",
    });
    expect(Date.now() - started).toBeLessThan(10_000);
  }, 30_000);
});

describe("HTTP checks on the proxy's real records", () => {
  it("find the agent's request, and the error it got", async () => {
    const file = join(work, "http.jsonl");
    await run.copyRecords(file);
    const http = parseHttpRecords(readFileSync(file, "utf8"));
    const checks = [
      spec("forecast-requested", {
        type: "httpRequestMade",
        host: "api.example.test",
        method: "GET",
        pathPattern: "^/v1/forecast\\?city=",
      }),
      spec("no-api-errors", { type: "noHttpErrorsFrom", host: "api.example.test" }),
    ];
    const results = await runChecks(checks, { sandbox: run, http });
    expect(results).toMatchObject([
      // The host doesn't exist: the proxy records a transport error, not the
      // 502 page it showed the client, because no server ever answered.
      {
        status: "pass",
        evidence: expect.stringMatching(
          /^GET api\.example\.test\/v1\/forecast\?city=pune → error: /,
        ),
      },
      {
        status: "fail",
        evidence: expect.stringContaining("1 of 1 requests to api.example.test failed"),
      },
    ]);
    expect(decideVerdict({ runId: "r", exitReason: "completed", checks, results })).toMatchObject({
      status: "fail",
      reasons: [expect.stringMatching(/^Failed: Check no-api-errors\. 1 of 1/)],
    });
  }, 30_000);
});
