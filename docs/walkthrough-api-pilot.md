# Walkthrough: a company's in-house API (the ACME pilot)

What Shakedown looks like to a company that installs it on its own product: a Next.js app with a JSON API behind a key, and docs for that API. "ACME" is a test project built for this, run on a laptop in December 2026, before 0.2.0. Every number here is from a real run: agents on `anthropic/claude-haiku-5.5` through OpenRouter, 2 runs per task.

The pilot found 10 bugs in Shakedown, and they were fixed before the release. They're listed at the end, with what's still open.

## The product

ACME is a Next.js 16 app. Its API is at `/api/v1` and needs `Authorization: Bearer <key>`. Its docs are pages at `/docs`. Every resource takes `GET`, `POST`, `PUT` and `DELETE`, and all of them answer in JSON:

| Area | Things an agent has to get right |
|---|---|
| Customers | Cursor pagination (`next_cursor`), `limit` from 1 to 50 |
| Orders | Totals in integer cents with 8% tax; `PUT` needs `If-Match` with the order's ETag |
| Payments and refunds | An `Idempotency-Key` header; amounts in cents; partial refunds |
| Community posts, comments and likes | Rate limiting (`429` with `Retry-After`) |

We planted four mistakes in the docs, the kind that slip in when docs and code drift apart:

1. **Payments say amounts are in dollars** (`96.11`). The API takes integer cents.
2. **Payments name the header `X-Idempotency-Key`.** The API reads `Idempotency-Key`.
3. **The orders page never says that `PUT` needs `If-Match`.**
4. **The customers page shows `?page=2`.** The API pages by `cursor`.

## Setting it up

The way a developer at ACME would:

```bash
npm install -D @shakedownhq/shakedown@next
npx shakedown init
```

`init` wrote `shakedown.config.ts` and `.env.example`, and added `.env` to `.gitignore`. Four settings mattered:
- **`allowHosts: ["localhost:3000"]`:** the agents' sandbox may reach the dev server, and nothing else except the model provider.
- **`secrets: [{ env: "ACME_API_KEY", hosts: ["localhost"], methods: "any" }]`:** the key goes on requests to the API. `methods: "any"` allows writes, because this is a test key for a local server.
- **`repeats: 2`:** each task runs twice, to see whether a result repeats.
- **The keys in `.env`:** `OPENROUTER_API_KEY` and `ACME_API_KEY`.

Then:

```bash
npx shakedown doctor
```

**Snag:** Next.js projects keep keys in `.env.local`, which Shakedown doesn't read. Doctor said the key was missing and didn't say why. Fixed: doctor now names the file the key is in and says Shakedown reads only `.env` (ADR 0079).

## The first check: none of the four reported

```bash
npx shakedown check http://localhost:3000/docs -n 8 --budget 1
```

Shakedown read the docs and wrote 8 task ideas. It ran each idea's reference solution against the API, kept the 6 that passed, and ran each kept task twice. It cost $0.63 and scored **65**. **It reported none of the four planted mistakes:**

| Mistake | What happened | Why it wasn't reported |
|---|---|---|
| 1 and 2 (payments) | The task writer followed the docs, and its reference solutions got `422 invalid_amount`. | Both payment tasks were dropped. The report only said "6 of 8 tasks written". |
| 3 (`If-Match`) | An agent's `PUT` got `428`. It read the error, added `If-Match`, and passed. | A pass after a wrong request counted 3/4, but nothing named the cause. |
| 4 (`page=2`) | No task paged through customers. | Tasks are a sample. |

The score was also too low for the wrong reason. Most of the "wrong requests" were agents probing `/openapi.json`, `/swagger.json` and `/health` before reading the docs.

**Fixed in 0.2.0-rc.1 (ADR 0079):**
- **Unproved tasks are reported:** a task the docs couldn't support is listed with the request the API refused.
- **Spec probes don't lower the score.** They feed a tip instead: publishing a spec would save agents the search.
- **Recovered errors become findings:** an error an agent hit and then got past, in a passing run, is a docs-gap finding that quotes the API's error.

## The second check, on rc.1

The same command scored **71** for $0.40. It now reported two of the four, and pointed at a third:

- **Tasks the docs couldn't support:** both payment tasks, each with the API's refusal, `POST /api/v1/payments → 422 invalid_amount: "amount must be an integer in minor units (cents)"`. That's mistake 1, in the API's own words. Mistake 2 hid behind it, because the dollar amounts were refused first.
- **A finding on `/docs/orders`:** `PUT /api/v1/orders/{id}` answered `428 precondition_required` before agents got it right. That's mistake 3, and the fixer wrote a patch that documents `If-Match`.
- **A finding on `/docs/customers`:** agents' first `POST /api/v1/customers` got `422 validation_failed`. The fixer's patch documents the valid fields.
- **A tip:** agents looked for an OpenAPI spec and found none.

Two more findings weren't about the docs. The dev server stopped partway through, which was our mistake, and the last run was blamed on the environment. A rate-limited posting task got `429` on its first `POST`, with no cause found. Both were left out of fixes.

The If-Match finding counted "3 of 2 runs". A run with two recovered errors on the same page was counted twice. Fixed in ADR 0080.

## Hand-written tasks for what generated tasks can't reach

Generated tasks are a sample, and the writer follows the docs, mistakes included. So ACME wrote four tasks by hand, one per planted mistake, in `tasks/`. Each has checks that run the agent's script against the live API:

| Task | Its check | Mistake it aims at |
|---|---|---|
| `pay-order` | The payment succeeded for exactly 2698 cents | 1 (cents) |
| `pay-retry-once` | Two identical requests return one payment | 2 (`Idempotency-Key`) |
| `order-quantity` | The new total is 2592, and the update used `PUT` | 3 (`If-Match`) |
| `all-customers` | Every customer id printed once, compared with walking `next_cursor` | 4 (cursor) |

