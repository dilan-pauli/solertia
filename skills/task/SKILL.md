---
name: task
description: >
  Takes one task from request to a reviewed GitHub PR as the single writer.
  Sizes it first: the small path implements, verifies and reviews; the large
  path adds a spec with failing acceptance tests and an exec plan, each
  approved by the user. Then a clean-context reviewer runs locally, the PR
  opens, and CI and every PR comment are handled until only the merge is
  left. Pushes and posts on GitHub, so run it only when the user calls
  /solertia:task by name. Accepts an issue, a ticket URL or ID, plain text,
  the task discussed in the chat, or a PR link to continue an open PR.
argument-hint: "<task, issue number, ticket URL, or PR link>"
disable-model-invocation: true
---

# Task to PR

Request: $ARGUMENTS

You are the only writer, from the first line to the PR. Subagents may search, review or evaluate. They never edit this
task's files. All rework comes back to you, so decisions stay in one context. Leave the PR open: the user merges.

Needs git, a GitHub repo and the `gh` CLI signed in. Reads `.claude/harness.json` (the manifest) for commands and
paths. If a key below is missing, skip that step and say so in the PR. If the repo has no manifest, suggest
`/solertia:setup` once, then go on with what the repo has: its README, its test and lint commands, and `docs/`.

Files in this skill's folder: `scripts/check-acceptance.js` (the acceptance guard). The `review` skill sits in the
sibling folder `../review/SKILL.md`.

## 0. Take the task and size it

- **The input decides where the task comes from:**
  - **A link to an open PR:** continue that PR and open no new one. Read it with `gh pr view <n> --comments`. Work on
    its branch: in the worktree that already has it (`git worktree list`), or else in a new one. Skip to step 8.
  - **An issue or ticket:** for GitHub, `gh issue view <n> --comments`. For any other system, use its connector or
    MCP tool. With no such tool, ask the user to paste the ticket text. Never guess ticket content.
  - **Plain text, or no argument:** the task is that text plus what the conversation settled.
- **Size it.** Take the **large path** when three or more of these hold. Otherwise take the **small path**:
  - it touches 3+ files
  - it has 4+ ACs
  - it crosses a domain boundary
  - it changes a schema or a public API contract
  - it involves auth, permissions or personal data
- **Restate** the task in one or two sentences. Then give the path and the plan in plain words. Name the outward
  actions:
  - pushing the branch
  - opening the PR
  - replying to and resolving comments on GitHub
- **Gate 0: wait for the user's go.** The user may switch the path. The go also covers the step commits and the push.
  On the large path, the go starts gate 1, it does not replace it.

## 1. Branch and baseline

- **Worktree check.** Compare the absolute paths from
  `git rev-parse --path-format=absolute --git-dir --git-common-dir`. If they differ, this checkout is already a linked
  worktree: reuse it.
- **Otherwise,** if another session is active in this checkout, create a worktree with EnterWorktree, or else
  `git worktree add`. If not, branch here from the up-to-date `mainBranch`.
- Name the branch `feat/<slug>` or `fix/<slug>` (with the ticket ID if there is one), unless the repo has its own
  convention.
- Run `init` from the manifest. If the baseline fails, report it and stop.

## 2. Spec and failing acceptance tests (large path only; gate 1)

- **Interview first.** Ask what the repo cannot answer with AskUserQuestion (at most 4 questions per call), each with a
  recommended answer. Cover what is still open in:
  - scope
  - roles
  - edge cases
  - what must not change

  Before you ask, read `docs.glossary` and grep for related specs and code, so you ask only what the repo cannot
  answer.
- **Write the spec** in `docs.specs/<slug>.md` from the template there.
  - ACs use EARS form: `WHEN/IF ... THE SYSTEM SHALL ...`.
  - Each AC links to its test.
  - Intent and criteria only: no code.
- **Write the acceptance tests** in the project's framework, tagged or named by the slug. Prove they fail with
  `acceptance.red`, where `{slug}` is the slug.
- **Stop for approval.** Show the goal, the scope, the ACs and the failing tests.
- After approval the test text is frozen. Changing it needs the user's OK, and the acceptance guard reports it.

## 3. Plan (large path only; gate 2)

- For code search, use the Explore agent or Grep. Do not read whole directories.
- **Write `docs.plans/active/<slug>.md`** from the template. It covers:
  - the approach and the files and layers it touches
  - the steps, each mapped to the ACs it proves
  - the risk tier
  - which ACs need a browser check
  - for a schema change, how it deploys safely against the running version
- **Decision log.** Record each design decision there, with its reason and the alternatives you rejected.
- **Stop for approval.**

**On the small path,** write the restated task and its ACs to `/tmp/solertia/<slug>/task.md`. That file is the
reviewer's standard.

## 4. Implement

For each step:
1. Write a failing test.
2. Write the minimal code that passes it.
3. Refactor. Read every comment line you added or edited: keep only an external quirk with its link, or a *why* the
   code can't show. Delete narration and comments your change made stale.
4. Run `verify.fast`.
5. Commit with explicit paths (`git add <paths>`, never `-A`). Reference the issue if there is one.

On the large path, also tick the plan step and add a line to its progress log.

Stay inside the approved scope. If the plan turns out wrong, record it in the decision log and tell the user before
you go past it.

## 5. Self-verify

