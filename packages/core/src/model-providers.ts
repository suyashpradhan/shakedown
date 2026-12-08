import type { OpenCodeModel } from "@shakedownhq/runner";
import {
  type Model,
  type ModelPrice,
  type ModelProtocol,
  type ModelProvider,
  type ShakedownConfig,
  ShakedownError,
} from "@shakedownhq/schemas";

// Where each model is called, and with which key (ADR 0070). Nearly every
// model server speaks one of two wire formats, OpenAI's or Anthropic's, so a
// provider is data: an address, a key name and a format. OpenRouter keeps its
// own adapter only because it reports what each call cost.

/** How Shakedown talks to a model server. */
export type ModelWire = ModelProtocol | "openrouter";

interface Preset {
  wire: ModelWire;
  baseURL: string;
  /** Unset for a server that needs no key. */
  keyEnv?: string;
}

/** The named providers. A new provider speaking either format is one row. `custom` has none. */
export const MODEL_PRESETS = {
  openrouter: {
    wire: "openrouter",
    baseURL: "https://openrouter.ai/api/v1",
    keyEnv: "OPENROUTER_API_KEY",
  },
  openai: { wire: "openai", baseURL: "https://api.openai.com/v1", keyEnv: "OPENAI_API_KEY" },
  anthropic: {
    wire: "anthropic",
    baseURL: "https://api.anthropic.com/v1",
    keyEnv: "ANTHROPIC_API_KEY",
  },
  ollama: { wire: "openai", baseURL: "http://localhost:11434/v1" },
} as const satisfies Record<Exclude<ModelProvider, "custom">, Preset>;

/** A model with its preset filled in: everything needed to call it. */
export interface ResolvedModel {
  provider: ModelProvider;
  id: string;
  wire: ModelWire;
  /** No trailing slash. */
  baseURL: string;
  /** The variable holding the key; undefined when the server needs none. */
  keyEnv: string | undefined;
  /** The only host the key may be sent to. */
  host: string;
  /** The address's port, written or implied by its scheme. */
  port: number;
  /** `"reported"` when the provider reports each call's cost (OpenRouter). */
  price: ModelPrice | "reported";
}

/** Fills in a model's preset. The config schema has already checked the combination. */
export function resolveModel(model: Model): ResolvedModel {
  const preset: Preset | undefined =
    model.provider === "custom" ? undefined : MODEL_PRESETS[model.provider];
  const wire = model.protocol ?? preset?.wire;
  const baseURL = model.baseURL ?? preset?.baseURL;
  if (wire === undefined || baseURL === undefined) {
    throw new ShakedownError(
      "INVALID_CONFIG",
      `model ${model.id}: a custom provider needs protocol and baseURL, which a check's files don't record`,
      { hint: "Run it from the config that lists the model, with its protocol and baseURL." },
    );
  }
  const price = model.price ?? (wire === "openrouter" ? "reported" : undefined);
  if (price === undefined) {
    throw new ShakedownError(
      "INVALID_CONFIG",
      `model ${model.id}: ${model.provider} doesn't report cost, so it needs a price`,
      { hint: 'Add price: { inputPerMTok, outputPerMTok } in US dollars, or price: "free".' },
    );
  }
  const url = new URL(baseURL);
  return {
    provider: model.provider,
    id: model.id,
    wire,
    baseURL: baseURL.replace(/\/+$/, ""),
    keyEnv: model.keyEnv ?? preset?.keyEnv,
    host: url.hostname.replace(/^\[(.*)\]$/, "$1"),
    port: url.port === "" ? (url.protocol === "https:" ? 443 : 80) : Number(url.port),
    price,
  };
}

/** What Shakedown's own calls use on OpenRouter when the config names no helper model. */
export const DEFAULT_HELPER_MODEL: Model = {
  provider: "openrouter",
  id: "anthropic/claude-sonnet-5.5",
};

/**
 * The model Shakedown's own calls use: `helperModel`, else OpenRouter with a
 * default per job when the first agent model is on OpenRouter, else that first
 * model itself. A team on one provider then needs only that provider's key.
 */
export function helperModelOf(config: Pick<ShakedownConfig, "models" | "helperModel">): {
  model: Model;
  /** False when each job keeps its own default model id (OpenRouter, nothing configured). */
  explicit: boolean;
} {
  if (config.helperModel !== undefined) return { model: config.helperModel, explicit: true };
  const first = config.models[0];
  if (first === undefined || first.provider === "openrouter") {
    return { model: DEFAULT_HELPER_MODEL, explicit: false };
  }
  return { model: first, explicit: true };
}

/**
 * Every model the config calls, agents' and Shakedown's own, with the key
 * each needs. A key two models share is one entry, sent to both hosts.
 */
export function modelKeys(config: ShakedownConfig): Map<string, string[]> {
  const keys = new Map<string, string[]>();
  for (const model of [...config.models, helperModelOf(config).model]) {
    const resolved = resolveModel(model);
    if (resolved.keyEnv === undefined) continue;
    const hosts = keys.get(resolved.keyEnv) ?? [];
    if (!hosts.includes(resolved.host)) hosts.push(resolved.host);
    keys.set(resolved.keyEnv, hosts);
  }
  return keys;
}

