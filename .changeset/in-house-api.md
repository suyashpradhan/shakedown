---
"@shakedownhq/schemas": patch
"@shakedownhq/runner": patch
"@shakedownhq/core": patch
---

An API on your machine works with its key (ADR 0071). The proxy swaps a key scoped to `localhost` in over plain `http`, since those requests never leave the machine. Tasks may point at docs served on this machine (`http://localhost:4010/docs`). `doctor` no longer warns about `localhost:443` for a key scoped to `localhost`. New example: `examples/in-house-api`, a team directory API with its own docs and key, checked with writes allowed and read-only.
