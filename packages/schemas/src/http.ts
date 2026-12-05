import { z } from "zod";
import { RecordedHttpMethodSchema, TextPreviewSchema, TimestampSchema } from "./common.js";

const HeadersSchema = z.record(z.string(), z.string());

/**
 * One request/response pair recorded by the proxy: a line of `http.jsonl`.
 *
 * Recorded *before* the proxy swaps placeholder keys for real ones, so the log
 * only ever contains placeholders. Artifacts written by Shakedown are not
 * user-authored, so unknown keys are tolerated (stripped) for forward compatibility.
 */
export const HttpExchangeSchema = z.object({
  id: z.string().min(1),
  startedAt: TimestampSchema,
  durationMs: z.number().nonnegative(),
  /** `llm`: the agent's model provider. `target`: the product under test. */
  category: z.enum(["llm", "target", "other"]),
  request: z.object({
    method: RecordedHttpMethodSchema,
    url: z.string().min(1),
    host: z.string().min(1),
    headers: HeadersSchema,
    body: TextPreviewSchema.optional(),
  }),
  /** Absent when the request was blocked or failed before a response. */
  response: z
    .object({
      status: z.int().min(100).max(599),
      headers: HeadersSchema,
      body: TextPreviewSchema.optional(),
    })
    .optional(),
  /** Set when a guard refused the request; the agent received an error instead. */
  blocked: z.object({ rule: z.string().min(1), reason: z.string().min(1) }).optional(),
  /** Transport-level failure (DNS, TLS, connection reset), if any. */
  error: z.string().optional(),
  /**
   * Keys whose placeholder appeared in the request, by variable name.
   * `swapped`: the real value was sent (an HTTPS request to a host in the key's scope).
   * `withheld`: the placeholder was sent as-is (the host is not, or the request was plain HTTP).
   */
  secrets: z.object({ swapped: z.array(z.string()), withheld: z.array(z.string()) }).optional(),
  /**
   * Set when the proxy answered the request itself with a page from its serve
   * list (ADR 0042). `label` says which version: `baseline` or `fix` in experiments.
   */
  served: z.object({ label: z.string().min(1) }).optional(),
});
export type HttpExchange = z.infer<typeof HttpExchangeSchema>;
