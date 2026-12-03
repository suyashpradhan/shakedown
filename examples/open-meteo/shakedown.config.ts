import type { ShakedownConfigInput } from "@shakedown-dev/core";

// Open-Meteo: a free weather API with no key. Three tasks, from easy to hard.
// `import type` and `satisfies` give editor checking and are stripped when the
// file runs, so this works without installing anything. Once Shakedown is on
// npm, `defineConfig` from @shakedown-dev/core does the same job.
export default {
  models: [{ provider: "openrouter", id: "anthropic/claude-haiku-5.5" }],
  repeats: 3,
  budget: { maxUsdPerRun: 0.5, maxUsdTotal: 3 },
} satisfies ShakedownConfigInput;
