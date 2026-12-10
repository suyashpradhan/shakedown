# 0081. A configured secret's variable is never a prompt leak

- Status: accepted
- Date: 2026-12-11
- Fixes: [ADR 0077](0077-prompts-must-not-name-what-the-docs-teach.md) (prompt leaks), for committed tasks ([ADR 0076](0076-delivery-channels.md))

## Context

In the ACME pilot I wrote four tasks by hand and ran them with `shakedown check http://localhost:3000/docs --tasks-dir`. All four were flagged:

```
4 tasks name what the docs should teach, so a docs change there can't fail them:
all-customers (ACME_API_KEY); order-quantity (ACME_API_KEY); pay-order (ACME_API_KEY); pay-retry-once (ACME_API_KEY).
```

For a committed task, the leak finder treats every code-shaped name on the task's docs pages as something the docs teach. ACME's curl examples send `-H "Authorization: Bearer $ACME_API_KEY"`, so `ACME_API_KEY` counted as taught. Every prompt says "our key is in the ACME_API_KEY environment variable", so every prompt "leaked" it.

That name isn't something the agent should learn from the docs. It comes from the config's `secrets`, where the agent finds the key, and the prompt has to say so. Any team whose docs show their key's variable in an example would see this warning on every task, in the CLI and in the PR comment. A warning that's always on teaches people to ignore it, including when it's right.

## Decision

**The variables of the config's `secrets` are never reported as leaks.** `identifierLeaksFromDocs` takes the names the task's setup provides (`given`), and the committed-task path passes `config.secrets[].env`.

I rejected two other ways:

- **Ignore every `UPPER_SNAKE` name.** That's simpler, but an SDK can read a variable the docs really do teach, such as `ACME_LOG_LEVEL`. A prompt naming that one is a real leak.
- **Ignore `$NAME` in code blocks.** The same name in backticks in prose (`` `ACME_API_KEY` ``) would still be flagged.

The config's `secrets` are exactly the names the task setup provides, so nothing else is silenced.

## Consequences

- The four ACME tasks get no leak warning. A prompt that names a real field the docs teach is still flagged, next to the secret's variable (tested).
- Generated tasks are unchanged. Their leaks come from the writer's `whyDocsNeeded`, which names what the docs teach, not the key's variable. If a writer ever lists the key there, the same `given` list can be passed in.
