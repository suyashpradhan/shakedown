import { join } from "node:path";
import type { Generation, HttpExchange, UnprovedTask } from "@shakedownhq/schemas";
import { endpointOf, errorBody, isSpecProbe } from "../analyze/recovered.js";
import { GENERATED_DIR } from "../generate/generation.js";
import { RunStore } from "../run-store.js";

// Tasks the writer couldn't prove (ADR 0079). The task writer reads the docs
// and writes a reference solution from them; when the product refuses that
// solution's requests, the docs most likely taught something the product
// doesn't do. Such a task is never run by agents, so without this the check
// would only say "6 of 8 tasks written" and the worst docs mistakes would
// vanish from the report.

/**
 * Statuses that point at what the docs taught: a wrong header, body, unit,
 * path or method. Left out: 401 and 403 (the writer's key setup), 409 and 429
 * (the server's state).
 */
const REFUSALS = new Set([400, 404, 405, 406, 412, 415, 422, 428]);

/**
 * Every task idea rejected when its reference solution ran, with the first
 * request the product refused in its last proof run, when there was one.
 * Runs that can't be read give no refusal rather than an error: the record is
 * a report, not a reason to fail the check.
 */
export function unprovedTasks(generation: Generation, outDir: string): UnprovedTask[] {
  const store = new RunStore(join(outDir, GENERATED_DIR, generation.generationId));
  return generation.tasks.flatMap((t) => {
    if (t.status !== "rejected" || t.stage !== "prove") return [];
    const lastRun = t.runIds.at(-1);
    const refused = lastRun === undefined ? undefined : firstRefusal(readHttp(store, lastRun));
    return [
      {
        ...(t.taskId === undefined ? {} : { taskId: t.taskId }),
        title: t.title,
        docsPages: t.docsPages,
        ...(t.whyDocsNeeded === undefined ? {} : { whyDocsNeeded: t.whyDocsNeeded }),
        ...(refused === undefined ? {} : { refused }),
      },
    ];
  });
}

function readHttp(store: RunStore, runId: string): HttpExchange[] {
  try {
    return store.readHttp(runId);
  } catch {
    return [];
  }
}

/** The first request to the product it refused in a way the docs could explain. */
function firstRefusal(http: readonly HttpExchange[]): UnprovedTask["refused"] {
  const product = [...http]
    .filter((h) => h.category !== "llm" && h.blocked === undefined)
    .sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  for (const h of product) {
    const status = h.response?.status;
    if (status === undefined || !REFUSALS.has(status) || isSpecProbe(h)) continue;
    const endpoint = endpointOf(h.request.url);
    if (endpoint === undefined) continue;
    const said = errorBody(h.response?.body?.text);
    return {
      method: h.request.method.toUpperCase(),
      endpoint,
      status,
      ...(said.code === undefined ? {} : { code: said.code }),
      message: said.message,
    };
  }
  return undefined;
}
