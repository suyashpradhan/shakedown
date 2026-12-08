---
"@shakedownhq/schemas": minor
"@shakedownhq/runner": minor
"@shakedownhq/core": minor
"@shakedownhq/cli": minor
---

Servers on your machine and other ports (ADR 0071). `allowHosts` now takes `host:port`, and `localhost:<port>` reaches that port on your machine from the sandbox, through the proxy, and no other port. A model or docs URL on `localhost`, such as Ollama at `localhost:11434`, is reached on its own port, so agents can now run on a local model. Ports must be 1024 or above; on Linux, the local server must listen on all addresses.
