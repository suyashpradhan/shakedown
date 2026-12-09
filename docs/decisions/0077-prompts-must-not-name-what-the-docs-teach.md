# 0077. Task prompts must not name what the docs teach

- Status: proposed
- Date: 2026-12-09
- Builds on: [ADR 0035](0035-task-review.md) (`shakedown review`), [ADR 0047](0047-shakedown-score.md) (the Shakedown Score)

## Context

A task tests the docs only if the agent has to read them. In the 8.6 walkthrough, renaming the Badge's `tone` prop to `variant` in the docs still scored 100. Both committed tasks name the prop in their prompts: "with the danger tone" and "Badge (count 5, tone primary)". Whatever the docs say, the agent is told the answer.

The task writer already has a rule for this: the prompt "does not name endpoints or parameters unless a developer would already know them". The model breaks it anyway. Every generated task records `whyDocsNeeded`, the writer's own list of what only the docs teach. A scan of the 44 accepted tasks on this machine found 13 (30%) whose prompt names something from that list:

| Task | Names from `whyDocsNeeded` found in the prompt |
|---|---|
| unread-count-badge-capped | `showZero`, `data-tone` |
| brand-theme-button-badge | `createTheme`, `theme`, `tone` |
| quay-aimed-vs-expected-departures | `aimedDepartureTime`, `expectedDepartureTime` |
| entur-oslo-s-next-departures | `publicCode` |
| nhl-game-win-probability-cli | `gameId` |

Some of these are fair. A developer asking for a report on "aimed vs expected departures" may well know those field names, and a check that matches output needs a fixed label. Others give the test away. A rule in the prompt isn't enough, so the leak has to be measured.

## Options

| Option | Catches | Cost | Problem |
|---|---|---|---|
| A stronger rule in the writer's prompt | Some | None | The current rule fails 30% of the time. Still worth doing. |
| An LLM judge reads each prompt | Most, including paraphrases | A model call per task | Not repeatable, and it costs money on every review and check |
| **Match names: the prompt against `whyDocsNeeded` and the docs' code** | Exact names | None | Misses paraphrases ("the color option"). Plain words like `date` need care. |
| Hide names from the prompt at run time | — | — | Rewriting a prompt changes the task. Tasks are the team's ground truth. |

## Decision

**Match names, deterministically, and warn.** A pure function, `findPromptLeaks`, takes a prompt and what the task says the docs teach, and returns each leaked name with where the docs define it.

**What counts as a name:**
- **For generated tasks:** names in backticks in `whyDocsNeeded`, plus identifier-shaped words in it: `camelCase`, `snake_case`, `kebab-case`, `a.b`, `fn()`, `--flag`.
- **For hand-written committed tasks,** which have no `whyDocsNeeded`: identifiers defined in code on the task's `docsPages` (props, functions, fields, attributes, flags).
- Plain dictionary words count only when they're in backticks in `whyDocsNeeded`. The 13-task scan picked up `date` and `name`; those must not warn on their own.
- **A match is case-sensitive and whole-word.** `tone` matches "danger tone" but not "toner".

**It warns, it never blocks.** Some names are fair (a developer knows them), and some checks need a fixed label. The person decides, with the warning in front of them:

- **The writer** sends leaks back once with the repair prompt: "describe the goal, not the name". If the name is still there after the repair, the task is kept and the leak recorded in `generation.json`. Dropping it would waste the money spent proving it.
- **`shakedown review`** shows the leaks under the prompt.
- **`check --tasks-dir`** prints them for committed tasks, and the Action's comment lists them in a collapsed section, so a docs team sees why a task may not catch a regression.

**Precision before shipping.** I'll label the 13 flagged tasks by hand (fair or a giveaway). If fewer than 2 in 3 flags are giveaways, the rules get stricter before 9.2 uses them.

## Consequences

