# 0028. One gateway for Shakedown's own model calls

- Status: accepted
- Date: 2026-12-04

## Context

Phase 2 is the first time Shakedown calls a model itself. The task generator turns docs into tasks, and the judge grades runs. (The agents under test also call models, but from inside the sandbox, through the proxy. This ADR isn't about them.)

Each of these calls needs the same things:

- **A typed answer.** The generator returns tasks and the judge returns scores. Free text that we parse by hand breaks in many small ways.
- **Its cost.** The spec makes budgets an engineering rule, and `check <url>` is meant for people trying the tool with their own money.
- **A cache.** Running `generate` twice on the same docs, or re-judging the same run, shouldn't cost twice, and the same input should give the same answer.
- **Safe errors.** A failed call must say what went wrong without ever printing the key.

The spec names the Vercel AI SDK with OpenRouter first and Vertex later.

## Decision

All of Shakedown's own model calls go through `LlmGateway` in `core/src/llm-gateway.ts`. It has one method, `generateObject(request)`, which returns `{ object, usage, cached }`.

**Library.** We use the AI SDK (`ai` 7.0.184) with `@openrouter/ai-sdk-provider` 3.1.0, both pinned exactly. In v7, `generateObject` is deprecated. The supported form is `generateText` with `output: Output.object({ schema })`, so we use that. The AI SDK sends the zod schema as the request's `response_format` JSON schema and validates the answer against it. Providers apply that schema in strict mode, which wants every property required. So answer schemas use `.nullable()`, not `.optional()`.

We pinned 7.0.184 rather than 7.1.0 because 7.1.0 and two of its dependencies were too new for the workspace's `minimumReleaseAge` policy. We didn't add exclusions to get around it.

**Cost.** Each call turns on OpenRouter's usage accounting (`usage: { include: true }`). The provider puts the dollar cost in `providerMetadata.openrouter.usage.cost`. If the cost is missing, the call fails with `LLM_FAILED`: without it, the spend limit can't be enforced. The answer isn't cached in that case.

**Spend limit.** The gateway is created with `maxUsd`. Before each call, it refuses with `BUDGET_EXCEEDED` if earlier calls have already cost that much. Calls in flight at the same time can each add their own cost after the check, so the total can pass the limit by at most one call per concurrent caller. `maxOutputTokens` is required on every request, which caps how big that one call can be. Cached answers cost nothing and are still served after the limit is reached.

**Cache.** Answers are saved as one JSON file per request, at `<cacheDir>/<sha256>.json`. The hash covers:

- a cache version;
- the model, system prompt and prompt;
- the schema name, and the JSON schema actually sent;
- `maxOutputTokens` and temperature.

Changing a field, or even a description in the zod schema, therefore makes a new request.

- Writes are atomic: temp file, fsync, rename. This is the same helper the run store uses, now in `atomic-write.ts`.
- A file that can't be parsed, or no longer fits the schema, counts as a miss and is overwritten.
- Like the run store, the gateway won't write a file that contains the key's value.
- Temperature defaults to 0. A caller that wants a different answer to the same question has to change the question. That's intended: the generator and the judge should be repeatable.
- There is no expiry. Deleting the folder clears the cache.

**Errors.** Two new codes:

- `LLM_FAILED` (environment): HTTP errors, an unreachable server, an answer that doesn't fit the schema, or a missing cost. Each comes with a hint for 401, 402, 404 and anything else.
- `BUDGET_EXCEEDED` (config).

The message passes through a redactor that replaces the key with `[secret OPENROUTER_API_KEY]`. The raw AI SDK error isn't attached as `cause`, since we don't control what it holds. Rate limits and 5xx get the AI SDK's own retry with backoff (2 retries by default). The error then says how many tries it made.

**Telemetry.** Every call passes `telemetry: { isEnabled: false }`. Prompts contain the product's docs and the agents' transcripts. They shouldn't reach a telemetry integration just because one happens to be loaded in the process.

**Vertex is deferred.** The gateway's interface names no provider, so a second one is a constructor option, not a new API.

## Alternatives considered

- **Call OpenRouter with `fetch` directly.** It would add no dependencies, and the endpoint is simple. But we'd write our own structured output, schema conversion, validation and retries, and redo it all for Vertex. The spec names the AI SDK, and the AI SDK is the boring choice here.
- **`generateObject`.** Deprecated in the installed version. New code shouldn't start on it.
- **Estimate cost from a price table and token counts.** The table would go out of date, and it would be wrong for routed or cached requests. The provider's reported number is the one that's billed.
- **Treat a missing cost as $0.** That fails open: the limit would silently stop working. We fail closed, as the proxy does without a config.
- **Cache in SQLite.** Same reasoning as ADR 0023. Files are enough at this scale and need no native dependency.
- **Mock models from `ai/test` for tests.** The installed version doesn't export a language-model mock. Instead, the tests run a local HTTP server that answers like OpenRouter. That exercises the real provider and the real wire format, which a mock wouldn't.

## Consequences

- The generator (2.3) and the judge (2.5) get typed answers, costs, caching and safe errors without handling any of it themselves.
- The commands decide the limit and the cache folder. `check <url>` has to work without a config file, so the limit will come from a flag with a default (2.7).
- The cache makes reruns free. It also means a bad answer stays until its inputs change or the folder is deleted. `--no-cache` can come with the commands if that turns out to matter.
- A provider that doesn't report cost can't be used until we decide how to bound its spend another way.
