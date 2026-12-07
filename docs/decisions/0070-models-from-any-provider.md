# 0070. Models from any provider, inside core: two protocols, presets, prices from the config

- Status: accepted
- Date: 2026-12-07 (proposed); accepted 2026-12-08, built in step 7.2
- Revised: 2026-12-07, before acceptance. The first draft added one `openai-compatible` provider. The user asked for one model layer in the existing package that covers OpenAI, Anthropic, Ollama and every other model, with no new Shakedown package.
- Builds on: [ADR 0016](0016-handling-secrets.md) (keys scoped to hosts), [ADR 0021](0021-opencode-adapter.md) (the OpenCode adapter), [ADR 0046](0046-step-and-spend-limits-per-run.md) (spend limits)

## Context

Every model call goes through OpenRouter today: the agents in the sandbox, and Shakedown's own calls (writing tasks, the judge, the analysis, fixes). The config accepts only `provider: "openrouter"`. Teams checking their own docs often can't use it:

- Company policy allows only an approved gateway (LiteLLM, Azure OpenAI, a self-hosted proxy).
- They already pay for OpenAI or Anthropic directly.
- They want local models (Ollama, vLLM), with no data leaving the machine.

**Almost every provider speaks one of two protocols.** OpenAI's chat-completions format is spoken by OpenAI, OpenRouter, Ollama, vLLM, LM Studio, LiteLLM, Groq, Together and most company gateways. Anthropic's Messages format is spoken by Anthropic.

**Spend limits depend on OpenRouter.** OpenRouter reports the dollar cost of each call. Shakedown's gateway adds those up (ADR 0046), and OpenCode reports a cost per step that the runner adds up. Most other endpoints report tokens but no cost, so every budget would read $0 and never stop anything.

## Options

1. **A new package per provider** (`@shakedownhq/openai`, …). The user explicitly doesn't want this: one install should work with any model.
2. **One provider per vendor inside core.** Each vendor is its own key handling and error mapping, and it still doesn't cover a company gateway.
3. **Two protocols inside core, with named presets on top.** One adapter speaks OpenAI's format, one speaks Anthropic's. Presets fill in the base URL and key name for known providers, and `custom` takes any base URL.

## Decision

Option 3, all in `@shakedownhq/core`.

```ts
models: [
  { provider: "anthropic", id: "claude-sonnet-5-5" },                 // ANTHROPIC_API_KEY
  { provider: "openai", id: "gpt-4.1-mini" },                          // OPENAI_API_KEY
  { provider: "ollama", id: "qwen3-coder", price: "free" },           // http://localhost:11434, no key
  { provider: "openrouter", id: "anthropic/claude-haiku-5.5" },        // OPENROUTER_API_KEY, as today
  {
    provider: "custom",
    protocol: "openai",                                                // or "anthropic"
    baseURL: "https://llm-gateway.internal.example.com/v1",
    keyEnv: "LLM_GATEWAY_KEY",
    id: "gpt-4.1-mini",
    price: { inputPerMTok: 0.4, outputPerMTok: 1.6 },
  },
]
```

- **Presets are data, not code:** a table of `{ protocol, baseURL, keyEnv, hosts }`. A new provider that speaks one of the two protocols is one table row.
- **Each key is a secret like any other.** It's scoped to the base URL's host, and the sandbox only sees a placeholder.
- **Prices:**
  - OpenRouter reports cost, as today.
  - For `openai` and `anthropic`, the model's `price` is required. A built-in price table would go stale the day a vendor changes prices.
  - `price: "free"` is for local models. Then only the step limit (ADR 0046) bounds a run, and `doctor` warns that no spend limit applies.
  - Cost is computed from reported tokens × price, for both the gateway and OpenCode's runs.
