# What is Shakedown?

The short version, for anyone who asks. It's kept up to date: every major architecture decision updates this page (see [the decision log](#major-decisions) at the end).

## In one sentence

**Shakedown tests your documentation the way it's actually used today: by AI coding agents.** It sends real agents to do real tasks with your docs, watches every request they make, tells you which page made them fail, writes a fix, and proves the fix works before you publish it.

## The problem

More and more developers don't read your docs. Their agent does (Claude Code, Cursor, Copilot, Codex). When the agent gets it wrong, the developer doesn't file a bug against your docs. They decide your product is hard to use.

Teams can't see this happening. A page can look fine to a human and still send every agent to the wrong host, an old parameter or a removed method. Today the only way to find out is to try it by hand, a few times, with a few models, and guess why it broke.

## What Shakedown does

1. **Writes tasks from your docs.** "Get tomorrow's hourly forecast for Berlin." "Build a sortable data grid." Each task comes with checks that prove whether it was done, and each task is proven solvable before any agent tries it. The task's prompt says what a developer wants, not the names the docs teach, so the agent has to read them.
2. **Runs real agents on them,** several times and with several models, each in a throwaway sandbox. Every request goes through a recording proxy.
3. **Judges the results** with the checks, not with an opinion.
4. **Finds the cause.** It reads the recordings and the docs and names the page and the claim that misled the agents: "agents called the old host, because the quickstart still shows it".
5. **Writes a fix** to that page.
6. **Proves the fix.** It runs the agents again, with the patched page served to them, and reports the change in pass rate with a confidence interval. You know a docs edit works before you publish it.

The result is a score from 0 to 100, findings ranked by impact, and fixes with measured lift, in the terminal, as JSON, or in a local dashboard you can share.

## Why can't ChatGPT or Claude just do this?

They can read your docs and give an opinion. That isn't the same as measuring.

| You ask a chatbot | Shakedown |
|---|---|
| "Do these docs look clear?" | Agents actually tried 30 tasks, and 9 failed |
| One answer, from one model, once | Many runs, several models, because agents behave differently each time |
| Guesses what an agent would do | Records what the agents actually did: every request, every response |
| "This page could be clearer" | "This line on this page sent 4 of 5 agents to the wrong host" |
| Suggests an edit | Proves the edit raises the pass rate, with numbers, before you publish |
| Can't run code against your API safely | A sandbox with no way out but the proxy. Real keys never enter it, and writes can be refused |
| Something you do by hand | Repeatable: the same tasks run in CI on every docs change |

A chatbot is one of the tools Shakedown uses inside. The product is everything around it: the sandbox, the recording, the statistics, and the proof.

## What layer are we in?

```
  Your product (API, SDK, library)
          │
  Your docs  ◄──── Shakedown tests this layer: can an agent go from these docs to working code?
          │
  The developer's agent (Claude Code, Cursor, Copilot…)
          │
  The developer
```

Testing tools check your code. Eval platforms check *your own* AI agent. Shakedown checks the layer in between: **docs as the interface between your product and other people's agents.** Think of it as end-to-end tests for documentation, where the test user is an AI agent.

## Who it's for: an example

A team like Material UI ships new components every month, and docs come with them. With Shakedown:

- When a feature lands, they generate tasks from the new pages ("build a data grid with server-side sorting") and commit them, like tests.
- On every docs pull request, CI runs those tasks against the preview deploy. A comment says: "score fell from 100 to 0: the install command points at a file the site doesn't serve. Suggested fix attached, 57% → 100% of runs passed when tested."
- They catch the regression before any developer's agent does.

That comment is real: the [walkthrough](walkthrough-docs-team.md) shows it on a demo component library. The same walkthrough shows the limit. A renamed prop scored 100, most likely because the task's prompt already named the prop. A task can only catch regressions in what its prompt leaves to the docs.

## How it's different

Others work on agents and docs. Here's how they compare.