- `verify.fast` is green.
- If `browserCheck` is set and an AC is visible in the UI, check it in the running app. Save one screenshot per AC
  under `/tmp/solertia/<slug>/`.
- On the large path, trace each AC to its proof in the plan's Verification section: `AC → file:line`, or
  `browser only`.

## 6. Local review (until no blocking findings; at most 2 rounds)

- **Spawn the reviewer:** `solertia:reviewer`. If that agent type is missing, use general-purpose and open with "Read
  `<this skill's folder>/../../agents/reviewer.md` and follow it exactly."
  - The brief holds paths only: the spec and plan (or `task.md`), the base ref, the slug, and the guard path
    (`<this skill's folder>/scripts/check-acceptance.js`), and the review skill path (`<this skill's folder>/../review/SKILL.md`).
  - Never paste diffs or summaries into it. Its value is that it does not share your context.
- **Large path with UI ACs:** also spawn `solertia:runtime-evaluator` with the spec path and the persona hints from
  the plan.
- **Sort every finding against the spec:**
  - **in scope:** fix it
  - **out of scope:** add it to the plan's follow-ups, or to the PR body on the small path
  - **wrong:** disagree in writing, with a concrete case from the code
- **Re-run on the fixes only.** Give the reviewer the commit range and its earlier report path.
- **After 2 rounds with blocking findings left,** stop and ask the user.

## 7. Open the PR

- Run `verify.fast` green on the final tree. Then run `node <this skill's folder>/scripts/check-acceptance.js <base>`.
- **File the docs in this PR,** never after the merge (large path):
  - **If this PR finishes the work:** `git mv` the plan to `docs.plans/completed/`, set its Status to `done`, set the
    spec to `shipped`, and fix the links that named `active/`.
  - **If it does not:** leave the plan in `active/` as `in progress`, and say in the PR what is left.
- **Push and open the PR.** Push with `git push -u origin <branch>`. Open the PR with
  `gh pr create --body-file <file>`, following the repo's PR template. The body covers:
  - the spec and plan links, and the risk tier
  - verification commands and results, and screenshot paths
  - the acceptance guard output
  - the reviewer's verdict and the findings you rejected, with reasons
  - what was not verified (the full verify tier is CI's job)
  - the ticket link
- Keep it to one concern. Stack larger work with the `gh-stack` skill if it is installed.

## 8. CI and comments (until only the merge is left)

Keep a list of **decisions**: findings you rejected, each with the reason.

### 8a. Watch CI

Run `gh pr checks <n> --watch --fail-fast` in the background. On a failure, read the log
(`gh run view <id> --log-failed`), then fix it on the branch.

### 8b. Collect everything open

```bash
gh api graphql -F owner='{owner}' -F repo='{repo}' -F pr=<n> -f query='
query($owner:String!,$repo:String!,$pr:Int!){repository(owner:$owner,name:$repo){pullRequest(number:$pr){
  reviewThreads(first:100){nodes{id isResolved isOutdated path line
    comments(first:50){nodes{author{login} body url}}}}
  reviews(first:50){nodes{author{login} body state submittedAt url}}
  comments(first:100){nodes{author{login} body createdAt url}}}}}'
```

- Every unresolved review thread needs an answer.
- Every review body and plain PR comment that asks for something, and that you have not answered yet, needs one too.

### 8c. Judge, fix, answer, resolve

For each open item, decide one of these:
- **Real issue:** fix it, whatever its severity.
- **False positive:** prove it with a concrete case from the code.
- **Intended:** a product or design decision the commenter did not know about. Point to its source: the spec, the
  plan, the ticket or the conversation.

Do not accept a finding just because it was written down. Do not reject one just because it is extra work. If you
cannot tell whether something was intended, ask the user that one question and keep working on the rest.

Then, in this order:
1. Run `verify.fast`, commit and push. Use normal commits, never a force push, so comments stay on their lines.
2. Answer every item in plain English.
   - **Fixed:** `Fixed in <short sha>: <what changed>.`
   - **Rejected:** the reason, in one or two sentences.

   Reply to a thread:
   ```bash
   gh api graphql -f id='<thread id>' -F 'body=@<file>' -f query='mutation($id:ID!,$body:String!){addPullRequestReviewThreadReply(input:{pullRequestReviewThreadId:$id,body:$body}){comment{url}}}'
   ```
   A review body or plain comment cannot be resolved, only answered: `gh pr comment <n> --body-file <file>`.
3. Resolve the thread:
   ```bash
   gh api graphql -f id='<thread id>' -f query='mutation($id:ID!){resolveReviewThread(input:{threadId:$id}){thread{isResolved}}}'
   ```
   Exception: a thread from a human that you rejected keeps your answer but stays open, so the person can reply.
4. Add every rejected finding to the decisions list.

### 8d. Done

- **Done when:**
  - CI is green
  - the only unresolved threads are human threads you answered and left open
- **Otherwise,** go back to 8a.
- **If the same item comes back after three passes,** stop and ask the user.
- **To keep watching after this session ends,** tell the user they can type `/steward`, if their Claude Code has it.

## 9. Report

- the PR link and the path you took
- what was fixed, and what was rejected and why
- which human threads are waiting for an answer
- that the PR is open for the user to merge

**When the same mistake or comment comes up twice,** propose a harness fix to the user: a lint, a hook, a test, a line
in `AGENTS.md`, or a manifest entry. It goes in its own PR, never inside this one.
