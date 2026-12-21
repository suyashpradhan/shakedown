# Changesets

Each Markdown file in this folder describes one user-visible change and the version bump it needs. `pnpm changeset` creates one. On release, `pnpm version-packages` turns them into version bumps and CHANGELOG entries, then deletes them.

The five published packages (`schemas`, `runner`, `core`, `cli`, `shakedown`) are a **fixed group**: they always share one version number. See [ADR 0009](../docs/decisions/0009-versioning-with-changesets.md).
