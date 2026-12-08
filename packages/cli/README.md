# @shakedownhq/cli

> **Internal part of Shakedown.** Install [`@shakedownhq/shakedown`](https://www.npmjs.com/package/@shakedownhq/shakedown) instead: it has the `shakedown` command and the whole API.

The `shakedown` command. Shakedown sends real coding agents through your docs and APIs, in Docker sandboxes, before your users' agents do. It finds out why they fail, proposes fixes, and measures each fix by running the agents again.

```bash
npx @shakedownhq/shakedown check https://docs.example.com
```

You need Node 22.18 or later, Docker running, and an OpenRouter key in `OPENROUTER_API_KEY`. A check spends money on model calls; `--budget` caps it (default $5).

- [What it does, and how to try it](https://github.com/suyashpradhan/shakedown#readme)
- [Every command](https://github.com/suyashpradhan/shakedown/blob/main/docs/cli.md)

Licensed under Apache 2.0.