- **The writer gets better on its own work,** using a field it already writes. No new model calls.
- **Committed tasks get a lint,** which works on tasks written by hand too.
- **Paraphrases get through.** "The color option" for `tone` isn't caught. The walkthrough's proof (9.4) shows whether exact names are enough in practice.
- **It doesn't make a task harder by itself.** The leak is shown, and fixing it is still a person's or the writer's job.

## As built (9.1)

`findPromptLeaks`, `namesFromWhyDocsNeeded` and `namesFromDocsPage` in `packages/core/src/prompt-leaks.ts`. Pure functions with no model calls. Nothing calls them yet; 9.2 and 9.3 will.

**Precision, labelled by hand.** The first rules flagged 21 names in 11 of the 32 distinct accepted tasks on this machine, and only 6 were giveaways (29%). That's under the 2-in-3 bar, so the rules got stricter before going further:

- **A name inside an id or a path doesn't count:** `NSR:StopPlace:59872`, `America/New_York`, a URL.
- **Hostnames** (`esimadvice.com`) and **technology names** (`GraphQL`) aren't names an API defines.
- **Each leak has a kind.** It's `identifier` when the name is shaped like code (`showZero`, `data-tone`), and `word` for a plain word (`tone`, `theme`).

With those rules, 14 names were flagged in 8 tasks:

| Kind | Flagged | Giveaways | Precision |
|---|---|---|---|
| identifier | `showZero`, `data-tone`, `createTheme`, `aimedDepartureTime`, `expectedDepartureTime`, `gameId` (3 tasks) | 8 | 8 of 8 |
| word | `tone`, `theme`, `date`, `name`, `code`, `current` | 1 (`tone`; `code` is borderline) | 1 of 6 |

**What changes from the decision above:**
- **Identifiers are leaks; plain words are only hints.** 9.2 repairs identifier leaks only. 9.3 shows both, with words marked as possibly ordinary English. This means `tone`, the case that started the phase, is only a hint. 9.4 rewrites the demo prompts by hand, so the proof doesn't depend on it.
- **An output placeholder named after an API field counts.** I tried skipping `<gameId>`-style placeholders as mere labels. That also hid `<aimedDepartureTime>`, which tells the agent which GraphQL field to ask for, so placeholders stay in.

**Known misses:** paraphrases ("the color option"), and a path parameter written inside a URL in the prompt (`/games/{gameId}`). The URL rule skips it.

**Break checks (6 of 6 caught):**
- matching ignoring case;
- plain words counted outside backticks;
- matches inside longer words;
- names inside ids and paths counted;
- heading names kept;
- every leak marked `identifier`.

## As built (9.2)

**The rule.** The task writer's rule now says the prompt "never names one that whyDocsNeeded lists". It comes with three before-and-after examples, one of them for output labels (`<departure time>`, not `<aimedDepartureTime>`). [docs/tasks.md](../tasks.md) gives human authors the same rule.

**The repair:**
- **When it runs:** `validateTask` records `promptLeaks`, the code-shaped leaks only. A valid task with any of them uses the writer's second try for the leak alone. The request names the leaked names and says to change any check that relied on them.
- **A valid task is never lost.** The first version is kept if the repair call fails, if the repair breaks a rule, or if it leaks more names.
- **What gets recorded:** whatever leaks remain go into `generation.json` as `promptLeaks`. A later solution repair updates them. The field is optional, so older generations still load.
- **Cost:** at most one extra task-writing call per leaky task. On the local tasks, 6 of 32 had one, so about 1 in 5.

**Fixed in 9.1's rules:** `temperature_2m` wasn't code-shaped, because a digit after `_` wasn't allowed. Now it is. A rescan of the local tasks gave the same 14 flags, so the precision table above still holds.

**Not measured yet:** whether the writer actually removes the names when asked. That needs paid generations. 9.4 will check it on the demo.

