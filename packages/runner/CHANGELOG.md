# @shakedownhq/runner

## 0.2.0

### Minor Changes

- eb7a6ba: A container image, `ghcr.io/suyashpradhan/shakedown`, runs Shakedown with only Docker on the host, through the mounted Docker socket. It's released with each version. Inside the image, an unreachable Docker engine now says to mount the socket.
- 0910b95: `doctor` checks that Docker reaches every host a run needs (ADR 0071): agent models, keys' hosts, `allowHosts` and each task's docs and hosts. It runs from a container of the proxy image, so VPN and private DNS problems show up before a run is paid for. Each host that fails is a warning with a hint: the name doesn't resolve (check the spelling or connect the VPN), the port refuses, or nothing answers. Only names are looked up and connections opened: no request is sent and no key is used. The verdict line with warnings is now "Ready, with N warnings above."
- c83f059: Servers on your machine and other ports (ADR 0071). `allowHosts` now takes `host:port`, and `localhost:<port>` reaches that port on your machine from the sandbox, through the proxy, and no other port. A model or docs URL on `localhost`, such as Ollama at `localhost:11434`, is reached on its own port, so agents can now run on a local model. Ports must be 1024 or above; on Linux, the local server must listen on all addresses.
- 6b87661: Models from any provider (ADR 0070). A model's `provider` can now be `openai`, `anthropic`, `ollama` or `custom` (any OpenAI- or Anthropic-format server, with `protocol` and `baseURL`), as well as `openrouter`. Every provider but OpenRouter needs a `price` per million tokens, or `"free"`, so spend limits keep working. A new `helperModel` picks the model for Shakedown's own calls; without it they use the first agent model unless that's on OpenRouter, so a team on one provider needs only that provider's key.
  
  Breaking: `MODEL_PROVIDERS` is replaced by `MODEL_PRESETS` and `resolveModel`; `LlmGateway`'s `apiKey` is optional and it takes a `connection`; `RunCheckSessionOptions.modelKey` is replaced by `helper` (see `resolveHelper`); `judge.model` no longer defaults in the schema. A variable can't be both a model's key and listed in `secrets`. Runs and checks record a model's provider, id and price, never its address or key name.
- c98c6ff: Podman is tested (ADR 0072). `doctor` names the product behind the engine, e.g. "(Podman 6.2.1)" or "(Docker Desktop 4.100.1)". On Podman, images build with Podman's own builder instead of a BuildKit container. If Docker Hub refuses the login the `docker` CLI passes to Podman, the error names the `podman pull` command that gets past it.
- f50a95f: Keys are read-only by default. A secret's hosts now accept only `GET`, `HEAD` and `OPTIONS` unless the config sets `methods` on it; anything else is refused by the proxy with a 403 that says why, and never reaches the API. **Breaking:** if a key needs to write (a sandbox or test-mode key, like the Stripe example), add `methods: "any"`, or list the methods, e.g. `["GET", "POST"]` for a GraphQL API. `doctor` shows each key's access, and the task writer only writes read tasks for read-only keys. See ADR 0069.
- 1c6f5c6: Toolchain profiles: `sandbox: { profile: "python" }` (or `go`, or `custom` with a `dockerfile` built on Shakedown's base) gives agents that language and read-only access to its package registry. A task can choose its own with `toolchain:`. `shakedown generate` writes tasks for the config's profile. Registries never accept writes, so an agent can install a package but not publish one. Node runs can now always read the npm registry.

### Patch Changes

- 1d6bcdc: An API on your machine works with its key (ADR 0071). The proxy swaps a key scoped to `localhost` in over plain `http`, since those requests never leave the machine. Tasks may point at docs served on this machine (`http://localhost:4010/docs`). `doctor` no longer warns about `localhost:443` for a key scoped to `localhost`. New example: `examples/in-house-api`, a team directory API with its own docs and key, checked with writes allowed and read-only.
- Updated dependencies [1d6bcdc]
- Updated dependencies [c83f059]
- Updated dependencies [6b87661]
- Updated dependencies [86bc438]
- Updated dependencies [f526f88]
- Updated dependencies [015514f]
- Updated dependencies [f50a95f]
- Updated dependencies [1c6f5c6]
- Updated dependencies [b450399]
- Updated dependencies [b79362a]
  - @shakedownhq/schemas@0.2.0

## 0.1.1

### Patch Changes

- @shakedownhq/schemas@0.1.1

## 0.1.0

### Patch Changes

- @shakedownhq/schemas@0.1.0
