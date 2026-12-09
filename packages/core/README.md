# @shakedownhq/core

> **Internal part of Shakedown.** Install [`@shakedownhq/shakedown`](https://www.npmjs.com/package/@shakedownhq/shakedown) instead: it has the `shakedown` command and the whole API.

Shakedown from code: `createShakedown().check()` does what `shakedown check <url>` does, with typed events and an `AbortSignal`.

```ts
import { createShakedown } from "@shakedownhq/shakedown";

const report = await createShakedown().check({ target: { docsUrl: "https://docs.example.com" } });
console.log(report.shakedownScore, report.findings.length);
```

You need Node 22.18 or later, Docker running, and an OpenRouter key in `OPENROUTER_API_KEY`.

- [The API: options, events, report, errors](https://github.com/suyashpradhan/shakedown/blob/main/docs/api.md)
- [What Shakedown is](https://github.com/suyashpradhan/shakedown#readme)

Only what docs/api.md documents follows semver; the package's other exports may change in any minor version. Licensed under Apache 2.0.
