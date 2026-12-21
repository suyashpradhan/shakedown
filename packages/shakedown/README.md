# @shakedownhq/shakedown

Shakedown sends real coding agents through your docs and APIs, in sandboxes, before your users' agents do. It finds out why they fail, proposes fixes, and measures each fix by running the agents again.

With Node.js 22.18+, try a recorded docs fix and preview your own check. Both work without Docker or a model key. Stop the demo with Ctrl+C.

```bash
npx @shakedownhq/shakedown demo
npx @shakedownhq/shakedown check https://docs.example.com --dry-run
```

For a paid run, start a Docker-compatible engine and set `OPENROUTER_API_KEY`. Replace the URL with your docs root. Smoke mode tries a single task once and skips judging, analysis, fixes and experiments.

```bash
npx @shakedownhq/shakedown doctor
npx @shakedownhq/shakedown check https://docs.example.com --smoke
npx @shakedownhq/shakedown view
```

Remove `--smoke` for a full check. The default budget is $1 for smoke and $5 for a full check. Use `--budget` to change it. A call already in progress can take spend over the budget.

Or from code:

```ts
import { createShakedown } from "@shakedownhq/shakedown";

const report = await createShakedown().check({ target: { docsUrl: "https://docs.example.com" } });
console.log(report.shakedownScore, report.findings.length);
```

- [What it does, and how to try it](https://github.com/suyashpradhan/shakedown#readme)
- [Getting started](https://github.com/suyashpradhan/shakedown/blob/main/docs/getting-started.md)
- [Every command](https://github.com/suyashpradhan/shakedown/blob/main/docs/cli.md)
- [The API](https://github.com/suyashpradhan/shakedown/blob/main/docs/api.md)

Licensed under Apache 2.0.
