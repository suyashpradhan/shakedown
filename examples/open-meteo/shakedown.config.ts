import type { ShakedownConfigInput } from "@shakedownhq/shakedown";

// Open-Meteo: a free weather API with no key. Three tasks, from easy to hard.
// `import type` and `satisfies` give editor checking and are stripped when the
// file runs, so this works with `npx` and nothing installed. With
// @shakedownhq/shakedown installed, `defineConfig` from it does the same job.
export default {
  models: [{ provider: "openrouter", id: "anthropic/claude-haiku-5.5" }],
  repeats: 3,
  budget: { maxUsdPerRun: 0.5, maxUsdTotal: 3 },
} satisfies ShakedownConfigInput;
