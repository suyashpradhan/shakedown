import { z } from "zod";
import { HostnameSchema } from "./common.js";
import { SandboxConfigSchema } from "./sandbox.js";

/** An environment variable name, e.g. `STRIPE_SECRET_KEY`. */
export const EnvVarNameSchema = z
  .string()
  .regex(/^[A-Z_][A-Z0-9_]*$/, "use an UPPER_SNAKE_CASE environment variable name");

/** Names that mean this machine: inside the sandbox they're the user's machine, for listed ports (ADR 0071). */
export function isLoopbackName(host: string): boolean {
  return host === "localhost" || host.endsWith(".localhost") || /^127(?:\.\d{1,3}){3}$/.test(host);
}

/**
 * An `allowHosts` entry: a hostname, for ports 80 and 443, or `host:port`.
 * This machine needs its port, 1024 or above: the sandbox listens there for it.
 */
export const AllowHostSchema = z
  .string()
  .regex(
    /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*(?::\d{1,5})?$/,
    "expected a lowercase hostname, optionally with :port, e.g. api.example.com or localhost:3000",
  )
  .superRefine((value, ctx) => {
    const [host = "", port] = value.split(":");
    const number = port === undefined ? undefined : Number(port);
    if (number !== undefined && (number < 1 || number > 65535)) {
      ctx.addIssue({ code: "custom", message: `${value}: a port is 1 to 65535` });
    } else if (isLoopbackName(host) && (number === undefined || number < 1024)) {
      ctx.addIssue({
        code: "custom",
        message: `${value}: this machine needs its port, 1024 or above, e.g. localhost:3000`,
      });
    }
  });

/**
 * Where a model is called (ADR 0070). `openai`, `anthropic`, `ollama` and
 * `openrouter` are presets that fill in the address and key name; `custom`
 * takes any address speaking one of the two protocols.
 */
export const ModelProviderSchema = z.enum([
  "openrouter",
  "openai",
  "anthropic",
  "ollama",
  "custom",
]);
export type ModelProvider = z.infer<typeof ModelProviderSchema>;

/** The two wire formats nearly every model server speaks. */
export const ModelProtocolSchema = z.enum(["openai", "anthropic"]);
export type ModelProtocol = z.infer<typeof ModelProtocolSchema>;

/**
 * What a model costs, in US dollars per million tokens, or `"free"` for a
 * local model. Only OpenRouter reports cost itself; for every other provider
 * the spend limits are worked out from this.
 */
export const ModelPriceSchema = z.union([
  z.literal("free"),
  z.strictObject({
    inputPerMTok: z.number().nonnegative().max(1000),
    outputPerMTok: z.number().nonnegative().max(1000),
  }),
]);
export type ModelPrice = z.infer<typeof ModelPriceSchema>;

const ModelBaseUrlSchema = z
  .url({ protocol: /^https?$/, error: "use an http(s) address, e.g. https://llm.example.com/v1" })
  // No URL class here: this package is browser-safe without DOM types (ADR 0005).
  .refine(
    (url) => !/[?#@]/.test(url),
    "the address may not hold a query, a fragment or a user name: put keys in keyEnv",
  );

export const ModelSchema = z
  .strictObject({
    provider: ModelProviderSchema,
    /** The provider's model id, e.g. `anthropic/claude-sonnet-5.5` on OpenRouter, `gpt-4.1-mini` on OpenAI. */
    id: z.string().min(1),
    /** Which wire format a `custom` provider speaks. */
    protocol: ModelProtocolSchema.optional(),
    /** The API's address, ending where the protocol's paths begin (often `/v1`). Overrides a preset's. */
    baseURL: ModelBaseUrlSchema.optional(),
    /** The variable holding the key. Overrides a preset's; leave out for a server that needs none. */
    keyEnv: EnvVarNameSchema.optional(),
    /** Required for every provider but OpenRouter, which reports cost itself. */
    price: ModelPriceSchema.optional(),
  })
  .superRefine((model, ctx) => {
    if (model.provider === "custom") {
      if (model.protocol === undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["protocol"],
          message: 'a custom provider needs protocol: "openai" or "anthropic"',
        });
      }
      if (model.baseURL === undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["baseURL"],
          message: "a custom provider needs baseURL",
        });
      }
    } else if (model.protocol !== undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["protocol"],
        message: `only a custom provider takes protocol; ${model.provider} is fixed`,
      });
    }
    if (model.provider === "openrouter") {
      if (model.price !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["price"],
          message: "OpenRouter reports what each call cost: leave price out",
        });
      }
    } else if (model.price === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["price"],
        message: `${model.provider} doesn't report cost, so the spend limits need price: { inputPerMTok, outputPerMTok } in US dollars, or "free"`,
      });
    }
  });
export type Model = z.infer<typeof ModelSchema>;

/** Coding agents Shakedown can drive. */
export const AgentNameSchema = z.enum(["opencode"]);
export type AgentName = z.infer<typeof AgentNameSchema>;

