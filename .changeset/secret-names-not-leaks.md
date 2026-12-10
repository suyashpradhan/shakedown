---
"@shakedownhq/shakedown": patch
"@shakedownhq/core": patch
---

A committed task's prompt is no longer flagged for naming a configured secret's variable, such as `ACME_API_KEY`, when the docs' examples use it too. The prompt has to say where the key is, so the warning was on for every task.
