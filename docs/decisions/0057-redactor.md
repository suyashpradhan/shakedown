# 0057. The redactor: what may leave this machine

- Status: accepted
- Date: 2026-12-06
- Builds on: [ADR 0016](0016-handling-secrets.md) (keys as `Secret`), [ADR 0018](0018-recording-proxy.md) (placeholders in the sandbox, recorded before the swap), [ADR 0050](0050-report-bundle-and-view-server.md) (the report bundle)

## Context

Phase 5 adds `shakedown share`, which uploads a check's report and every run's record. The spec's first rule: "Never put real secrets in the sandbox, logs, artifacts, or uploads." Its engineering rules add: "Redact secrets everywhere; redaction has unit tests."

What a run's files hold today, from the 119 saved runs on this machine (783 files, 2,248 HTTP exchanges):

- **Model key:** 1,466 `Authorization` headers, all carrying the sandbox's placeholder (`sk-or-v1-shakedownPlaceholder<hex>`). The proxy records before it swaps in the real key (ADR 0018), so no real key was found. That holds for the proxy's log, not for everything an agent can print.
- **Cookies:** 1,464 `set-cookie` response headers, from the model provider.
- **Emails:** 417 addresses, mostly contact addresses quoted from the docs.
- **Local paths:** none of the home folder. Paths would appear if an agent, a tool or an error printed one.

So the logs are clean of the known key by design. The redactor exists for what design doesn't cover:
- an agent printing a key it found;
- a key from another tool in an error message;
- an old key in an old run;
- a cookie;
- the user's name in a path.

## Decision

`createRedactor({ secrets, homeDir, projectDir })` in core (`report/redact.ts`) returns:
- `text(s)`: redacts one string;
- `value(v)`: redacts a copy of any JSON value, keys included;
- `counts()`: how many of each kind were replaced, for the preview in 5.2;
- `leaks(v)`: the names of known secrets still present, as a last check before upload.

It changes strings only, never structure, so a redacted bundle parses with the same schemas and renders in the same dashboard.

Each string goes through these steps, in this order:

1. **Known values.** Each key Shakedown holds (the model key, every `secrets` entry in the config) becomes `[secret NAME]`, wherever it appears. It's also caught URL-encoded and base64-encoded, as a query string or a Basic header carries it. The longest value goes first, so a key that contains another key is replaced whole.
2. **Token shapes.** Well-known formats become `[redacted token]` even when the value is unknown:
   - private key blocks;
   - Stripe keys and webhook secrets;
   - OpenRouter, Anthropic and OpenAI keys;
   - GitHub tokens;
   - AWS access key ids;
   - Google API keys;
   - Slack tokens;
   - JWTs.

   `Bearer <x>` and `Basic <x>` keep the scheme and lose the credential.
3. **Emails** become `[email]`, all of them, including public docs contacts. A finding rarely depends on one, and the rule needs no exceptions.
4. **Paths.** The project folder becomes `.` and the rest of the home folder `~`. Only whole folder names count: `/Users/sam` does not rewrite `/Users/samuel`. Windows folders and trailing slashes are handled.

Separately, the value of a **sensitive header** (`authorization`, `proxy-authorization`, `cookie`, `set-cookie`, `x-api-key`, `api-key`, `x-auth-token`, matched without case) becomes `[redacted]`.

**What stays:**
- **The sandbox's placeholders,** alone or behind a scheme. They are random, reveal nothing, and show that a key was used, which the Run detail page relies on.
- **Docs stand-ins** like `Bearer YOUR_API_KEY` or `<ACCESS_TOKEN>`.

## Alternatives considered

- **Known values only.** Fewer false hits, but a token the agent printed, or an old key, would be uploaded. The token shapes are narrow enough to leave ordinary text alone; a test checks that.
- **Keep the tested site's emails.** More faithful to the docs, but it trusts that the site's domain only ever appears in public text. A sign-up confirmation the agent fetched would also be on that domain.
- **Replace any path with `[path]`.** It leaks less layout, but steps that mention files stop making sense. `.` and `~` remove the user's name and folder names, and keep the rest readable.
- **Redact at record time, in the proxy and the run store.** That would protect the local files too, but the local dashboard is for the user, who may need the real values to debug. Redacting at the boundary, before anything leaves, is where the rule is about.

## Consequences

- A share bundle can only be as clean as these rules. `leaks()` makes the known keys a hard check. A secret Shakedown doesn't know, in a shape it doesn't recognise, would still go out. 5.2's preview shows the user what is about to leave, with the counts, before anything is uploaded.
- A redacted preview's `totalBytes` describes the original text, not the redacted one.
- An agent that sends a docs stand-in in lower case (`Bearer <your_api_key>`, one case in the real runs) has it redacted. That's harmless.
- Run on the real runs: 417 emails and 1,465 header values replaced, and no token shape matched ordinary text.