**Break checks (8 of 8 caught):**
- leaks never sent to a repair;
- a valid task lost when the repair breaks a rule;
- a valid task lost when the repair call fails;
- a repair that leaks more accepted;
- plain words counted;
- leaks not recorded;
- leaks not updated after a solution repair;
- the writer's rule removed.

## As built (9.3)

**Where leaks show:**
- **`shakedown review`** puts a ⚠ line under the prompt for code-shaped leaks, with what to do. A ? line lists plain words the docs define, for the reviewer to judge.
- **`check.json`** has `promptLeaks` per task, taken from the generation record, so generated and committed tasks work the same way.
- **`shakedown check`** prints a yellow line naming each such task and its names.
- **The Action's comment** has a collapsed section, "⚠ N tasks may not catch a docs change".

**Committed tasks.** A committed task has no `whyDocsNeeded`. So `check --tasks-dir` finds names the task's own docs pages define, on the pages it has just read, matched by page key so preview URLs line up. The first scan of the 32 local tasks this way flagged 9 names, and only 3 were giveaways. The 6 false alarms had four causes, and each got a rule:

| False alarm | Rule |
|---|---|
| `eSIMAdvice` (3 tasks) | The docs site's own name (esimadvice.com) isn't a leak |
| `package.json` | File names aren't leaks |
| `react-dom` | Lines that install or fetch something (`npm install …`) are skipped |
| `renderToStaticMarkup` | Names imported from a library other than the product are skipped. The product is the package the pages import from most; on a tie, nothing is skipped |

After that, 3 of 3 flags are giveaways: `showZero`, `data-tone` and `createTheme`. Recall is lower than with `whyDocsNeeded`, which found 8. Names that only appear in an API reference the reader didn't capture as code, such as GraphQL fields, aren't found. That's acceptable for a warning that must not cry wolf.

**Not in 9.3:** the dashboard doesn't show leaks yet. `check.json` has them, so it's a small follow-up if wanted.

**Break checks (14 of 14 caught).** One break showed a weak test: the site-name test never had `eSIMAdvice` as a name on its own, so the test got that case. A shell bug in my first break-check script (zsh doesn't split `$FILES`) also left breaks in place, piling up. I reversed them by hand, confirmed the files were clean and the tests passed, and ran every break again with real backups.

## As built (9.4): the proof didn't catch the regression

**What was done:**
- **Demo PR #4** rewrote both prompts to describe the goal. The leak finder found no code-shaped names in either one (in both modes). Two output labels changed (`0 showZero:` became `0 shown:`, `tone:` became `color:`), and their checks followed. On the correct docs it scored 100 ($0.01). It's merged.
- **Demo PR #5** made the same `tone` → `variant` docs change as #2, and **scored 100** ($0.01).

**Why, from transcripts.** I reran PR #5's docs locally (4 runs, all passed, $0.02). In all four, the agent read the docs and the installed package's source, said the two disagree, and followed the code. So this ADR's premise was half right:
- **Leaky prompts did let agents skip the docs.** With the rewrite, agents read 3.5 to 4 docs pages a run.
- **For a library, skipping the leak isn't enough.** The package's source is a second source of truth inside the sandbox, so a wrong docs page can't fail a task whose answer is in the code.

**What it means for the decision:**
- **The leak checks stay.** They remove a cause that's real, and they cost nothing.
- **The score needs another signal.** Agents state the contradiction in plain words ("The docs and the installed package disagree…"). A run that reads the docs, then the package source, and says they differ should be a finding, and should count less, like `guessedFirst` (ADR 0047). This is the "worked around the docs" idea from the end of Phase 8. I dropped it earlier because a scan found no source reads, but that scan ran on tasks whose prompts gave the answer away.
- **The Action should upload the runs.** Its artifact has `check.json` and the analysis but no transcripts, so a surprising score can't be explained from CI. The runs are already redacted for sharing (ADR 0057), so that path can be reused.

**Spend for 9.4:** $0.05 (OpenRouter $4.97 → $4.92).