/** `$0.40 / $1.60 per 1M tokens`, `free`, or `reported by OpenRouter`: shown next to costs. */
export function describePrice(price: ResolvedModel["price"]): string {
  if (price === "reported") return "reported by OpenRouter";
  if (price === "free") return "free";
  return `$${price.inputPerMTok} in / $${price.outputPerMTok} out per 1M tokens`;
}

/** What a call cost at `price`. Undefined for `"reported"`: the provider says. */
export function costFromPrice(
  price: ResolvedModel["price"],
  tokens: { inputTokens: number; outputTokens: number },
): number | undefined {
  if (price === "reported") return undefined;
  if (price === "free") return 0;
  return (
    (tokens.inputTokens * price.inputPerMTok + tokens.outputTokens * price.outputPerMTok) / 1e6
  );
}

/** Whether an address is this machine, which the sandbox can't reach yet (ADR 0071). */
export function isLoopback(host: string): boolean {
  return (
    host === "localhost" || host.endsWith(".localhost") || host === "::1" || /^127\./.test(host)
  );
}

/**
 * How OpenCode, in the sandbox, reaches the model (ADR 0070). OpenRouter uses
 * OpenCode's built-in entry. Anything else gets an entry that declares the
 * model with its price, so OpenCode's reported cost, which the run's spend
 * limit adds up, comes from the config. The key is read from the sandbox's
 * environment, where it's a placeholder the proxy swaps on the way out.
 */
export function openCodeModel(model: ResolvedModel): OpenCodeModel {
  const apiKey = model.keyEnv === undefined ? {} : { apiKey: `{env:${model.keyEnv}}` };
  if (model.wire === "openrouter") {
    return model.baseURL === MODEL_PRESETS.openrouter.baseURL
      ? { provider: "openrouter", id: model.id }
      : {
          provider: "openrouter",
          id: model.id,
          providerConfig: { options: { baseURL: model.baseURL, ...apiKey } },
        };
  }
  const price =
    model.price === "reported" || model.price === "free"
      ? { input: 0, output: 0 }
      : { input: model.price.inputPerMTok, output: model.price.outputPerMTok };
  const models = { [model.id]: { name: model.id, tool_call: true, cost: price } };
  if (model.wire === "anthropic") {
    return {
      provider: "anthropic",
      id: model.id,
      providerConfig: { options: { baseURL: model.baseURL, ...apiKey }, models },
    };
  }
  return {
    // Not OpenCode's own `openai` entry, which speaks OpenAI's newer Responses
    // API: chat completions is the format every OpenAI-compatible server shares.
    provider: "shakedown",
    id: model.id,
    providerConfig: {
      npm: "@ai-sdk/openai-compatible",
      name: model.provider,
      options: { baseURL: model.baseURL, ...apiKey },
      models,
    },
  };
}

/**
 * The models for ids given on the command line (`--models`). An id the config
 * lists keeps its provider and price. Any other id is taken to be an
 * OpenRouter id when the config's models are on OpenRouter; elsewhere it has
 * no price, so it has to be added to the config first.
 *
 * @throws ShakedownError `INVALID_ARGUMENT` for an unknown id on a priced provider
 */
export function modelsFromIds(ids: readonly string[], configured: readonly Model[]): Model[] {
  return ids.map((id) => {
    const listed = configured.find((m) => m.id === id);
    if (listed !== undefined) return listed;
    const first = configured[0];
    if (first === undefined || first.provider === "openrouter")
      return { provider: "openrouter", id };
    throw new ShakedownError(
      "INVALID_ARGUMENT",
      `model ${id} isn't in the config's models, and ${first.provider} needs each model's price`,
      {
        hint: `Add { provider: "${first.provider}", id: "${id}", price: … } to models in your Shakedown config.`,
      },
    );
  });
}

/**
 * A model as files record it: provider, id and price, never the address or
 * key name. Checks and runs can be shared (ADR 0058), and a company
 * gateway's address is not for a public page.
 */
export function publicModel(model: Model): Model {
  return {
    provider: model.provider,
    id: model.id,
    ...(model.price === undefined ? {} : { price: model.price }),
  };
}

/**
 * The config's full model for one a file recorded (`publicModel`), to run it
 * again. OpenRouter models need nothing more than their id.
 *
 * @throws ShakedownError `INVALID_CONFIG` when the config no longer lists it
 */
export function configuredModel(recorded: Model, configured: readonly Model[]): Model {
  const listed = configured.find((m) => m.provider === recorded.provider && m.id === recorded.id);
  if (listed !== undefined) return listed;
  if (recorded.provider === "openrouter") return { provider: "openrouter", id: recorded.id };
  throw new ShakedownError(
    "INVALID_CONFIG",
    `the check ran ${recorded.provider} model ${recorded.id}, which the config's models no longer list`,
    { hint: "Add it back to models in your Shakedown config, with its address and price." },
  );
}
