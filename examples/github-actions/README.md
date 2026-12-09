# Shakedown in GitHub Actions

[`shakedown.yml`](shakedown.yml) runs `shakedown check` on your docs every Monday, and whenever you start it from the Actions tab. Copy it to `.github/workflows/shakedown.yml` in your repository.

## Setup

1. In the copied file, set `DOCS_URL` to your docs site.
2. Add a repository secret named `OPENROUTER_API_KEY`: **Settings → Secrets and variables → Actions → New repository secret**. Get a key at [openrouter.ai/keys](https://openrouter.ai/keys).
3. Optional: commit a `shakedown.config.ts` (`npx @shakedownhq/shakedown init`) to choose models and repeats. If your product's API needs a key, list it under `secrets` in the config and add it as a repository secret too, in the step's `env`.

GitHub's Ubuntu runners have Docker, which Shakedown needs. How long a check takes depends on the docs, the budget and the repeats. The job stops after 90 minutes.

## Cost

Each run spends at most its budget: $5 by default, or what you enter when starting it by hand. At $5 every Monday, a month costs at most $25 (a month has at most five Mondays). Lower the default in the file, or remove the `schedule` to run it only by hand.

## Reading the report

The step's log ends with the summary: the Shakedown Score, what failed and why, and the fixes with their measured lift. The full report is kept for 30 days as the `shakedown-report` artifact. To open it in the dashboard:

```bash
gh run download <run-id> -n shakedown-report -D shakedown-report/.shakedown
```

```bash
cd shakedown-report && npx @shakedownhq/shakedown view
```

The artifact holds what `.shakedown/` held, without the folder itself, so it's downloaded into a folder named `.shakedown`. You can also download the zip from the run's page and unzip it into such a folder.

## Before using it in a public repository

Anyone signed in to GitHub can download the artifacts of a public repository. The report never holds your keys: the agents only ever see placeholders, and Shakedown refuses to save a file that contains a key's value. It does hold the requests the agents made and the responses they got (or the start of each, for large ones), including any data your API returned. If that matters, run it in a private repository, or remove the "Keep the report" step.

To share a report on purpose, `shakedown share` makes a redacted copy ([cli.md](../../docs/cli.md#shakedown-share-checkid)).

## Failing the job on a low pass rate

When `check` completes, it exits 0 by default, however many runs failed. It exits 2 or 3 on a usage, config or environment error. To fail the job when too few runs pass, add `--min-pass-rate`, for example `--min-pass-rate 0.8`. To fail on the Shakedown Score instead, see the [library example](../library/), which takes `MIN_SCORE`.
