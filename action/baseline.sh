#!/usr/bin/env bash
# Downloads the base branch's latest result, which a push to it saved as an
# artifact, so the comment can show the change. No result is fine: the comment
# says so.
set -uo pipefail

out="$RUNNER_TEMP/shakedown/baseline"
mkdir -p "$out"
id="$(gh api "repos/$GITHUB_REPOSITORY/actions/artifacts?name=$ARTIFACT&per_page=100" \
  --jq "[.artifacts[] | select(.expired == false and .workflow_run.head_branch == \"$BASE_REF\")][0].id // empty" 2>/dev/null)"
if [ -z "$id" ]; then
  echo "No $ARTIFACT artifact from $BASE_REF yet: the comment will show no change."
  exit 0
fi
if gh api "repos/$GITHUB_REPOSITORY/actions/artifacts/$id/zip" > "$out/result.zip" 2>/dev/null \
  && unzip -o -q "$out/result.zip" -d "$out"; then
  echo "Comparing with $BASE_REF's result (artifact $id)."
else
  echo "::warning title=Shakedown::couldn't download $BASE_REF's result (artifact $id); the token may need actions: read"
fi
exit 0
