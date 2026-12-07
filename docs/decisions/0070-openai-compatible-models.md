# 0070. Models from any OpenAI-compatible endpoint, with prices from the config

- Status: proposed
- Date: 2026-12-07
- Builds on: [ADR 0016](0016-handling-secrets.md) (keys scoped to hosts), [ADR 0021](0021-opencode-adapter.md) (the OpenCode adapter), [ADR 0046](0046-step-and-spend-limits-per-run.md) (spend limits)

## Context

Every model call goes through OpenRouter: the agents in the sandbox, and Shakedown's own calls (writing tasks, the judge, the analysis, fixes). The config accepts only `provider: "openrouter"`. Teams checking in-house APIs often can't use it:

- Company policy allows only an approved gateway (LiteLLM, Azure OpenAI, a self-hosted proxy).
- They already pay for OpenAI or Anthropic directly.
- They want local models (Ollama, vLLM), with no data leaving the machine.

Nearly all of these speak the OpenAI chat-completions API at a base URL.

**Spend limits depend on OpenRouter.** OpenRouter reports the dollar cost of each call. Shakedown's gateway adds those up (ADR 0046), and OpenCode reports a cost per step that the runner adds up. A self-hosted endpoint reports tokens but no cost, so every budget would read $0 and never stop anything.

## Options

1. **One provider per vendor** (OpenAI, Anthropic, Azure, …). Each one is a dependency, its own key handling and its own error mapping. It still doesn't cover a company gateway.
2. **One `openai-compatible` provider with a base URL.** It covers gateways, direct vendors that offer a compatible API, and local servers.
3. **Point OpenRouter's base URL somewhere else.** Undocumented, and it relies on OpenRouter-specific fields (cost reporting) that other servers don't send.

## Decision

Option 2.

```ts
models: [{
  provider: "openai-compatible",
  id: "gpt-4.1-mini",
  baseURL: "https://llm-gateway.internal.example.com/v1",
  keyEnv: "LLM_GATEWAY_KEY",
  price: { inputPerMTok: 0.4, outputPerMTok: 1.6 },
}]
```

- **The key is a secret like any other.** It's scoped to the base URL's host, and the sandbox sees a placeholder. Without `keyEnv`, no key is sent (local servers).
- **`price` is required.** Cost is computed from reported tokens × price, for both the gateway and OpenCode's runs, so budgets keep working. `price: { inputPerMTok: 0, outputPerMTok: 0 }` is allowed for local models; then only the step limit (ADR 0046) bounds a run, and `doctor` warns that no spend limit applies.
- **OpenCode gets a custom provider** in its config, pointing at the same base URL. The exact config shape is checked against OpenCode's docs in the step that builds this, not assumed here.
- **Shakedown's own calls use the same setting.** A config can say which model writes tasks, judges and fixes, so a team can keep everything on its gateway.
- **New dependency:** `@ai-sdk/openai-compatible`, from the same AI SDK family the gateway already uses. It's added only after the user approves it.

## Consequences

- One provider type covers most of the teams who can't use OpenRouter. Anthropic's own API isn't OpenAI-compatible, so direct Anthropic access needs a gateway (or a later provider).
- **Prices are the user's claim.** A wrong price makes a wrong budget. The report shows the price used next to every cost.
- **Local models are weak agents.** A low score may say more about the model than the docs. The report already names the model; the docs will say this plainly.
- A local server on the user's machine has to be reachable from the sandbox's proxy: [ADR 0071](0071-local-and-private-hosts.md).
- Errors from arbitrary servers vary. They're mapped by status code (401, 402, 429, 5xx), not by OpenRouter's messages.
