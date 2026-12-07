import { type Model, type ShakedownConfig, ShakedownError } from "@shakedownhq/schemas";
import { LlmGateway } from "./llm-gateway.js";
import { helperModelOf, modelKeys, type ResolvedModel, resolveModel } from "./model-providers.js";
import { MISSING_SECRET_HINT, type ResolvedSecret, type Secret } from "./secrets.js";

// Shakedown's own model calls (writing tasks, the judge, the analysis, fixes)
// all go to one model connection, resolved once per command (ADR 0070).

export interface HelperModel {
  model: Model;
  resolved: ResolvedModel;
  /**
   * True when the config chose the model (`helperModel`, or a first agent
   * model that isn't on OpenRouter): every job uses its id. False on the
   * OpenRouter default, where each job keeps its own default id.
   */
  explicit: boolean;
  /** Undefined for a server that needs no key. */
  apiKey: Secret | undefined;
}

/**
 * The helper model and its key, from the resolved secrets.
 *
 * @throws ShakedownError `MISSING_SECRET` when its key isn't among `secrets`
 */
export function resolveHelper(
  config: Pick<ShakedownConfig, "models" | "helperModel">,
  secrets: readonly ResolvedSecret[],
): HelperModel {
  const { model, explicit } = helperModelOf(config);
  const resolved = resolveModel(model);
  let apiKey: Secret | undefined;
  if (resolved.keyEnv !== undefined) {
    apiKey = secrets.find((s) => s.secret.name === resolved.keyEnv)?.secret;
    if (apiKey === undefined) {
      throw new ShakedownError("MISSING_SECRET", `not set: ${resolved.keyEnv}`, {
        hint: MISSING_SECRET_HINT,
      });
    }
  }
  return { model, resolved, explicit, apiKey };
}

/** A gateway for one job, with its own spend limit. */
export function helperGateway(
  helper: HelperModel,
  options: { maxUsd: number; cacheDir?: string; signal?: AbortSignal; maxRetries?: number },
): LlmGateway {
  return new LlmGateway({
    ...options,
    ...(helper.apiKey === undefined ? {} : { apiKey: helper.apiKey }),
    connection: helper.resolved,
  });
}

/** The model id a job uses: a command's choice, else the configured helper's, else the job's default. */
export function helperModelId(
  helper: HelperModel,
  chosen: string | undefined,
  jobDefault: string,
): string {
  return chosen ?? (helper.explicit ? helper.model.id : jobDefault);
}

/** The resolved secrets that belong to the product, not to a model: what tasks may use. `checkKeyRoles` keeps the two apart. */
export function productKeys(
  config: ShakedownConfig,
  secrets: readonly ResolvedSecret[],
): ResolvedSecret[] {
  const models = modelKeys(config);
  return secrets.filter((s) => !models.has(s.secret.name));
}