Before running agents, we proved the checks themselves. A correct solution passed all four, and a solution that followed the docs failed all four.

```bash
npx shakedown check http://localhost:3000/docs --tasks-dir tasks
```

This scored **81** for $0.23. All 8 runs passed, and 6 counted as passing after a wrong request first:

| Mistake | Result |
|---|---|
| 2 (`Idempotency-Key`) | **Caught.** A finding on `/docs/payments` from 3 runs, quoting the API's "Send an Idempotency-Key header". The fix renames the header everywhere, and its experiment measured +67 points, though that's inconclusive with 3 runs a side. |
| 3 (`If-Match`) | **Caught,** in two findings: one on `/docs/orders`, and one with no page named. |
| 1 (cents) | **No harm.** Agents paid `order.total` as ACME returned it, so the unit never mattered. |
| 4 (cursor) | **No harm.** Agents followed `next_cursor` from the response and never tried `page`. |

That's the honest result. Shakedown reports a mistake when it costs an agent something. Two of the four didn't, because agents read the API's answers more than the docs. In one run the agent read no docs pages at all and probed the API until it worked.

## Breaking the setup on purpose

A pilot company will get its setup wrong, so we did:

| Scenario | What Shakedown did |
|---|---|
| No `ACME_API_KEY` | `doctor` showed ✗ and exited 3. `check` stopped before spending, with `MISSING_SECRET`. |
| Dev server down | `doctor` warned it couldn't reach `localhost:3000`. `check` stopped with `DOCS_UNREADABLE` (connection refused). |
| Docs URL is a 404 | `DOCS_UNREADABLE` (HTTP 404), before spending. |
| Read-only key on write tasks | The run was blamed on the environment, not the docs, and explained correctly. It was left out of the score. |
| Wrong key | Left out of the score, but the model blamed the placeholder key the agent sees by design, as "Shakedown's setup". **Fixed (ADR 0083):** a rule now says the API rejected the real key and to check `.env`. |
| `--budget 0.03` | Stopped with `BUDGET_EXCEEDED` "at $0.0575". It had really spent **$0.148**, about 5× the cap: calls running together each passed the check. **Fixed (ADR 0082).** |
| Where the keys went | We searched all 797 run files (83 MB) for both real keys and found neither. Agents saw placeholders, and the proxy swapped the real values in on the way out. |

## The dashboard

`npx shakedown view` opens every check in the browser, with pages for Overview, Tasks, Findings, Fixes, Experiments, each run step by step, and Compare. Everything linked up: a finding links to the exact step in the run, and each patch has "Copy patch" and "Copy as GitHub issue".

The wording didn't keep up with ADR 0079. On the check where every run passed, Findings said "2 of 2 runs failed", and Compare's "Failed runs by cause" counted 9 runs in an 8-run check. **Fixed (ADR 0084).**

## What the pilot fixed

| # | Bug | Fix |
|---|---|---|
| 1 | Tasks the docs couldn't support vanished silently | Listed, with the refused request (ADR 0079) |
| 2 | Spec probes lowered the score | Counted apart, as a tip (ADR 0079) |
| 3 | Errors agents recovered from were never reported | Docs-gap findings (ADR 0079) |
| 4 | Doctor didn't mention `.env.local` | Names the file (ADR 0079) |
| 5 | `init` added `.env` to a `.gitignore` that had `.env*` | Reads patterns as git does (ADR 0079) |
| 6 | One run counted twice in a finding | One entry per run (ADR 0080) |
| 7 | `ACME_API_KEY` in a prompt reported as a prompt leak | Configured key names are never leaks (ADR 0081) |
| 8 | Concurrent calls overshot `--budget` about 5× | Calls in flight count toward the limit (ADR 0082) |
| 9 | A wrong key blamed on the placeholder | `rejected_key` rule (ADR 0083) |
| 10 | Dashboard called passes "failed" and double-counted runs | Counts runs by how they ended (ADR 0084) |

Fixes 1–5 are in 0.2.0-rc.1. Fixes 6–10 are on main and ship in 0.2.0.

## What's still open

- **Two findings can have the same title.** When two causes each explain one run, the title picks one alphabetically. On ACME, two findings both read "POST /api/v1/orders answered 422…", and the second was really about `If-Match`.
- **Two fixes for one page can contradict each other.** One patch for `/docs/payments` said amounts are in cents, and another said dollars. The wrong one came from a finding that grouped two different errors. Nothing warns that two patches touch the same page.
- **Probing can look like a docs gap.** An agent sending `{}` to see what the API wants gets `422`s, which become findings. On ACME that also left a stray test order. A read-only key, the default, prevents the writes.
- **No warning before a run that a task needs writes the key can't make.** The run is explained correctly afterwards, but the money is spent.
- **Pages that render only in the browser are read as their loading text.** `/docs/webhooks` was read as "Loading…" with no warning.

## Takeaways for a company trying Shakedown

- **Start with `doctor`.** It catches missing keys, an unreachable server and the `.env.local` mix-up before any spend.
- **Generated tasks find what the docs can't support. Hand-written tasks find what you know is fragile.** Use both: `check` for the first, `check --tasks-dir` for the second.
- **Read "passed after wrong requests" as a signal.** On ACME the score was 81 with every run passing, and that gap was where the two real mistakes were.
- **A mistake that costs agents nothing won't be reported.** That's by design, but it means a clean report isn't proof the docs are right.
- **Keep the default read-only key** unless the key is for a test environment.

In all, the pilot cost about $1.40 in model calls.
