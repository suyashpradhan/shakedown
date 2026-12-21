import {
  CHECK_FIX_LIMIT,
  DEFAULT_CLASSIFIER_MODEL,
  DEFAULT_FIXER_MODEL,
  DEFAULT_GENERATOR_MODEL,
  DEFAULT_JUDGE_MODEL,
  describePrice,
  helperModelOf,
  inspectSecrets,
  type Model,
  type RunCheckSessionOptions,
  resolveModel,
  VERIFY_REPEATS,
} from "@shakedownhq/core";
import type { CliContext } from "../context.js";
import { plural } from "../format.js";
import { printJson } from "../json.js";

// Use only public fields. The loaded project includes private provider URLs,
// and inspectSecrets holds the actual key in addition to its status.
function previewModel(model: Model) {
  const resolved = resolveModel(model);
  return {
    id: model.id,
    provider: model.provider,
    host: new URL(resolved.baseURL).host,
    pricing: describePrice(resolved.price),
  };
}

type Plan = Omit<RunCheckSessionOptions, "secrets" | "helper"> & {
  count: number;
  maxPages: number;
};

export function printCheckPlan(
  ctx: CliContext,
  plan: Plan,
  smoke: boolean,
  envFile: Record<string, string | undefined>,
): void {
  const { config } = plan.loaded;
  const target = new URL(plan.startUrl);
  const models = plan.models.map(previewModel);
  const maxPages = plan.maxPages;
  const tasks = plan.tasks?.length ?? plan.count;
  const runs = tasks * config.agents.length * models.length * plan.repeats;
  const helper = helperModelOf(config);
  const job = (id: string | undefined, fallback: string) =>
    previewModel({ ...helper.model, id: id ?? (helper.explicit ? helper.model.id : fallback) });
  const helpers = {
    ...(!plan.tasks && { generator: job(plan.generatorModel, DEFAULT_GENERATOR_MODEL) }),
    ...(plan.judge && { judge: job(config.judge?.model, DEFAULT_JUDGE_MODEL) }),
    ...(plan.analyze && { classifier: job(plan.classifierModel, DEFAULT_CLASSIFIER_MODEL) }),
    ...(plan.fix && { fixer: job(plan.fixerModel, DEFAULT_FIXER_MODEL) }),
  };
  const keys = inspectSecrets(config, process.env, envFile).map(({ name, state }) => ({
    name,
    state,
  }));
  // These are the destinations known up front. Generated tasks and redirects
  // can add more. Never print the full endpoint or a key's value.
  const destinations = [
    ...new Set([
      target.host,
      ...models.map((m) => m.host),
      ...Object.values(helpers).map((m) => m.host),
      ...config.allowHosts,
      ...config.secrets.flatMap((s) => s.hosts),
      ...(plan.tasks ?? []).flatMap((t) => t.manifest.hosts),
    ]),
  ];
  // Each proposed fix can affect every task, with a fresh baseline and fix arm.
  const maxVerificationRuns = plan.verify
    ? CHECK_FIX_LIMIT * tasks * config.agents.length * models.length * VERIFY_REPEATS * 2
    : 0;
  const description = plan.tasks ? "committed" : "generated";
  const cost = [...models, ...Object.values(helpers)].every((m) => m.pricing === "free") ? 0 : null;
  const lines = [
    `Dry run · ${smoke ? "smoke" : "full"} check of ${target.origin}${target.pathname}`,
    `${tasks} ${description} ${tasks === 1 ? "task" : "tasks"} × ${plural(config.agents.length, "agent")} × ${plural(models.length, "model")} × ${plural(plan.repeats, "repeat")} = up to ${plural(runs, "agent run")}`,
    `Read up to ${maxPages} pages. ${
      plan.tasks
        ? `Tasks: ${plan.tasks.map((t) => t.manifest.id).join(", ")}`
        : "Only generated tasks whose reference solutions pass will run."
    }`,
    `Known docs, model and configured hosts: ${destinations.join(", ")}. Redirects, generated tasks and package registries can add others.`,
    ...models.map((m) => `Agent model: ${m.id} (${m.host}, ${m.pricing})`),
    ...Object.entries(helpers).map(([name, m]) => `${name}: ${m.id} (${m.host}, ${m.pricing})`),
    maxVerificationRuns
      ? `Verification: up to ${maxVerificationRuns} extra runs if fixes are proposed (both versions, ${VERIFY_REPEATS} repeats each).`
      : "Verification: off",
    `Estimated model spend: ${cost === 0 ? "$0" : "unknown until usage is reported"} · budget $${plan.budgetUsd} (the last call can exceed it).`,
    `Required keys: ${keys.map((k) => `${k.name} (${k.state})`).join(", ") || "none"}`,
    "A real check needs a running Docker-compatible engine. Use shakedown doctor to check your setup.",
    "No docs fetched, containers started, models called or check files written.",
    smoke
      ? "Remove --dry-run for one real attempt."
      : "For one real attempt, run shakedown check <url> --smoke.",
  ];
  ctx.io.stdout(`${lines.join("\n")}\n`);
  printJson(ctx, "check", {
    dryRun: true,
    plan: {
      smoke,
      target: target.origin + target.pathname,
      taskSource: description,
      maxPages,
      destinations,
      taskIds: plan.tasks?.map((t) => t.manifest.id),
      tasks,
      agents: config.agents,
      models,
      repeats: plan.repeats,
      runs,
      helpers,
      maxVerificationRuns,
      budgetUsd: plan.budgetUsd,
      estimatedCostUsd: cost,
      requiresDocker: true,
      keys,
    },
  });
}
