# 0011. License: Apache-2.0

- Status: accepted
- Date: 2026-12-03 (chosen by the project owner)

## Context

Shakedown is open source: the CLI, `@shakedown-dev/core` and the runner. Hosted share pages and the public index live in a separate private repo (Phase 5). The license must let individuals and companies use, modify and embed Shakedown (for example in their own CI) without legal review friction, and it must be compatible with our dependencies.

## Options

1. **MIT.** Shortest and most familiar. No explicit patent terms.
2. **Apache-2.0.** Permissive like MIT, plus an explicit patent license from every contributor, and a patent-retaliation clause: anyone who sues over patents in the work loses their license. It requires keeping a NOTICE file if one exists, and marking modified files.
3. **A copyleft or source-available license** (AGPL, BSL, FSL). Protects against a competitor hosting it, but deters adoption by companies, the very users we want running it in CI.

## Decision

Apache-2.0.

- `LICENSE` at the repo root contains the **exact** canonical text. Its SHA-256 is `cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30`, the published hash of apache.org's `LICENSE-2.0.txt`. It was reconstructed from a copy already in `node_modules` and checked against that hash, so nothing was downloaded.
- Every `package.json` (the root and all packages) declares `"license": "Apache-2.0"`.
- No `NOTICE` file for now. It's only required if we choose to have one, or redistribute Apache-licensed code that has one.

## Consequences

- Companies can adopt it without legal hesitation. The patent grant matters to larger organizations' legal teams.
- Contributions are licensed under Apache-2.0 by default (section 5), so no separate contributor agreement is needed. CONTRIBUTING.md (Phase 6) will say so.
- Anyone, including competitors, may host a modified Shakedown. We accept that: the moat is the hosted index and the quality of findings, not exclusivity of the code.
- Unmodified-text detection works: GitHub and npm will label the repo and packages correctly.
