# 0052. The Run detail page

- Status: accepted
- Date: 2026-12-06
- Builds on: [ADR 0050](0050-report-bundle-and-view-server.md) (`/api/runs/<runId>`), [ADR 0051](0051-dashboard-shell.md) (the dashboard)

## Context

The spec's Run detail page shows one run: "trajectory timeline, HTTP log, diff, check results with evidence, judge rationale". It's where a reader checks a claim: a finding says the agent guessed the wrong host, and the run shows the request.

The data is already served. `/api/runs/<runId>` returns a `RunDetail`: the run's meta, verdict, trajectory, HTTP log and diff. The check's analysis, in the report bundle, says why each failed run failed and at which step.

## Decision

### Where it lives, and how you get there

The page is at `/checks/<checkId>/runs/<runId>`, inside its check, so the check's heading and tabs stay and the page can use the check's tasks and analysis. Each task card on the Tasks page lists its runs (status, model, docs pages read), linking to each.

A run that isn't one of the check's runs and isn't an experiment's still shows, with a note saying so.

`RunPage` takes the bundle and the `RunDetail` as props, like every page.

### What it shows, top to bottom

1. **Header:** task, verdict, model, agent, repeat, start, duration, why it stopped, tokens and cost (summed from the `usage` steps), docs pages read, run id. A link back to the task's card.
2. **Why it failed**, for failed and incomplete runs: the analysis's category, confidence, whether a rule or the classifier decided, the root cause, the explanation, the failure step and the docs page. If the check isn't analysed, the page gives the `shakedown analyze` command. If the classifier skipped the run, it says why.
3. **Checks:** each result with the check's description and its evidence. When there are no check results (an error run), the verdict's reasons.
4. **Judge**, when it ran: each criterion's answer, rationale and evidence, and any citations that don't exist in the run.
5. **Steps:** every step but `usage`, in index order, labelled `S<index>`. Timestamps from agents aren't monotonic, so the order is the index, and the time shown is the offset from the run's start. The failure step has a red edge.
6. **Requests:** see below.
7. **What the agent changed:** the diff, with files and line counts.

### Requests: numbered as the judge numbers them

The judge's evidence numbers the run's requests `H1`, `H2`… over the requests that weren't to the agent's model provider (`judge/evidence.ts`). The page numbers them the same way, so `H3` in a rationale is `H3` on the page. Each opens to its headers and bodies, whether it was blocked, served by the proxy, or had a key swapped in or withheld.

Model calls are folded into one closed line ("14 requests to the model provider (openrouter.ai), 35s in all"), one row each when opened, with no headers or bodies. They outnumber the product's requests, and their bodies are the agent's whole conversation, 50 to 110 KB each.

Headers are shown as recorded. The proxy records requests before swapping keys in, so they only ever hold placeholders (`sk-or-shakedownPlaceholder…`), and the run store refuses to write a file containing a real secret.

### Citations become links

In the explanation and the judge's rationale and evidence, `S<n>` and `H<n>` become links to that step or request, but only when the run has it. The judge and classifier can cite labels that don't exist, and a dead link would look like evidence. `P<n>` (a docs page the classifier was shown) stays text.

### Untrusted text

Everything on this page was written by an agent, a product's API or a model. React prints it as text; a test renders `<img onerror=…>` from a step and checks it comes out escaped. One field needed more: the classifier's `docsPage` is any string in the schema, so a model could answer `javascript:…`. It's a link only when it starts with `http://` or `https://` (`webHref`); otherwise it's text. The CSP (ADR 0051) would block such a URL anyway; this doesn't rely on it.

## Alternatives considered

- **`/runs/<runId>` on its own.** A simpler address, but the page would lose the check's tasks and analysis, and the reader would have no way back.
- **A Runs tab listing every run of the check.** More to build now; the task cards already list each task's runs. Compare (4.7) may want it.
- **Model calls hidden entirely,** or listed among the product's requests. Hidden loses timing and cost evidence; mixed in, they bury the product's requests.
- **Pairing each tool call with its result in one row.** Neater, but a result can arrive steps later or not at all; one row per step is what the agent did.
- **A syntax-highlighting or diff library.** Coloring lines by their first character is enough to read a diff.

## Consequences

- The largest real run's API answer is 1.4 MB, served in about 20 ms locally. Almost all of it is model-call bodies the page doesn't show. Fine for `shakedown view`; Phase 5's uploads should leave those bodies out.
- Findings (4.6) can link each failed run straight to `/checks/<id>/runs/<runId>#S<failureStep>`.
- Experiment runs show here already; 4.6 adds the links to them.
