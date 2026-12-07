---
"@shakedownhq/schemas": minor
"@shakedownhq/runner": minor
"@shakedownhq/core": minor
"@shakedownhq/cli": minor
---

Models from any provider (ADR 0070). A model's `provider` can now be `openai`, `anthropic`, `ollama` or `custom` (any OpenAI- or Anthropic-format server, with `protocol` and `baseURL`), as well as `openrouter`. Every provider but OpenRouter needs a `price` per million tokens, or `"free"`, so spend limits keep working. A new `helperModel` picks the model for Shakedown's own calls; without it they use the first agent model unless that's on OpenRouter, so a team on one provider needs only that provider's key.

Breaking: `MODEL_PROVIDERS` is replaced by `MODEL_PRESETS` and `resolveModel`; `LlmGateway`'s `apiKey` is optional and it takes a `connection`; `RunCheckSessionOptions.modelKey` is replaced by `helper` (see `resolveHelper`); `judge.model` no longer defaults in the schema. A variable can't be both a model's key and listed in `secrets`. Runs and checks record a model's provider, id and price, never its address or key name.
