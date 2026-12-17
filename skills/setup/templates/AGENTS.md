# AGENTS.md

## What this is
<One paragraph: the product, its users, its phase. Where it runs, and what a merge to main releases.>

## Commands
- Setup:  `<init command>`
- Verify: `scripts/verify.sh` (fast: after every step) · `scripts/verify.sh full` (what CI runs)
- Single: `<how to run one test file>`

## Architecture
<Five lines: the stack, where business rules live, the layers and what enforces them.>

## Golden rules
<Numbered, one line each, checkable on a diff. The reviewer checks every one on changed lines; the ones a regex can
catch also go in `.claude/harness.json` `onEdit.forbidden`.>
1. ...

## How work flows
`/solertia:task <task | issue | PR link>` runs it: one writer per task, from spec to PR.
1. **Size:** small (implement, verify, review, PR) or large (spec and failing acceptance tests, then a plan, each
   approved by the user). The threshold is in `docs/product-specs/_template.md`.
2. **Implement** test-first; `scripts/verify.sh` after every step.
3. **Review:** the `solertia:reviewer` agent (clean context: diff plus spec) until no blocking findings remain.
4. **PR:** filled from `.github/pull_request_template.md`, with the plan filed in the same PR. CI and every comment are
   handled on GitHub. **The user merges.**

When the same mistake comes up twice, fix the harness (a lint, hook, test, manifest entry or line here) in its own PR.

## Definition of done
- `scripts/verify.sh` is green locally and CI is green on the PR.
- Every AC is proven by a test or demonstrated in the running app.
- The exec plan and spec are filed where they belong, and docs are updated where behaviour changed.

## Risk tiers
| Tier | Examples | Extra gate before the owner merges |
|---|---|---|
| 0 | docs, comments, new tests | green CI |
| 1 | UI, refactors | green CI + reviewer agent |
| 2 | business logic, APIs | green CI + reviewer agent + runtime check |
| 3 | auth, permissions, schema and migrations, CI, hooks, `scripts/`, `.claude/` | as tier 2, and the owner reads every line |

## Never
- Edit, delete, skip or weaken existing tests to make them pass. The acceptance guard reports it.
- Change the harness (CI, hooks, `.claude/`, `scripts/`) as a side effect of a task. Harness changes get their own PR.
- Push to main, force-push, merge a PR, or read `.env*` files.
