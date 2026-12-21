# The GitHub Action

Shakedown's GitHub Action runs your committed tasks against a pull request's docs and comments with what it found ([ADR 0076](decisions/0076-delivery-channels.md)):

- **the Shakedown Score**, and its change from the base branch;
- **why agents failed**, grouped into findings with the page to fix;
- **passes where the agent worked around wrong docs** by following the package source ([ADR 0078](decisions/0078-passes-that-worked-around-the-docs.md))
- **errors agents had to recover from**: passes where the API refused a request first (a missing header, an amount in the wrong unit) and the agent learned from the error what the page should have said ([ADR 0079](decisions/0079-pilot-findings.md));
- **fixes it wrote and tested**: each with its diff and how much it raised the pass rate;
- **tasks that may not catch a docs change**, collapsed: committed tasks whose prompts name what their docs pages teach ([ADR 0077](decisions/0077-prompts-must-not-name-what-the-docs-teach.md)).

The comment updates in place on every new commit, and shows the previous commit's score next to the new one. The job only fails if you ask it to.

A live example: [suyashpradhan/shakedown-demo-docs](https://github.com/suyashpradhan/shakedown-demo-docs), the docs of a small React component library.

## Versions

The example pins the Action code to a commit and its CLI to the same published release candidate as the [npm quick start](../README.md#run-a-published-version-with-npm). The `version` input selects the CLI. The `uses` reference selects the Action's comment renderer. A newer CLI alone cannot update that renderer. The initial `v0` tag predates workaround reporting.

For a stable release, use `suyashpradhan/shakedown/action@v0` once the [release workflow](releasing.md) has moved it to that release, and omit `version` to follow the bundled manifest.

## Set it up

1. **Commit tasks.** Write them from your docs once, read them, and commit the folder:

   ```bash
   npx @shakedownhq/shakedown@0.2.0-rc.2 init
   npx @shakedownhq/shakedown@0.2.0-rc.2 generate https://docs.example.com/
   npx @shakedownhq/shakedown@0.2.0-rc.2 review
   ```

   They go to the config's `tasksDir` (`tasks/` by default). Committed tasks are the point: every pull request runs the same tasks, so a change in score means a change in the docs, not in the tasks.

2. **Add your model key** as a repository secret: Settings → Secrets and variables → Actions → `OPENROUTER_API_KEY` (or your provider's key, see [models](configuration.md#models)). Add any keys your tasks use too ([keys](configuration.md#keys-and-secrets)).

3. **Add the workflow**, `.github/workflows/docs-check.yml`:

   ```yaml
   name: Docs check
   on:
     pull_request:
     push:
       branches: [main]          # saves the result pull requests compare against
   permissions:
     contents: read
     pull-requests: write        # the comment
     actions: read               # the base branch's result
   jobs:
     shakedown:
       runs-on: ubuntu-latest
       steps:
         - uses: actions/checkout@v4
         # …get your preview's URL, e.g. from your docs host's deploy step
         - uses: suyashpradhan/shakedown/action@6d211c4af9d7bbd93c110adeb9e8945686248cc4
           with:
             version: "0.2.0-rc.2"
             url: ${{ steps.preview.outputs.url }}
             budget: "2"
           env:
             OPENROUTER_API_KEY: ${{ secrets.OPENROUTER_API_KEY }}
   ```

The runner needs Docker, which GitHub's Ubuntu runners have.

## The preview URL

`url` is where this pull request's docs are served. The tasks were written for your live site; the Action points them at `url` instead, keeping each page's path. So a preview must serve the same paths: `https://docs.example.com/guides/auth` becomes `<url origin>/guides/auth`.

- **A preview deploy** (Vercel, Netlify, Mintlify, ReadMe): pass the URL your host's step outputs. It must be reachable without signing in.
- **Docs you can build in the job:** build them, serve them on the runner, and pass `http://localhost:<port>/`, as the demo does. On Linux the server must listen on all addresses (`0.0.0.0`), so the sandbox can reach it ([hosts](configuration.md#hosts)).

## Inputs

| Input | Default | Meaning |
|---|---|---|
| `url` | required | The docs to check |
| `tasks-dir` | the config's `tasksDir` | The folder of committed tasks |
| `config` | the `shakedown.config` file in `working-directory` | The config file |
| `working-directory` | `.` | Where to run |
| `budget` | `5` | Spend limit for the whole check, in US dollars: agents, analysis, fixes and their tests |
| `repeats` | the config's | Runs per task and model |
| `models` | the config's | The agents' model ids, comma-separated |
| `fix` | `true` | Write and test fixes for the top findings. `false` only reports |
| `fail-below` | never | Fail the job when the score is below this, 0 to 100 |
| `fail-on-drop` | never | Fail the job when the score drops this many points from the base branch's |
| `comment` | `true` | `false` writes only the job summary |
| `baseline-artifact` | `shakedown-baseline` | The artifact a push to the base branch saves its result in |
| `version` | the Action's own | The `@shakedownhq/shakedown` version to run. Use an exact version for reproducible checks |
| `github-token` | `github.token` | Needs `pull-requests: write` and `actions: read` |

Outputs: `score`, `score-change`, `pass-rate` and `comment-url`.

## How it compares

A push to the base branch runs the same check and saves its result as the `shakedown-baseline` artifact (kept 90 days). A pull request downloads the newest one from its base branch, and the comment shows the change. Until a push has run, the comment says there's nothing to compare with yet.

**Agents vary from run to run.** A few points of change can be noise. For a steadier number, raise `repeats`; to gate merges, prefer `fail-below` with some margin over `fail-on-drop` with a small number.

## Cost and keys

- **The budget caps the whole check.** With no failures there's nothing to analyse or fix, so a clean run costs only the agents. Failures add the analysis, the fixes, and the runs that test them.
- **Keys stay as safe as with the CLI.** The proxy holds the real values; the sandbox and the report only see placeholders ([ADR 0016](decisions/0016-handling-secrets.md)).
- **Forks don't get secrets** on `pull_request`, so the check can't run for a fork's pull request. Don't switch to `pull_request_target` to get around this: it would run the fork's tasks with your keys.

## The report

Each run uploads the check's folder as the `shakedown-report-<attempt>` artifact (kept 14 days): `check.json`, the analysis, the fixes and the experiments ([formats](report-format.md)). It also holds every run, as the share bundle `shakedown share --dry-run` writes: each agent's steps, its requests to the product and its code changes. Keys, emails and home paths are redacted, and model traffic and package registries' answers are left out ([ADR 0078](decisions/0078-passes-that-worked-around-the-docs.md)). Open it with `shakedown view --share <file>`. If redaction fails, the Action warns and uploads the report without runs. The comment links to the workflow run.
