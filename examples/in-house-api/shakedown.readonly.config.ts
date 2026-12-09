import type { ShakedownConfigInput } from "@shakedownhq/shakedown";

// The same API with the key left read-only, the default: what you'd use for
// an API that only exists in production. The proxy refuses any POST, PUT,
// PATCH or DELETE to localhost:4010 with a 403 that says why, and the server
// never receives it.
export default {
  models: [{ provider: "openrouter", id: "anthropic/claude-haiku-5.5" }],
  repeats: 3,
  budget: { maxUsdPerRun: 0.5, maxUsdTotal: 2 },
  allowHosts: ["localhost:4010"],
  secrets: [{ env: "TEAM_API_KEY", hosts: ["localhost"] }],
} satisfies ShakedownConfigInput;
