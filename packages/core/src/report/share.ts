import { mkdirSync } from "node:fs";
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
} from "@shakedown-dev/schemas";
import { writeAtomic } from "../atomic-write.js";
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
 * timing. Its body is the agent's whole conversation so far, and its headers
 * carry the key's placeholder and session ids; neither is shown anywhere.
 */
export function slimModelExchange(exchange: HttpExchange): HttpExchange {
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
  const bundle = ShareBundleSchema.parse({
    schemaVersion: SCHEMA_VERSION,
    kind: "shakedown-share",
    createdAt: (options.now?.() ?? new Date()).toISOString(),
    shakedownVersion: SHAKEDOWN_VERSION,
    report: redacted.report,
    runs: redacted.runs,
    omitted: { modelTraffic: true, unreadableRuns },
    redaction: redactor.counts(),
  });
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

export interface WrittenShare {
  path: string;
  /** Size of the file as written (JSON). */
  bytes: number;
  /** Size of the same bytes gzipped: what the upload sends. */
  gzipBytes: number;
}

/** Writes the bundle to `<outDir>/shares/<checkId>.json`, replacing an earlier one. */
export function writeShareBundle(outDir: string, bundle: ShareBundle): WrittenShare {
  const dir = join(outDir, "shares");
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${bundle.report.checkId}.json`);
  const text = `${JSON.stringify(bundle, null, 2)}\n`;
  writeAtomic(path, text);
  return {
    path,
    bytes: Buffer.byteLength(text),
    gzipBytes: gzipSync(text).length,
  };
}
