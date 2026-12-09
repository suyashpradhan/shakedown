import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import {
  type HttpExchange,
  type ReportBundle,
  type RunDetail,
  SCHEMA_VERSION,
  ShakedownError,
  type ShareBundle,
  ShareBundleSchema,
} from "@shakedownhq/schemas";
import type { z } from "zod";
import { writeAtomic } from "../atomic-write.js";
import { REGISTRY_HOSTS } from "../sandbox-profiles.js";
import type { Secret } from "../secrets.js";
import { SHAKEDOWN_VERSION } from "../version.js";
import { readReport, readRunDetail } from "./bundle.js";
import { createRedactor } from "./redact.js";

// The share bundle (ADR 0058): one check and every run it links to, slimmed
// and redacted, as one file. `shakedown share --dry-run` writes it for the
// user to read; `shakedown share` uploads the same bytes, compressed.

export interface ShareOptions {
  outDir: string;
  checkId: string;
  /** Every key whose value must not leave (`knownSecrets`). */
  secrets: readonly Secret[];
  homeDir?: string;
  projectDir?: string;
  now?: () => Date;
}

/** The runs a report links to: the check's own, then its experiments', each once. */
export function shareRunIds(report: ReportBundle): string[] {
  const ids = report.check.runs.map((r) => r.runId);
  for (const e of report.experiments?.experiments ?? []) {
    if (e.status === "measured") ids.push(...e.baseline.runIds, ...e.fix.runIds);
  }
  return [...new Set(ids)];
}

/**
 * A model-provider request as the Run page shows it: method, URL, status and
 * timing. A package registry's answer loses only its body
 * (`slimRegistryExchange`). Its body is the agent's whole conversation so far, and its headers
 * carry the key's placeholder and session ids; neither is shown anywhere.
 */
export function slimModelExchange(exchange: HttpExchange): HttpExchange {
  if (REGISTRY_HOSTS.has(exchange.request.host.toLowerCase()))
    return slimRegistryExchange(exchange);
  if (exchange.category !== "llm") return exchange;
  const { body: _req, ...request } = exchange.request;
  const response =
    exchange.response === undefined
      ? undefined
      : (({ body: _res, ...rest }) => ({ ...rest, headers: {} }))(exchange.response);
  return {
    ...exchange,
    request: { ...request, headers: {} },
    ...(response === undefined ? {} : { response }),
  };
}

/**
 * A package registry's answer, kept but for its body. A task may list the
 * registry among its hosts, so this goes by host, not by category. Registry
 * metadata holds every package author's email, and none of it says anything
 * about the docs. Docs pages, wherever they're served, keep their bodies.
 */
export function slimRegistryExchange(exchange: HttpExchange): HttpExchange {
  if (exchange.response?.body === undefined) return exchange;
  const { body: _body, ...response } = exchange.response;
  return { ...exchange, response };
}

/**
 * Builds the share bundle for a check: reads it and its runs, slims model
 * traffic, redacts every string, and checks no known key is left.
 *
 * @throws ShakedownError `INVALID_ARGUMENT` when the check isn't there, and
 *   `INTERNAL` if a known key's value survived redaction (nothing is written).
 */
export function buildShareBundle(options: ShareOptions): ShareBundle {
  const report = readReport(options.outDir, options.checkId);
  const runs: RunDetail[] = [];
  const unreadableRuns: string[] = [];
  for (const runId of shareRunIds(report)) {
    try {
      const run = readRunDetail(options.outDir, runId);
      runs.push({ ...run, http: run.http.map(slimModelExchange) });
    } catch {
      unreadableRuns.push(runId);
    }
  }
  const redactor = createRedactor({
    secrets: options.secrets,
    ...(options.homeDir === undefined ? {} : { homeDir: options.homeDir }),
    ...(options.projectDir === undefined ? {} : { projectDir: options.projectDir }),
  });
  const redacted = redactor.value({ report, runs });
  const parsed = ShareBundleSchema.safeParse({
    schemaVersion: SCHEMA_VERSION,
    kind: "shakedown-share",
    createdAt: (options.now?.() ?? new Date()).toISOString(),
    shakedownVersion: SHAKEDOWN_VERSION,
    report: redacted.report,
    runs: redacted.runs,
    omitted: { modelTraffic: true, registryBodies: true, unreadableRuns },
    redaction: redactor.counts(),
  });
  if (!parsed.success) throw unshareable(parsed.error.issues, redacted);
  const bundle = parsed.data;
  const leaks = redactor.leaks(bundle);
  if (leaks.length > 0) {
    throw new ShakedownError(
      "INTERNAL",
      `the share bundle still holds the value of ${leaks.join(", ")} after redaction; nothing was written`,
      { hint: "This is a bug in Shakedown's redactor. Please report it, without the bundle." },
    );
  }
  return bundle;
}

