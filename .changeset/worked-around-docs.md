---
"@shakedownhq/shakedown": minor
"@shakedownhq/core": minor
"@shakedownhq/schemas": minor
---

Passes that worked around wrong docs now count half in the Shakedown Score, and become a `docs_contradict_code` finding on the page (ADR 0078). A run is flagged when its agent read a docs page, then the installed package's source, then said the docs and the code differ. **Scores can drop with no docs change** for checks with such runs: before, they counted as full passes. The PR comment lists them under "Docs that contradict the code", and the Action's report artifact now holds every run, redacted like a share.
