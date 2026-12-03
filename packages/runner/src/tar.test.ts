import { execFileSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ShakedownError } from "@shakedown-dev/schemas";
import { afterAll, describe, expect, it } from "vitest";
import { createTar, type TarEntry, tarEntriesFromDirectory } from "./tar.js";

// The system's own tar is the judge: it rejects a header with a bad checksum
// or a malformed field. That's bsdtar on macOS and GNU tar on Linux (CI).

const root = mkdtempSync(join(tmpdir(), "shakedown-tar-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let counter = 0;
const fresh = () => {
  const dir = join(root, `t${counter++}`);
  mkdirSync(dir);
  return dir;
};

function extract(entries: TarEntry[]): string {
  const dir = fresh();
  const archive = join(dir, "archive.tar");
  writeFileSync(archive, createTar(entries));
  const out = join(dir, "out");
  mkdirSync(out);
  execFileSync("tar", ["-xf", archive, "-C", out]);
  return out;
}

function listing(entries: TarEntry[]): string {
  const archive = join(fresh(), "archive.tar");
  writeFileSync(archive, createTar(entries));
  return execFileSync("tar", ["--numeric-owner", "-tvf", archive], { encoding: "utf8" });
}

describe("createTar", () => {
  it("writes files and folders that tar extracts byte for byte, with their modes", () => {
    const binary = Buffer.from([0, 1, 2, 255, 254, 10]);
    const out = extract([
      { path: "src", type: "dir", mode: 0o755 },
      { path: "src/index.js", type: "file", mode: 0o644, content: "console.log('hi');\n" },
      { path: "run.sh", type: "file", mode: 0o755, content: "#!/bin/sh\necho ok\n" },
      { path: "blob.bin", type: "file", mode: 0o600, content: binary },
      { path: "empty.txt", type: "file", mode: 0o644, content: "" },
      { path: "exactly-512.txt", type: "file", mode: 0o644, content: "x".repeat(512) },
    ]);
    expect(readFileSync(join(out, "src/index.js"), "utf8")).toBe("console.log('hi');\n");
    expect(readFileSync(join(out, "blob.bin"))).toEqual(binary);
    expect(readFileSync(join(out, "empty.txt"), "utf8")).toBe("");
    expect(readFileSync(join(out, "exactly-512.txt"), "utf8")).toBe("x".repeat(512));
    expect(statSync(join(out, "run.sh")).mode & 0o777).toBe(0o755);
    expect(statSync(join(out, "blob.bin")).mode & 0o777).toBe(0o600);
  });

  it("records the owner, which docker cp --archive applies", () => {
    const text = listing([
      { path: "a.txt", type: "file", mode: 0o644, content: "a", uid: 1000, gid: 1000 },
      { path: "b.txt", type: "file", mode: 0o644, content: "b" },
    ]);
    const [a, b] = text.trim().split("\n");
    expect(a).toMatch(/\b1000[ /]+1000\b/);
    expect(b).toMatch(/\b0[ /]+0\b/);
  });

  it("splits paths over 100 bytes into ustar's prefix and name", () => {
    const deep = `${"d".repeat(60)}/${"e".repeat(60)}/file-with-a-long-name.txt`;
    expect(Buffer.byteLength(deep)).toBeGreaterThan(100);
    const out = extract([{ path: deep, type: "file", mode: 0o644, content: "deep" }]);
    expect(readFileSync(join(out, deep), "utf8")).toBe("deep");
  });

  it("refuses a path it can't store", () => {
    const tooLong = `${"x".repeat(101)}.txt`; // one name over 100 bytes: no slash to split at
    expect(() => createTar([{ path: tooLong, type: "file", mode: 0o644 }])).toThrow(
      /path too long/,
    );
  });

  it.each(["/etc/passwd", "../outside", "a/../../b", "a//b", "./a", ""])(
    "refuses the unsafe path %j, so an archive can't write outside its target",
    (path) => {
      expect(() => createTar([{ path, type: "file", mode: 0o644 }])).toThrow(ShakedownError);
    },
  );
});

describe("tarEntriesFromDirectory", () => {
  it("takes every file and folder below the directory, with modes and the given owner", () => {
    const dir = fresh();
    mkdirSync(join(dir, "lib"));
    writeFileSync(join(dir, "lib", "x.js"), "x");
    writeFileSync(join(dir, "tool.sh"), "#!/bin/sh\n");
    chmodSync(join(dir, "tool.sh"), 0o755);

    const entries = tarEntriesFromDirectory(dir, { uid: 1000, gid: 1000 });
    expect(entries.map((e) => [e.path, e.type, e.mode, e.uid])).toEqual([
      ["lib", "dir", 0o755, 1000],
      ["lib/x.js", "file", 0o644, 1000],
      ["tool.sh", "file", 0o755, 1000],
    ]);
    const out = extract(entries);
    expect(readFileSync(join(out, "lib/x.js"), "utf8")).toBe("x");
  });

  it("refuses a symlink, which could point anywhere on the host", () => {
    const dir = fresh();
    symlinkSync("/etc/hosts", join(dir, "hosts"));
    expect(() => tarEntriesFromDirectory(dir, { uid: 0, gid: 0 })).toThrow(
      /not a regular file or folder/,
    );
  });
});