- **The agent side needs no new code of ours.** OpenCode already supports OpenAI, Anthropic, Ollama and OpenAI-compatible providers. The adapter writes the matching provider entry into OpenCode's config. The exact shape is checked against OpenCode's docs when this is built, not assumed here.
- **Shakedown's own calls use the same setting.** The config can name which model writes tasks, judges and fixes, so a team can keep everything on its gateway.
- **Libraries:** core already uses the AI SDK (`ai`). The two adapters use its official add-ons, `@ai-sdk/openai-compatible` and `@ai-sdk/anthropic`, rather than our own HTTP code: they handle structured output, retries and usage reporting, which we'd otherwise maintain. They are dependencies of core, not new Shakedown packages, so users still install one package ([ADR 0073](0073-one-public-package.md)). Adding them still needs the user's approval when this step is built.

## Consequences

- One install works with any hosted model, gateway or local server, and adding a provider is a table row.
- **Prices are the user's claim.** A wrong price makes a wrong budget. The report shows the price used next to every cost.
- **Local models are weak agents.** A low score may say more about the model than the docs. The report already names the model, and the docs will say this plainly.
- A local server on the user's machine has to be reachable from the sandbox's proxy: [ADR 0071](0071-local-and-private-hosts.md).
- Errors from arbitrary servers vary. They're mapped by status code (401, 402, 429, 5xx), not by OpenRouter's messages.
- `@openrouter/ai-sdk-provider` can later be replaced by the OpenAI-compatible adapter, keeping only OpenRouter's cost field. That's a follow-up, not part of this ADR.

## As built (step 7.2)

- **Config:** `provider` is `openrouter`, `openai`, `anthropic`, `ollama` or `custom`, with optional `protocol` (custom only, required there), `baseURL` (required for custom, overrides a preset's), `keyEnv` and `price` (`{ inputPerMTok, outputPerMTok }` or `"free"`; required everywhere but OpenRouter, refused on OpenRouter). An address may not hold a query, fragment or user name. A new `helperModel` names the model for Shakedown's own calls.
- **Presets** are the table `MODEL_PRESETS` in `core/src/model-providers.ts`; `resolveModel` fills one in. `MODEL_PROVIDERS` is gone.
- **Helper model default:** `helperModel`, else OpenRouter with a default per job when the first agent model is on OpenRouter, else the first agent model. The last rule wasn't in the proposal: without it, an Anthropic-only team would still need an OpenRouter key for task writing. `judge.model` no longer defaults in the schema; it falls back the same way.
- **Gateway:** `LlmGateway` takes a `connection`. OpenRouter keeps its adapter and its reported cost. OpenAI's format uses `@ai-sdk/openai-compatible` (chat completions, structured outputs), Anthropic's `@ai-sdk/anthropic`. Cost is tokens × price. Error hints go by status code and name the key variable. Cache keys add the endpoint for non-OpenRouter connections, so OpenRouter's existing cache still hits.
- **Agents:** checked against OpenCode 1.19.6 rather than assumed. A non-OpenRouter model is passed as `OPENCODE_CONFIG_CONTENT`: OpenAI's format as a provider entry using `@ai-sdk/openai-compatible` (bundled in OpenCode, no npm download), Anthropic's on OpenCode's built-in `anthropic` entry. Each declares the model with `cost: { input, output }` per million tokens, which OpenCode uses for each step's reported cost. A sandbox test shows 1M input and 0.5M output tokens at $0.40 and $1.60 costing exactly $1.20, and the run's spend limit stopping on it. The key is `{env:NAME}`, a placeholder the proxy swaps.
- **Network:** the model's host is allowed as `llm`, and a port other than 80 or 443 is allowed on that host. An agent model on a loopback address is refused before Docker starts ([ADR 0071](0071-local-and-private-hosts.md) will lift this); `doctor` warns, and also warns that a free model has no spend limit.
- **Files that can be shared** (run meta, `check.json`) record a model's provider, id and price only, never its address or key name. `verify` finds the full model in the config again (`configuredModel`).
- **One variable, one role:** a model's key can't also be in `secrets`, since one variable has one set of hosts and methods. Tasks get only product keys (`productKeys`).
- **`--models`** takes ids: a listed id keeps its provider and price; another id is an OpenRouter id only when the config is on OpenRouter.
- **Not yet:** the dashboard doesn't show the price next to costs (it's recorded in the run's meta); replacing `@openrouter/ai-sdk-provider` stays a follow-up.
