# @shakedownhq/shakedown

Shakedown sends real coding agents through your docs and APIs, in sandboxes, before your users' agents do. It finds out why they fail, proposes fixes, and measures each fix by running the agents again.

This is the package to install. It has the `shakedown` command and the whole API.

```bash
npx @shakedownhq/shakedown check https://docs.example.com
```

Or from code:

```ts
import { createShakedown } from "@shakedownhq/shakedown";

const report = await createShakedown().check({ target: { docsUrl: "https://docs.example.com" } });
console.log(report.shakedownScore, report.findings.length);
```

You need Node 22.18 or later, a running container engine (Docker, Podman, OrbStack, Colima or Rancher Desktop), and a model key: OpenRouter's in `OPENROUTER_API_KEY` by default. A check spends money on model calls; `--budget` caps it (default $5).

- [What it does, and how to try it](https://github.com/suyashpradhan/shakedown#readme)
- [Getting started](https://github.com/suyashpradhan/shakedown/blob/main/docs/getting-started.md)
- [Every command](https://github.com/suyashpradhan/shakedown/blob/main/docs/cli.md)
- [The API](https://github.com/suyashpradhan/shakedown/blob/main/docs/api.md)

Licensed under Apache 2.0.