/** HTTP methods a key's hosts may be limited to (ADR 0069). */
export const AllowedMethodSchema = z.enum([
  "GET",
  "HEAD",
  "OPTIONS",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
]);
export type AllowedMethod = z.infer<typeof AllowedMethodSchema>;

/** What a key's hosts accept when the config doesn't say: reading only (ADR 0069). */
export const READ_ONLY_METHODS = [
  "GET",
  "HEAD",
  "OPTIONS",
] as const satisfies readonly AllowedMethod[];

/** `"any"`, or the methods allowed. Listed methods are upper case. */
export const SecretMethodsSchema = z.union([
  z.literal("any"),
  z
    .array(AllowedMethodSchema)
    .min(1)
    .refine((methods) => new Set(methods).size === methods.length, {
      message: "each method may appear only once",
    }),
]);
export type SecretMethods = z.infer<typeof SecretMethodsSchema>;

/**
 * A key the product under test needs, e.g. a Stripe test key. The sandbox only
 * ever sees a placeholder; the proxy swaps in the real value, and only on
 * requests to `hosts`, so the key can't be sent anywhere else.
 *
 * `methods` limits what those hosts may receive, from any request, with the key
 * or without. The default is read-only, so a forgotten setting can't let an
 * agent change data; a sandbox or test-mode key sets `methods: "any"` (ADR 0069).
 */
export const SecretSpecSchema = z.strictObject({
  /** Name of the variable holding the real value, in the environment or `.env`. */
  env: EnvVarNameSchema,
  hosts: z.array(HostnameSchema).min(1),
  methods: SecretMethodsSchema.default([...READ_ONLY_METHODS]),
});
export type SecretSpec = z.infer<typeof SecretSpecSchema>;

const BudgetSchema = z
  .strictObject({
    /** A run is stopped once its reported model cost reaches this, in US dollars. */
    maxUsdPerRun: z.number().positive().max(100).default(2),
    /** `shakedown run` stops starting new runs once total cost reaches this. */
    maxUsdTotal: z.number().positive().max(1000).default(10),
  })
  .refine((budget) => budget.maxUsdPerRun <= budget.maxUsdTotal, {
    message: "must not exceed maxUsdTotal",
    path: ["maxUsdPerRun"],
  });

/** Default model for Shakedown's own judgement calls. */
export const DEFAULT_JUDGE_MODEL = "anthropic/claude-sonnet-5.5";

/**
 * The judge (ADR 0032). Off unless this section is present: it calls a model
 * for every run that passes its checks. `judge: {}` turns it on with defaults.
 */
const JudgeConfigSchema = z.strictObject({
  /** A model id at `helperModel`'s provider. Default: `helperModel`'s id, or `DEFAULT_JUDGE_MODEL` on OpenRouter. */
  model: z.string().min(1).optional(),
  /** Stop judging once judge calls have cost this much, in US dollars. Later passes stand unjudged. */
  maxUsd: z.number().positive().max(100).default(2),
});

/**
 * `shakedown.config.ts`. Written by people, so unknown keys are rejected.
 * Holds the *names* of secret variables, never their values.
 *
 * Nested objects use `prefault` rather than `default`: in zod 4, `default`
 * returns the given value as-is, skipping the inner defaults.
 */
export const ShakedownConfigSchema = z.strictObject({
  /** Folder of task folders, relative to the config file. */
  tasksDir: z.string().min(1).default("tasks"),
  /** Where run artifacts go, relative to the config file. */
  outDir: z.string().min(1).default(".shakedown"),
  agents: z.array(AgentNameSchema).min(1).default(["opencode"]),
  models: z.array(ModelSchema).min(1),
  /**
   * The model Shakedown's own calls use: writing tasks, the judge, the
   * analysis, fixes. Default: OpenRouter, with a default model per job.
   */
  helperModel: ModelSchema.optional(),
  /** How many times each task × agent × model runs. Agents are nondeterministic. */
  repeats: z.int().min(1).max(20).default(1),
  budget: BudgetSchema.prefault({}),
  /**
   * Extra hosts the sandbox may reach, beyond the model and the task targets:
   * `api.example.com` (ports 80 and 443) or `host:port`. `localhost:<port>`
   * is the user's machine, that port only (ADR 0071).
   */
  allowHosts: z.array(AllowHostSchema).default([]),
  judge: JudgeConfigSchema.optional(),
  /**
   * Which sandbox image tasks run in (ADR 0075). Absent: the `node` profile.
   * Optional, with no default, so configs written before it keep their hash.
   */
  sandbox: SandboxConfigSchema.optional(),
  secrets: z
    .array(SecretSpecSchema)
    .default([])
    .refine((secrets) => new Set(secrets.map((s) => s.env)).size === secrets.length, {
      message: "each env variable may appear only once",
    }),
});
/** The resolved config, with defaults applied. */
export type ShakedownConfig = z.infer<typeof ShakedownConfigSchema>;
/** What a user may write in `shakedown.config.ts` (fields with defaults are optional). */
export type ShakedownConfigInput = z.input<typeof ShakedownConfigSchema>;
