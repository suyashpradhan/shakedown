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

/**
 * A key the product under test needs, e.g. a Stripe test key. The sandbox only
 * ever sees a placeholder; the proxy swaps in the real value, and only on
 * requests to `hosts`, so the key can't be sent anywhere else.
 */
export const SecretSpecSchema = z.strictObject({
  /** Name of the variable holding the real value, in the environment or `.env`. */
  env: EnvVarNameSchema,
  hosts: z.array(HostnameSchema).min(1),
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
