---
"@shakedownhq/shakedown": minor
"@shakedownhq/core": minor
"@shakedownhq/schemas": minor
---

Generated task prompts no longer name what the docs should teach. The task writer is told not to name anything it lists in `whyDocsNeeded`. A prompt that still names a code-shaped one (such as `showZero`) goes back to the model once, and what remains is recorded as `promptLeaks` in `generation.json`. A leaky task that already passed validation is never dropped for this.