/**
 * The bundle no longer fits its schema after redaction. The likely cause is a
 * known value replaced inside a field with a format, such as a URL: say which.
 */
function unshareable(
  issues: readonly z.core.$ZodIssue[],
  redacted: { report: unknown; runs: unknown },
): ShakedownError {
  const broken = issues.slice(0, 3).map((issue) => {
    const value = issue.path.reduce<unknown>(
      (at, key) =>
        at !== null && typeof at === "object"
          ? (at as Record<PropertyKey, unknown>)[key]
          : undefined,
      redacted,
    );
    const names =
      typeof value === "string" ? [...value.matchAll(/\[secret ([^\]]+)\]/g)].map((m) => m[1]) : [];
    return { field: issue.path.join("."), names };
  });
  const names = [...new Set(broken.flatMap((b) => b.names))];
  const fields = broken.map((b) => b.field).join(", ");
  if (names.length === 0) {
    return new ShakedownError(
      "INTERNAL",
      `the share bundle doesn't fit its schema after redaction (${fields})`,
      {
        hint: "This is a bug in Shakedown's redactor. Please report it, without the bundle.",
      },
    );
  }
  return new ShakedownError(
    "SHARE_FAILED",
    `replacing the value of ${names.join(", ")} broke ${fields}; nothing was written`,
    {
      hint: `If ${names.join(", ")} isn't a secret, take it out of .env (or set it in the shell instead) and share again.`,
    },
  );
}

export interface WrittenShare {
  path: string;
  /** Size of the file as written (JSON). */
  bytes: number;
  /** Size of the same bytes gzipped: what the upload sends. */
  gzipBytes: number;
  /** Those gzipped bytes: the file as written, so what's uploaded is what can be read. */
  gzipped: Uint8Array;
}

/** Writes the bundle to `<outDir>/shares/<checkId>.json`, replacing an earlier one. */
export function writeShareBundle(outDir: string, bundle: ShareBundle): WrittenShare {
  const dir = join(outDir, "shares");
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${bundle.report.checkId}.json`);
  const text = `${JSON.stringify(bundle, null, 2)}\n`;
  writeAtomic(path, text);
  const gzipped = gzipSync(text);
  return { path, bytes: Buffer.byteLength(text), gzipBytes: gzipped.length, gzipped };
}

/**
 * Reads a share bundle file back, as `shakedown view --share` shows it.
 *
 * @throws ShakedownError `INVALID_ARGUMENT` when there's no such file, or it
 *   isn't a share bundle this version can read.
 */
export function readShareBundle(path: string): ShareBundle {
  const hint = "Write one with: shakedown share --dry-run";
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(path, "utf8"));
  } catch (cause) {
    const missing = (cause as NodeJS.ErrnoException).code === "ENOENT";
    throw new ShakedownError(
      "INVALID_ARGUMENT",
      missing ? `there's no file at ${path}` : `${path} isn't a share bundle: it isn't JSON`,
      { hint, cause },
    );
  }
  const parsed = ShareBundleSchema.safeParse(value);
  if (!parsed.success) {
    throw new ShakedownError(
      "INVALID_ARGUMENT",
      `${path} isn't a share bundle this version of Shakedown can read`,
      { hint, cause: parsed.error },
    );
  }
  return parsed.data;
}
