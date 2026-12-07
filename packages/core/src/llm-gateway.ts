import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createOpenRouter } from "@openrouter/ai-sdk-provider";
import { ShakedownError } from "@shakedownhq/schemas";
import {
  APICallError,
  generateText,
  NoObjectGeneratedError,
  Output,
  RetryError,
  zodSchema,
} from "ai";
import { z } from "zod";
import { abortedError } from "./abort.js";
import { writeAtomic } from "./atomic-write.js";
import { canonicalJson, sha256Hex } from "./hash.js";
import type { Secret } from "./secrets.js";

// Every model call Shakedown makes for itself (generating tasks, judging runs)
// goes through here, never straight to the AI SDK (ADR 0028). The agents under
// test don't: they call their model from inside the sandbox, through the proxy.
//
// One call = one structured answer, validated against a zod schema. On top of
// the AI SDK this adds four things:
// 1. Cost: the dollar cost OpenRouter reports for each call is added up.
// 2. A spend limit: once the total reaches it, further calls are refused.
// 3. A cache: the same request returns the saved answer, at no cost.
// 4. Errors that name the problem and never contain the API key.

/**
 * Part of every cache key. Bump it when a change here would make a saved
 * answer wrong for the same inputs (e.g. how prompts are sent).
 */
export const LLM_CACHE_VERSION = 1;

/** What OpenRouter is called with unless a test points elsewhere. */
export const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";

export interface LlmGatewayOptions {
  /** The OpenRouter key. Revealed once, to build the provider. */
  apiKey: Secret;
  /** Calls are refused once the reported cost of this gateway's calls reaches this, in US dollars. */
  maxUsd: number;
  /** Folder for saved answers, e.g. `.shakedown/cache/llm`. Leave out to turn caching off. */
  cacheDir?: string;
  /** For tests: a server that speaks OpenRouter's chat completions API. */
  baseURL?: string;
  /** Retries on rate limits and server errors (the AI SDK's backoff). Default 2. */
  maxRetries?: number;
  /** Cancels a call in flight and refuses new ones: they throw ABORTED. */
  signal?: AbortSignal;
}

export interface StructuredRequest<T> {
  /** What the call is for, e.g. `judge`. Named in errors. */
  purpose: string;
  /** OpenRouter model id, e.g. `anthropic/claude-sonnet-5.5`. */
  model: string;
  system?: string;
  prompt: string;
  /**
   * Shape of the answer. Providers enforce it with strict JSON schema, which
   * wants every property required: use `.nullable()` rather than `.optional()`.
   */
  schema: z.ZodType<T>;
  /** Name for the schema, sent to the model. Default `answer`. */
  schemaName?: string;
  /** Upper bound on the answer's length. Required, because it bounds the call's cost. */
  maxOutputTokens: number;
  /** Default 0: the same question should get the same answer. */
  temperature?: number;
}

export interface LlmUsage {
  inputTokens: number;
  outputTokens: number;
  /** What this call cost. 0 when the answer came from the cache. */
  costUsd: number;
}

export interface StructuredResult<T> {
  object: T;
  usage: LlmUsage;
  /** True when the answer came from the cache. */
  cached: boolean;
}

/** One saved answer, at `<cacheDir>/<key>.json`. */
const CacheEntrySchema = z.strictObject({
  version: z.literal(LLM_CACHE_VERSION),
  model: z.string(),
  createdAt: z.string(),
  object: z.unknown(),
  /** What the original call cost, kept for reference. */
  usage: z.strictObject({
    inputTokens: z.number(),
    outputTokens: z.number(),
    costUsd: z.number(),
  }),
});

/** The part of OpenRouter's provider metadata the gateway reads. */
const OpenRouterUsageSchema = z.object({
  openrouter: z.object({ usage: z.object({ cost: z.number().nonnegative() }) }),
});

export class LlmGateway {
  readonly maxUsd: number;
  readonly #apiKey: Secret;
  readonly #provider: ReturnType<typeof createOpenRouter>;
  readonly #cacheDir: string | undefined;
  readonly #maxRetries: number;
  readonly #signal: AbortSignal | undefined;
  #spentUsd = 0;

