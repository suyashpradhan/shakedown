#!/usr/bin/env bash
# Runs `shakedown check --tasks-dir` on the committed tasks against the URL,
# saving its JSON for the comment step. A failed check still gets a comment.
set -uo pipefail

out="$RUNNER_TEMP/shakedown"
mkdir -p "$out"
args=(check "$INPUT_URL" --budget "$INPUT_BUDGET" --json)
if [ -n "${INPUT_TASKS_DIR:-}" ]; then args+=(--tasks-dir "$INPUT_TASKS_DIR"); else args+=(--tasks-dir); fi
[ -n "${INPUT_CONFIG:-}" ] && args+=(--config "$INPUT_CONFIG")
[ -n "${INPUT_REPEATS:-}" ] && args+=(--repeats "$INPUT_REPEATS")
[ -n "${INPUT_MODELS:-}" ] && args+=(--models "$INPUT_MODELS")
[ "${INPUT_FIX:-true}" = "false" ] && args+=(--no-fix)

echo "shakedown ${args[*]}"
# SHAKEDOWN_BIN is one word (shakedown) or two (node <path>): split on purpose.
# shellcheck disable=SC2086
$SHAKEDOWN_BIN "${args[@]}" > "$out/result.json"
code=$?

ok="$(node -e 'try { const r = require(process.argv[1]); process.stdout.write(String(r.ok === true && r.check !== undefined)) } catch { process.stdout.write("false") }' "$out/result.json")"
echo "ok=$ok" >> "$GITHUB_OUTPUT"
if [ "$ok" = "true" ]; then
  report="$(node -p 'require("path").dirname(require(process.argv[1]).path)' "$out/result.json")"
  echo "report=$report" >> "$GITHUB_OUTPUT"
else
  node -e 'try { const r = require(process.argv[1]); console.log(`::error title=Shakedown::${r.error?.message ?? "the check failed"}`) } catch { console.log("::error title=Shakedown::the check printed no result: see the log above") }' "$out/result.json"
  [ "$code" -eq 0 ] && code=1
  exit "$code"
fi
exit 0
