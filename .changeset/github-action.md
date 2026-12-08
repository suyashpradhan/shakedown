---
"@shakedownhq/shakedown": minor
"@shakedownhq/core": minor
"@shakedownhq/cli": minor
---

`shakedown check <url> --tasks-dir [path]` runs committed tasks against a docs URL, such as a pull request's preview, instead of writing new ones. A GitHub Action, `suyashpradhan/shakedown/action@v0`, does this on docs pull requests and comments with the score, its change from the base branch, why agents failed, and tested fixes.