| Kind of tool | Examples | What it tells you | What it can't |
|---|---|---|---|
| **Static "agent-friendly" scorers** | Mintlify's Agent Score, AFDocs, Postman's readiness grading | Whether docs are easy for agents to *read*: `llms.txt`, markdown versions, page size | Whether an agent can actually *succeed*. A page can score well and still give a wrong example |
| **Docs chatbots** | Kapa, Inkeep | Answers developer questions from your docs | Doesn't test or fix anything |
| **Eval platforms** | Braintrust and similar | How well *your* AI agent performs | Not built to test docs against *other people's* agents |
| **In-house agent evals** | Teams like Together AI and Netlify do it themselves | The real thing, for their own docs | Custom code each time, months of work |
| **Shakedown** | | Real agents, real tasks, real API, recorded. The failing page and line, a fix, and proof it works | (see limits below) |

**Our edge in one line: others score whether docs *look* agent-ready. Shakedown shows whether agents *succeed*, why they don't, and proves the fix.**

Some startups are starting to run agents against docs too. We haven't compared ourselves with them in detail yet. When we do, it goes here.

## How teams use it

Today: one package, `@shakedownhq/shakedown`, configured in TypeScript, YAML or JSON, for both the command (`npx @shakedownhq/shakedown check <docs URL>`) and the API (`import { createShakedown } from "@shakedownhq/shakedown"`), with Node and a container engine. Planned ([roadmap](roadmap.md), Phase 8):

- **No Node needed:** a GitHub Action (`uses: suyashpradhan/shakedown/action@v0`) that comments on docs pull requests, and a container image for other CI systems and local runs.
- **Docs for any language:** sandboxes with Python, Go or React toolchains, so agents can write and run code in the language your docs are for.

## What it isn't (yet)

Honest limits, so nobody over-sells it:

- It needs a **container engine** (Docker, or Podman; others that provide the Docker API should work), because the agent is untrusted code and the sandbox is the safety boundary. There is deliberately no "no sandbox" mode.
- Models can be on **OpenRouter, OpenAI, Anthropic, Ollama or any OpenAI- or Anthropic-format gateway**, all in the same package. A model on your own machine works for the agents too.
- The sandbox runs **JavaScript, Python and Go**, and React code headless (build, type-check, jsdom), chosen per config or per task. A custom image built on Shakedown's adds other tools. React Native can be built and typechecked, but not run on a device.
- A score depends on the model: strong models already know famous APIs and may pass without reading the docs. Shakedown says so when it sees it.

## Major decisions

The architecture choices that shape the product, newest first. Each links to its decision record (ADR). **When a major decision changes, this list and the sections above change with it.**

