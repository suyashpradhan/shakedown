---
"@shakedownhq/shakedown": minor
"@shakedownhq/core": minor
"@shakedownhq/schemas": minor
"@shakedownhq/cli": minor
---

Tasks whose prompts give away what the docs should teach are now shown:
- `shakedown review` lists the names under the prompt;
- `shakedown check` prints a warning;
- the GitHub Action's comment has a collapsed "may not catch a docs change" section.

Committed tasks, which have no `whyDocsNeeded`, are checked against names their own docs pages define. `check.json` has `promptLeaks` per task.
