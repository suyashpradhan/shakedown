import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ShakedownError } from "@shakedown-dev/schemas";

// A minimal tar writer, so files reach containers through `docker cp -` on
// stdin: real keys never touch the host disk, and file owners can be set (the
// agent must own its workspace). We write our own rather than shell out to
// `tar` because macOS's tar adds extended attributes (com.apple.provenance)
// that Docker refuses to extract, and adding a dependency for ~80 lines of a
// fixed format isn't worth it (ADR 0020).
//
// Format: POSIX ustar. Each entry is a 512-byte header followed by its data,
// padded to a multiple of 512 bytes. The archive ends with two zero blocks.

const BLOCK = 512;

export interface TarEntry {
  /** Relative path with `/` separators, e.g. `src/index.js`. */
  path: string;
  type: "file" | "dir";
  /** Permission bits, e.g. 0o644. */
  mode: number;
  /** Default 0 (root). Docker applies it only with `docker cp --archive`. */
  uid?: number;
  gid?: number;
  /** File contents. Ignored for directories. */
  content?: Buffer | string;
  /** Modification time. Default: now. */
  mtime?: Date;
}

export function createTar(entries: readonly TarEntry[]): Buffer {
  const parts: Buffer[] = [];
  for (const entry of entries) {
    const data =
      entry.type === "file"
        ? Buffer.isBuffer(entry.content)
          ? entry.content
          : Buffer.from(entry.content ?? "", "utf8")
        : Buffer.alloc(0);
    parts.push(header(entry, data.length));
    if (data.length > 0) {
      parts.push(data, Buffer.alloc(padding(data.length)));
    }
  }
  parts.push(Buffer.alloc(BLOCK * 2));
  return Buffer.concat(parts);
}

function header(entry: TarEntry, size: number): Buffer {
  const path = entry.type === "dir" ? `${checkPath(entry.path)}/` : checkPath(entry.path);
  const { name, prefix } = splitPath(path);
  const block = Buffer.alloc(BLOCK);
  block.write(name, 0, 100, "utf8");
  octal(block, 100, 8, entry.mode & 0o7777);
  octal(block, 108, 8, entry.uid ?? 0);
  octal(block, 116, 8, entry.gid ?? 0);
  octal(block, 124, 12, size);
  octal(block, 136, 12, Math.floor((entry.mtime ?? new Date()).getTime() / 1000));
  block.write(" ".repeat(8), 148, 8, "ascii"); // checksum counts as spaces while summing
  block.write(entry.type === "dir" ? "5" : "0", 156, 1, "ascii");
  block.write("ustar\0", 257, 6, "ascii");
  block.write("00", 263, 2, "ascii");
  block.write(prefix, 345, 155, "utf8");
  // The checksum is the sum of all header bytes, as 6 octal digits, NUL, space.
  let sum = 0;
  for (const byte of block) sum += byte;
  block.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, 8, "ascii");
  return block;
}

/** Writes `value` as zero-padded octal, filling the field but its last byte (NUL). */
function octal(block: Buffer, offset: number, length: number, value: number): void {
  const digits = value.toString(8);
  if (digits.length > length - 1) {
    throw new ShakedownError("INTERNAL", `tar: ${value} doesn't fit in ${length - 1} octal digits`);
  }
  block.write(`${digits.padStart(length - 1, "0")}\0`, offset, length, "ascii");
}

function padding(size: number): number {
  return (BLOCK - (size % BLOCK)) % BLOCK;
}

/** Relative, `/`-separated, no `.` or `..` parts: an archive can't write outside its target. */
function checkPath(path: string): string {
  const parts = path.split("/");
  if (
    path === "" ||
    path.startsWith("/") ||
    parts.some((p) => p === "" || p === "." || p === "..")
  ) {
    throw new ShakedownError("INTERNAL", `tar: refusing unsafe path ${JSON.stringify(path)}`);
  }
  return path;
}

/**
 * ustar stores paths over 100 bytes as prefix (up to 155) + "/" + name (up to
 * 100), split at a slash.
 */
function splitPath(path: string): { name: string; prefix: string } {
  if (Buffer.byteLength(path) <= 100) return { name: path, prefix: "" };
  const trimmed = path.endsWith("/") ? path.slice(0, -1) : path;
  const suffix = path.endsWith("/") ? "/" : "";
  for (let i = trimmed.lastIndexOf("/"); i > 0; i = trimmed.lastIndexOf("/", i - 1)) {
    const prefix = trimmed.slice(0, i);
    const name = trimmed.slice(i + 1) + suffix;
    if (Buffer.byteLength(prefix) <= 155 && Buffer.byteLength(name) <= 100) {
      return { name, prefix };
    }
  }
  throw new ShakedownError("INVALID_TASK", `path too long for the sandbox: ${path}`, {
    hint: "Keep fixture paths under 255 bytes, with no single file or folder name over 100.",
  });
}

/**
 * Entries for everything under `dir` (not `dir` itself), owned by `uid:gid`,
 * keeping each file's permission bits. Only regular files and folders: a
 * symlink in task fixtures could point anywhere on the host, so it's refused.
 */
export function tarEntriesFromDirectory(
  dir: string,
  owner: { uid: number; gid: number },
): TarEntry[] {
  const entries: TarEntry[] = [];
  const walk = (relative: string): void => {
    const names = readdirSync(join(dir, relative)).sort();
    for (const name of names) {
      const path = relative === "" ? name : `${relative}/${name}`;
      const full = join(dir, path);
      const stat = lstatSync(full);
      const base = { path, mode: stat.mode & 0o777, mtime: stat.mtime, ...owner };
      if (stat.isDirectory()) {
        entries.push({ ...base, type: "dir" });
        walk(path);
      } else if (stat.isFile()) {
        entries.push({ ...base, type: "file", content: readFileSync(full) });
      } else {
        throw new ShakedownError("INVALID_TASK", `${full} is not a regular file or folder`, {
          hint: "Task fixtures may contain only files and folders (no symlinks, sockets or devices).",
        });
      }
    }
  };
  walk("");
  return entries;
}
