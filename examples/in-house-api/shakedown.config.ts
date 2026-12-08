import type { ShakedownConfigInput } from "@shakedownhq/shakedown";

// An in-house API on this machine, with writes allowed, as you would for a
// sandbox or a local copy of your API. Start it first:
//   node --env-file=.env server.mjs
// TEAM_API_KEY is any value you make up, in .env. The sandbox only ever sees
// a placeholder: the proxy swaps the real key in on requests to localhost,
// and the server is reachable on port 4010 only.
export default {
  models: [{ provider: "openrouter", id: "anthropic/claude-haiku-5.5" }],
  repeats: 3,
  budget: { maxUsdPerRun: 0.5, maxUsdTotal: 2 },
  allowHosts: ["localhost:4010"],
  secrets: [{ env: "TEAM_API_KEY", hosts: ["localhost"], methods: "any" }],
} satisfies ShakedownConfigInput;