  constructor(options: LlmGatewayOptions) {
    if (!(options.maxUsd > 0)) {
      throw new ShakedownError(
        "INTERNAL",
        `the spend limit must be positive, got ${options.maxUsd}`,
      );
    }
    this.maxUsd = options.maxUsd;
    this.#apiKey = options.apiKey;
    this.#cacheDir = options.cacheDir;
    this.#maxRetries = options.maxRetries ?? 2;
    this.#signal = options.signal;
    this.#provider = createOpenRouter({
      apiKey: options.apiKey.reveal(),
      baseURL: options.baseURL ?? OPENROUTER_BASE_URL,
      compatibility: "strict",
    });
  }

  /** Reported cost of every call so far, in US dollars. Cached answers add nothing. */
  get spentUsd(): number {
    return this.#spentUsd;
  }

  /**
   * Asks the model for one answer of the given shape.
   *
   * The limit is checked before each call, against what earlier calls cost.
   * Calls already in flight can each still add their own cost, so the total
   * can pass the limit by at most one call per concurrent caller;
   * `maxOutputTokens` bounds how much that is.
   *
   * @throws ShakedownError `BUDGET_EXCEEDED` before calling, once the limit is reached
   * @throws ShakedownError `LLM_FAILED` if the call fails or the answer doesn't fit the schema
   */
  async generateObject<T>(request: StructuredRequest<T>): Promise<StructuredResult<T>> {
    const schemaName = request.schemaName ?? "answer";
    const temperature = request.temperature ?? 0;
    const key = sha256Hex(
      canonicalJson({
        version: LLM_CACHE_VERSION,
        model: request.model,
        system: request.system ?? null,
        prompt: request.prompt,
        schemaName,
        // The JSON schema the model is actually sent, so any change to the
        // zod schema (a field, a description) is a different request.
        schema: await zodSchema(request.schema).jsonSchema,
        maxOutputTokens: request.maxOutputTokens,
        temperature,
      }),
    );

    const saved = this.#readCache(key, request.schema);
    if (saved !== undefined) {
      return {
        object: saved.object,
        usage: { inputTokens: saved.inputTokens, outputTokens: saved.outputTokens, costUsd: 0 },
        cached: true,
      };
    }

    if (this.#signal?.aborted) throw abortedError();
    if (this.#spentUsd >= this.maxUsd) {
      throw new ShakedownError(
        "BUDGET_EXCEEDED",
        `${request.purpose}: model calls have cost $${this.#spentUsd.toFixed(4)}, ` +
          `which reached the limit of $${this.maxUsd.toFixed(2)}`,
        {
          hint: "Raise the limit, or rerun: answers already received are cached and cost nothing.",
        },
      );
    }

    let result: Awaited<ReturnType<typeof generateText>>;
    let object: T;
    try {
      const response = await generateText({
        model: this.#provider(request.model, { usage: { include: true } }),
        ...(request.system !== undefined ? { system: request.system } : {}),
        prompt: request.prompt,
        output: Output.object({ schema: request.schema, name: schemaName }),
        maxOutputTokens: request.maxOutputTokens,
        temperature,
        maxRetries: this.#maxRetries,
        // Prompts hold the product's docs and the agents' transcripts. Keep
        // them out of any telemetry integration that happens to be loaded.
        telemetry: { isEnabled: false },
        ...(this.#signal === undefined ? {} : { abortSignal: this.#signal }),
      });
      result = response;
      object = response.output;
    } catch (error) {
      if (this.#signal?.aborted) throw abortedError();
      throw this.#failure(request, error);
    }

    const usage: LlmUsage = {
      inputTokens: result.usage.inputTokens ?? 0,
      outputTokens: result.usage.outputTokens ?? 0,
      costUsd: this.#cost(request, result.providerMetadata),
    };
    this.#spentUsd += usage.costUsd;
    this.#writeCache(key, request.model, object, usage);
    return { object, usage, cached: false };
  }

  /**
   * The cost OpenRouter reports for the call. Without it the spend limit
   * can't be enforced, so a missing cost is an error rather than a guess.
   */
  #cost(request: StructuredRequest<unknown>, metadata: unknown): number {
    const parsed = OpenRouterUsageSchema.safeParse(metadata);
    if (!parsed.success) {
      throw new ShakedownError(
        "LLM_FAILED",
        `${request.purpose}: OpenRouter didn't report what the call to ${request.model} cost, ` +
          "so the spend limit can't be enforced",
        { hint: "This is OpenRouter's usage accounting; check https://status.openrouter.ai." },
      );
    }
    return parsed.data.openrouter.usage.cost;
  }

  /** Turns an AI SDK error into a ShakedownError whose text can't hold the key. */
  #failure(request: StructuredRequest<unknown>, error: unknown): ShakedownError {
    const where = `${request.purpose}: calling ${request.model}`;
    const cause = RetryError.isInstance(error) ? error.lastError : error;

    if (NoObjectGeneratedError.isInstance(cause)) {
      return new ShakedownError(
        "LLM_FAILED",
        this.#redact(`${where}: the answer didn't match the expected shape: ${cause.message}`),
        {
          hint: "Models sometimes do this; running again usually works. If it keeps failing, try another model.",
        },
      );
    }
    if (APICallError.isInstance(cause)) {
      const status = cause.statusCode;
      const hint =
        status === 401
          ? "Check OPENROUTER_API_KEY: OpenRouter didn't accept it."
          : status === 402
            ? "The OpenRouter account is out of credits."
            : status === 404
              ? `Check the model id: OpenRouter doesn't know ${request.model}.`
              : "Check your network, or https://status.openrouter.ai.";
      const tries = RetryError.isInstance(error) ? ` (after ${error.errors.length} tries)` : "";
      return new ShakedownError(
        "LLM_FAILED",
        this.#redact(
          `${where} failed${status !== undefined ? ` (${status})` : ""}${tries}: ${cause.message}`,
        ),
        { hint },
      );
    }
    const message = cause instanceof Error ? cause.message : String(cause);
    return new ShakedownError("LLM_FAILED", this.#redact(`${where} failed: ${message}`), {
      hint: "Check your network, or https://status.openrouter.ai.",
    });
  }

  #redact(text: string): string {
    return text.replaceAll(this.#apiKey.reveal(), this.#apiKey.toString());
  }

  /** A saved answer, or undefined if there is none or it no longer fits the schema. */
  #readCache<T>(
    key: string,
    schema: z.ZodType<T>,
  ): { object: T; inputTokens: number; outputTokens: number } | undefined {
    if (this.#cacheDir === undefined) {
      return undefined;
    }
    const path = join(this.#cacheDir, `${key}.json`);
    if (!existsSync(path)) {
      return undefined;
    }
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(path, "utf8"));
    } catch {
      // A damaged file is a miss: the call is made again and overwrites it.
      return undefined;
    }
    const entry = CacheEntrySchema.safeParse(raw);
    if (!entry.success) {
      return undefined;
    }
    const object = schema.safeParse(entry.data.object);
    if (!object.success) {
      return undefined;
    }
    return {
      object: object.data,
      inputTokens: entry.data.usage.inputTokens,
      outputTokens: entry.data.usage.outputTokens,
    };
  }

  #writeCache(key: string, model: string, object: unknown, usage: LlmUsage): void {
    if (this.#cacheDir === undefined) {
      return;
    }
    const entry: z.input<typeof CacheEntrySchema> = {
      version: LLM_CACHE_VERSION,
      model,
      createdAt: new Date().toISOString(),
      object,
      usage,
    };
    const text = `${JSON.stringify(entry, null, 2)}\n`;
    // Same last line of defence as the run store: whatever the model said,
    // the key's value never lands on disk.
    if (text.includes(this.#apiKey.reveal())) {
      throw new ShakedownError(
        "INTERNAL",
        `refused to cache an answer that contains the value of ${this.#apiKey.name}`,
      );
    }
    mkdirSync(this.#cacheDir, { recursive: true });
    writeAtomic(join(this.#cacheDir, `${key}.json`), text);
  }
}
