import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type Generation,
  type GenerationTask,
  type HttpExchange,
  SCHEMA_VERSION,
} from "@shakedownhq/schemas";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GENERATED_DIR } from "../generate/generation.js";
import { RunStore } from "../run-store.js";
import { unprovedTasks } from "./unproved.js";

const GENERATION = "20261210-120000-acme-test-ab12";
const PAYMENTS = "https://acme.test/docs/payments";

let out: string;
beforeEach(() => {
  out = mkdtempSync(join(tmpdir(), "shakedown-unproved-"));
});
afterEach(() => rmSync(out, { recursive: true, force: true }));

/** Saves a proof run, as the task writer does, under the generation's folder. */
function proofRun(runId: string, http: HttpExchange[]): string {
  const store = new RunStore(join(out, GENERATED_DIR, GENERATION));
  const writer = store.create({
    schemaVersion: SCHEMA_VERSION,
    runId,
    taskId: "pay-an-order",
    taskVersion: 1,
    taskHash: "a".repeat(64),
    agent: { name: "reference", version: "0" },
    model: { provider: "openrouter", id: "m" },
    repeatIndex: 0,
    configHash: "c".repeat(64),
    shakedownVersion: "0.0.0",
    startedAt: "2026-12-10T12:00:00.000Z",
  });
  writer.writeHttp(http.map((h) => `${JSON.stringify(h)}\n`).join(""));
  return runId;
}

function exchange(
  id: string,
  t: number,
  method: string,
  url: string,
  status: number,
  body?: string,
): HttpExchange {
  return {
    id,
    startedAt: new Date(Date.parse("2026-12-10T12:00:00.000Z") + t * 1000).toISOString(),
    durationMs: 5,
    category: "target",
    request: { method, url, host: new URL(url).host, headers: {} },
    response: {
      status,
      headers: { "content-type": "application/json" },
      ...(body === undefined
        ? {}
        : { body: { text: body, totalBytes: body.length, truncated: false } }),
    },
  };
}

function task(overrides: Partial<GenerationTask>): GenerationTask {
  return {
    title: "Pay an order",
    status: "rejected",
    stage: "prove",
    taskId: "pay-an-order",
    whyDocsNeeded: "Amounts are in dollars.",
    docsPages: [PAYMENTS],
    repaired: true,
    runIds: [],
    problems: ["- the reference solution failed"],
    ...overrides,
  };
}

function generation(tasks: GenerationTask[]): Generation {
  return {
    schemaVersion: SCHEMA_VERSION,
    generationId: GENERATION,
    startUrl: "https://acme.test/docs",
    model: "m",
    requested: tasks.length,
    startedAt: "2026-12-10T12:00:00.000Z",
    endedAt: "2026-12-10T12:05:00.000Z",
    costUsd: 0,
    pages: { read: 1, skipped: 0, discovery: "links", truncated: false },
    tasks,
  };
}

describe("unprovedTasks", () => {
  it("quotes the first request the API refused in the last proof run, skipping spec probes", () => {
    const first = proofRun("20261210-120000-pay-an-order-r0-aaaa", [
      exchange("a", 1, "POST", "https://acme.test/api/v1/payments", 400),
    ]);
    const last = proofRun("20261210-120000-pay-an-order-r1-bbbb", [
      exchange("p", 1, "GET", "https://acme.test/openapi.json", 404),
      exchange("o", 2, "GET", "https://acme.test/api/v1/orders/ord_5002", 200),
      exchange(
        "x",
        3,
        "POST",
        "https://acme.test/api/v1/payments",
        422,
        '{"error":{"code":"invalid_amount","message":"amount must be an integer number of cents"}}',
      ),
      exchange("y", 4, "POST", "https://acme.test/api/v1/payments", 400),
    ]);
    expect(unprovedTasks(generation([task({ runIds: [first, last] })]), out)).toEqual([
      {
        taskId: "pay-an-order",
        title: "Pay an order",
        docsPages: [PAYMENTS],
        whyDocsNeeded: "Amounts are in dollars.",
        refused: {
          method: "POST",
          endpoint: "/api/v1/payments",
          status: 422,
          code: "invalid_amount",
          message: "amount must be an integer number of cents",
        },
      },
    ]);
  });

  it("lists a task with no refusal, or no readable run, without one", () => {
    const fine = proofRun("20261210-120000-pay-an-order-r0-cccc", [
      exchange("a", 1, "GET", "https://acme.test/api/v1/payments", 200),
      exchange("b", 2, "GET", "https://acme.test/api/v1/payments/pay_1", 401),
    ]);
    const found = unprovedTasks(
      generation([
        task({ runIds: [fine] }),
        task({ taskId: "refund", title: "Refund", runIds: ["20261210-120000-refund-r0-dddd"] }),
      ]),
      out,
    );
    expect(found.map((t) => [t.taskId, t.refused])).toEqual([
      ["pay-an-order", undefined],
      ["refund", undefined],
    ]);
  });

  it("leaves out accepted tasks and ideas rejected before they were run", () => {
    expect(
      unprovedTasks(
        generation([
          task({ status: "accepted" }),
          task({ stage: "generate", taskId: undefined, title: "Bad idea" }),
        ]),
        out,
      ),
    ).toEqual([]);
  });
});
