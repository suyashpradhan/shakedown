import { z } from "zod";
import { HostnameSchema } from "./common.js";

/** An environment variable name, e.g. `STRIPE_SECRET_KEY`. */
export const EnvVarNameSchema = z
  .string()
  .regex(/^[A-Z_][A-Z0-9_]*$/, "use an UPPER_SNAKE_CASE environment variable name");

/** Model providers Shakedown can route agent traffic through. */
export const ModelProviderSchema = z.enum(["openrouter"]);
export type ModelProvider = z.infer<typeof ModelProviderSchema>;

export const ModelSchema = z.strictObject({
  provider: ModelProviderSchema,
  /** The provider's model id, e.g. `anthropic/claude-sonnet-5.5` on OpenRouter. */
  id: z.string().min(1),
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
  /** OpenRouter model id. */
  model: z.string().min(1).default(DEFAULT_JUDGE_MODEL),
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
  /** How many times each task × agent × model runs. Agents are nondeterministic. */
  repeats: z.int().min(1).max(20).default(1),
  budget: BudgetSchema.prefault({}),
  /** Extra hosts the sandbox may reach, beyond the model provider and the task targets. */
  allowHosts: z.array(HostnameSchema).default([]),
  judge: JudgeConfigSchema.optional(),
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
