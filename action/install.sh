#!/usr/bin/env bash
# Installs the Shakedown this Action runs: the published package at the
# Action's version, or, for a version not on npm yet (a branch or an
# unreleased commit), the CLI built from the Action's own checkout.
set -euo pipefail

root="$(cd "$GITHUB_ACTION_PATH/.." && pwd)"
version="${INPUT_VERSION:-}"
if [ -z "$version" ]; then
  version="$(node -p "require('$root/packages/shakedown/package.json').version")"
fi
if npm view "@shakedownhq/shakedown@$version" version >/dev/null 2>&1; then
  echo "Installing @shakedownhq/shakedown@$version from npm"
  npm install --global --no-fund --no-audit "@shakedownhq/shakedown@$version"
  # A different shakedown earlier on PATH would silently run the wrong CLI.
  installed="$(shakedown --version)"
  if [[ "$version" =~ ^[0-9]+[.][0-9]+[.][0-9]+(-[0-9A-Za-z.-]+)?$ && "$installed" != "$version" ]]; then
    echo "::error title=Shakedown::Expected CLI $version but found $installed on PATH"
    exit 1
  fi
  echo "Running Shakedown $installed"
  echo "SHAKEDOWN_BIN=shakedown" >> "$GITHUB_ENV"
elif [ -n "${INPUT_VERSION:-}" ]; then
  echo "::error title=Shakedown::@shakedownhq/shakedown@$version isn't on npm"
  exit 1
else
  echo "@shakedownhq/shakedown@$version isn't on npm yet: building it from the Action's checkout"
  cd "$root"
  corepack enable
  pnpm install --frozen-lockfile
  pnpm -s build
  echo "SHAKEDOWN_BIN=node $root/packages/shakedown/dist/bin.js" >> "$GITHUB_ENV"
fi
