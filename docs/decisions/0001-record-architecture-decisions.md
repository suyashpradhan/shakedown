# 0001. Record architecture decisions

- Status: accepted
- Date: 2026-12-03

## Context

Shakedown will be built quickly and then maintained for months. Many choices (proxy design, how checks run, scoring) involve trade-offs that are hard to see later in the code. I also need to be able to explain and defend each choice in an interview without reconstructing the reasoning from memory.

## Options

1. No written record; rely on commit messages and code comments.
2. One long design document, edited as things change.
3. Architecture Decision Records (ADRs): one short file per decision, numbered, never rewritten. A later ADR supersedes an earlier one when we change our minds.

## Decision

Option 3. Each ADR lives in `docs/decisions/NNNN-kebab-title.md` and has these sections: Status, Date, Context, Options, Decision, Consequences.

We write an ADR when a choice is hard to reverse, adds a dependency, defines a format other code or users rely on, or rejects an obvious alternative.

## Consequences

- The reasoning sits next to the code, in review, and in git history.
- A design document drifts out of date. ADRs are point-in-time records, so they stay true about the moment they describe. `docs/architecture.md` holds the current picture and links to them.
- It costs a few minutes per decision. That's cheap compared with re-arguing a decision later.