| Date | Decision | Why it matters |
|---|---|---|
| 2026-12-10 | **What the pilot showed** ([0079](decisions/0079-pilot-findings.md), accepted, built) | Tasks the writer couldn't prove from the docs are reported with the API's refusal, not dropped. Agents probing for `/openapi.json` no longer lower the score. A pass that needed the API's error to get a request right becomes a docs-gap finding on the page, and its fix is measured on passes that avoid the error |
| 2026-12-09 | **Passes that worked around wrong docs** ([0078](decisions/0078-passes-that-worked-around-the-docs.md)) | When an agent reads the library's code, says the docs are wrong, and passes, the page becomes a finding and the pass counts half |
| 2026-12-09 | **Task prompts don't name what the docs teach** ([0077](decisions/0077-prompts-must-not-name-what-the-docs-teach.md), proposed, being built) | A prompt that says "tone danger" passes whatever the docs say about `tone`. Generated prompts that name a code-shaped thing the docs teach go back to the writer once. What's left, and leaks in committed tasks, show in `review`, `check` and the PR comment. The demo showed that's not enough for libraries: agents read the installed source when the docs are wrong, and pass |
| 2026-12-09 | **Toolchain profiles** ([0075](decisions/0075-toolchain-profiles.md), accepted, built) | Agents get Python, Go or a custom image built on Shakedown's base, which keeps the proxy settings and certificate trust. Each profile's package registry is reachable, read-only, so agents install packages but can't publish |
| 2026-12-08 | **Configs in YAML or JSON** ([0074](decisions/0074-yaml-and-json-config.md), accepted, built) | A Python or Go repository configures Shakedown without Node tooling. All formats go through one schema with the same errors, and a published JSON Schema gives editors completion |
| 2026-12-08 | **One package to install** ([0073](decisions/0073-one-public-package.md), accepted, built) | Users install and import `@shakedownhq/shakedown` only. It holds no code: it re-exports the API and runs the command, so the internal packages keep their boundaries. All five ship together, at one version |
| 2026-12-08 | **An API on your machine, with its key** ([0071](decisions/0071-local-and-private-hosts.md), completed) | A server on `localhost` gets its real key over plain `http`, since the request never leaves the machine, and tasks may point at docs served there. `examples/in-house-api` shows the whole path, writes allowed and read-only |
| 2026-12-08 | **Podman, tested; no sandbox-free mode** ([0072](decisions/0072-docker-compatible-engines-only.md), accepted, built) | Podman runs Shakedown unchanged. Images build with Podman's own builder, `doctor` names the engine, and getting started says which engines are tested and why there's no mode without one |
| 2026-12-08 | **Servers on your machine, through the proxy** ([0071](decisions/0071-local-and-private-hosts.md), accepted, built) | `localhost:3000` in the config is your machine, that port only. A local API or an Ollama model can be checked without exposing it, and the proxy stays the sandbox's only way out. `doctor` tries each host from Docker first, so a VPN problem shows before a run is paid for |
| 2026-12-08 | **Models from any provider, inside core** ([0070](decisions/0070-models-from-any-provider.md), accepted, built) | OpenAI, Anthropic, Ollama, OpenRouter or any gateway, with no extra package. Two wire formats cover them all, and spend limits work from the price in the config |
| 2026-12-07 | **Keys are read-only by default** ([0069](decisions/0069-read-only-keys.md), accepted, built) | An agent can't change a production API's data by accident: the proxy refuses writes unless the config allows them |
| 2026-12-07 | **Phase 8 planned: delivery to any team** (ADRs [0073](decisions/0073-one-public-package.md)–[0076](decisions/0076-delivery-channels.md), proposed) | One package to install, YAML or JSON configs, toolchains for Python, Go and React, a GitHub Action and a container image |
| 2026-12-07 | **Phase 7 planned: in-house APIs** (ADRs [0069](decisions/0069-read-only-keys.md)–[0072](decisions/0072-docker-compatible-engines-only.md), proposed) | Keys are read-only by default. Local and private hosts. Docker-compatible engines instead of dropping the sandbox |
| 2026-12-07 | **Warn when a check reads only one page** ([0068](decisions/0068-narrow-read-warning.md)) | Keeps a high score from hiding that the tasks came from a single page |
| 2026-12-07 | **Published to npm as `@shakedownhq/*`** ([0062](decisions/0062-npm-scope.md), [0065](decisions/0065-release-workflow.md)) | Anyone with Node can run `npx @shakedownhq/shakedown check <url>` |
| 2026-12-06 | **Shareable reports** ([0057](decisions/0057-redactor.md)–[0061](decisions/0061-share-upload.md)) | A report can be shared with keys and private data removed first |
| 2026-12-05 | **The Shakedown Score and measured lift** ([0047](decisions/0047-shakedown-score.md)) | One number teams can track, and fixes judged by evidence |
| 2026-12-04 | **Prove every generated task before agents try it** ([0031](decisions/0031-proving-generated-tasks.md)) | A failing agent means a docs problem, not an unfair task |
| 2026-12-03 | **Real keys never enter the sandbox** ([0016](decisions/0016-handling-secrets.md), [0027](decisions/0027-keys-only-over-https.md)) | The proxy swaps placeholders for real keys only on HTTPS to the right host |
| 2026-12-03 | **A sandbox whose only way out is a recording proxy** ([0018](decisions/0018-recording-proxy.md), [0019](decisions/0019-sandbox-image.md)) | Safe to run untrusted agents, and every request is evidence |
