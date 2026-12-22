# Design: one harness for every project

Status: approved    Branch: docs/harness-design

## Goal

Turn this repo into the one plugin every project installs to get a task-to-PR workflow. It merges two things:

- **solertia (ponytail):** the lazy-senior ruleset, `ponytail-task-to-pr` with its review loop on GitHub, and the review,
  audit and debt skills.
- **The ride-signup harness:** the one-writer `/feature` loop with spec, plan and merge gates, failing acceptance tests
  first, clean-context `reviewer` and `runtime-evaluator` agents, guard hooks, the acceptance guard and `/pipeline-retro`.

A new project gets the workflow by installing the plugin and running one init skill. ride-signup proves the design by
moving onto the plugin and deleting its own copies.

## Decisions

| Question | Decision | Why |
|---|---|---|
| Where review happens | First local, then GitHub. A clean-context reviewer runs locally until no blocking findings remain, then the PR opens. Comments from humans and CI are handled on GitHub with task-to-pr's loop: fix, answer, resolve. | Local rounds are cheap and private. GitHub keeps the human conversation and the CI loop. |
| How much ceremony | One workflow with two paths. The spec threshold picks small or large. The user confirms the choice at the first "go". | One command to learn. The threshold already exists in ride-signup's spec template. |
| Name | Rename the plugin to `solertia`. Ponytail mode stays as a skill inside it. | The workflow is now the main feature, and the mode is one part of it. |
| Project checks | Generic node hooks ship in the plugin and read commands and patterns from a manifest in each repo. A repo without a manifest gets nothing from them. | Updates reach every repo. Projects own only data, not scripts that drift. |

## Three layers

**Plugin** (versioned, installed once, generic):
- skills: `ponytail` (mode), `task` (the workflow), `review`, `audit`, `debt`, `help`, `retro`, `setup`. Claude Code
  namespaces plugin skills, so the user types `/solertia:task`. A `solertia-` prefix would read `/solertia:solertia-task`.
  `setup`, not `init`, so it never collides with the built-in `/init`.
- agents: `reviewer`, `runtime-evaluator`, `pipeline-reviewer`
- hooks: the existing ponytail hooks, plus the guard hooks below
- scripts: `skills/task/scripts/check-acceptance.js` and `skills/retro/scripts/digest.py`, next to the skills that run them

**Project contract** (each repo provides it, and the plugin only reads it): `.claude/harness.json`, plus the files it
points to. The plugin never hardcodes a path such as `apps/core-engine`.

**Scaffold** (copied once by `/solertia:setup`, then owned by the project):
- `AGENTS.md` skeleton
- spec, exec-plan and PR templates
- `scripts/verify.sh` stub
- the `.claude/settings.json` deny list

These stay in the repo because the repo is the system of record. Each project edits them freely.

**Stays in ride-signup**:
- Prisma and migrations, Auth0, `infra/`
- HITL personas and fixtures
- the docs-journey gate and the What's new changelog
- `select-tests.mjs`, `worktree-env.sh` and `verify.sh` itself
- `/prod-restore` and `.claude/rules/`

## The manifest: `.claude/harness.json`

Every key is optional. A missing key turns that check off. ride-signup's values are the worked example:

```json
{
  "mainBranch": "main",
  "init": "scripts/init.sh",
  "verify": { "fast": "scripts/verify.sh", "full": "scripts/verify.sh full" },
  "docs": {
    "specs": "docs/product-specs",
    "plans": "docs/exec-plans",
    "glossary": "docs/ubiquitous-language.md",
    "rules": "docs/design-docs/core-beliefs.md"
  },
  "acceptance": {
    "red": "pnpm --filter core-engine exec cucumber-js --tags @{slug}",
    "scenarios": ["apps/*/features/*.feature"],
    "tests": ["apps/*/features/*.steps.ts", "apps/**/*.test.ts", "apps/**/*.test.tsx", "apps/*/e2e/*.e2e.ts", "apps/*/e2e/support/*.ts"],
    "assertion": "expectTrue\\(|expect\\(|\\.(toBe|toEqual|toStrictEqual|toMatch|toThrow|toContain|toHave|toBeCalled|toBeNull|toBeDefined|toBeUndefined|toBeTruthy|toBeFalsy|resolves|rejects)[A-Za-z]*\\(?|getByRole\\([^)]*name:|assert[A-Za-z.]*\\(",
    "skip": "@(skip|wip|manual|ignore)(\\s|$)|\\.(skip|only|todo)\\(|return\\s+[\"']pending[\"']"
  },
  "onEdit": {
    "lint": { "command": "pnpm --filter core-engine exec eslint {file}", "files": ["apps/core-engine/**/*.{ts,tsx}"] },
    "forbidden": [
      { "pattern": "console\\.(log|error|warn)\\(", "files": ["apps/core-engine/src/**/*.{ts,tsx}"], "except": ["**/logger.ts"],
        "fix": "import { logger } from '@/platform/service/logger' (golden rule 3)" },
      { "pattern": "(:\\s*any\\b|\\bas any\\b|<any>|any\\[\\])", "files": ["apps/core-engine/src/**/*.{ts,tsx}"],
        "except": ["**/*.test.{ts,tsx}", "**/*.spec.{ts,tsx}"],
        "fix": "use an explicit interface or Prisma.ModelGetPayload (golden rule 4)" }
    ]
  },
  "onStop": { "command": "pnpm --filter core-engine typecheck", "files": ["**/*.{ts,tsx}"] },
  "onCommit": ["pnpm --filter core-engine lint", "pnpm --filter core-engine typecheck"],
  "protect": {
    "noRead": [".env", ".env.*"],
    "allowRead": [".env.example"],
    "noEdit": { "pnpm-lock.yaml": "generated: use pnpm install", "devenv.lock": "generated: use devenv update",
                ".envrc": "managed by the user", "infra/flake.lock": "generated: nix flake update in its own PR" },
    "immutable": { "apps/core-engine/prisma/migrations/*/migration.sql": "applied migrations are history: add a new one" }
  },
  "browserCheck": { "appUrl": "scripts/worktree-env.sh show", "personas": "docs/hitl/README.md" }
}
```

Rules for the manifest:
- Patterns are globs matched with `path.matchesGlob` (Node 22). Regexes are JavaScript.
- `forbidden` scans only the text just written, minus comment-only lines, as `forbidden-patterns.sh` does. A rule with
  `"comments": true` scans only the comment-only lines instead. Default comment rules (warning words, session notes,
  an unlinked `TODO`/`FIXME`, commented-out code) apply to every file except prose; a line with a link, an issue ID
  or `shortcut:` passes. Any other comment line an edit adds gets a non-blocking reminder of the rule
  (`additionalContext`). `"commentDefaults": false` turns both off.
- `{file}` and `{slug}` are the only placeholders.
- Commands run from the session's working tree, not `CLAUDE_PROJECT_DIR`. That is the `session-root` rule from
  ride-signup, so worktrees are judged against their own branch.
- The hooks validate the manifest with `SHAPE` in `hooks/harness.js`, a small validator with no dependency. A wrong
  manifest blocks with a message that says which key is wrong, and it never silently turns a check off. The file tools
  stay open for `.claude/harness.json` itself, so the fix is always one edit away.
- The manifest is found by walking up to the nearest `.claude/harness.json`, stopping at the repo root (`.git`). File
  hooks start from the edited file, so a file is judged by its own repo or worktree, whatever the session's cwd; the git
  guard starts from the cwd. With no file in the working tree, the committed one is used (`HEAD`, then `origin/HEAD`):
  deleting the manifest, or a branch cut before it existed, does not switch the guards off.

## The workflow: `/solertia:task`

This one skill replaces `ponytail-task-to-pr` and ride-signup's `/feature`. Only the user can start it
(`disable-model-invocation`), because it pushes and posts on GitHub.

The model is ride-signup's: one writer per feature. The main session writes everything. Subagents only search, review or
evaluate.

### 0. Take the task and size it

- **Input:** one of these, as in task-to-pr's step 1:
  - an issue
  - a URL or ticket ID
  - plain text
  - a PR link, to continue an open PR
- **Size:** apply the threshold. The large path applies when three or more of these hold:
  - 3+ files
  - 4+ ACs
  - crosses a domain boundary
  - changes a schema or a public contract
  - touches auth, permissions or PII
- **Restate:** the task, the proposed path, and the outward actions: push, open the PR, reply to and resolve comments.
- **Gate 0:** the user gives the go and may change the path. For the large path, this gate is the first half of gate 1.

### 1. Branch and baseline

- Use a worktree if one is already linked or another session is active; otherwise branch from the up-to-date
  `mainBranch` (`feat/<slug>`, `fix/<slug>`).
- Run `init` if the manifest has it. If the baseline is red, report it and stop.

### 2. Spec and failing acceptance tests (large path only, gate 1)

- Interview the user, with a recommended answer for each question. Read `docs.glossary` and the related code
  first, so each question covers only what the repo cannot answer.
- Write the spec in `docs.specs/<slug>.md` from the template. ACs use EARS form, and each AC links to its test.
- Write the acceptance tests in the project's framework. Prove they fail with `acceptance.red`.
- Stop for approval. After approval the scenario text is frozen, and the acceptance guard reports any change to it.

### 3. Plan (large path only, gate 2)

- Write `docs.plans/active/<slug>.md`: the approach, steps mapped to ACs, the risk tier, which ACs need a browser
  check, and a decision log.
- Stop for approval.

The small path skips steps 2 and 3. It writes the restated task and its ACs to `/tmp/solertia/<slug>/task.md`, so the
reviewer has a standard to check against.

### 4. Implement

Work test-first. After each step, run `verify.fast` and commit with explicit paths. The go covers these commits.

On the large path, also tick the plan step and add a line to its progress log. If the plan turns out wrong, record that
in the decision log and tell the user before going past the approved scope.

### 5. Self-verify

- `verify.fast` is green.
- If `browserCheck` is set and there are UI ACs, check each one in the running app and save a screenshot under
  `/tmp/solertia/<slug>/`.

### 6. Local review (rounds until no blocking findings, maximum 2)

- Spawn `solertia:reviewer` with paths only: the spec and plan (or `task.md`), the base ref and the review skill. Never paste diffs or
  summaries into the brief.
- On the large path with UI ACs, also spawn `solertia:runtime-evaluator`.
- Sort every finding against the spec:
  - fix it if it is in scope
  - add it to the plan's follow-ups if it is out of scope
  - answer it in writing if it is wrong
- Re-run the review on the fix range only.
- After 2 rounds, stop for the user.

### 7. Open the PR

- Run `verify.fast` again and the acceptance guard.
- Fill in the PR template: links, risk tier, verification results, the guard's output, what was not verified, and the
  reviewer's final verdict.
- File the plan in this PR: in `completed/` with the spec `shipped` if this PR finishes the work, otherwise in `active/`.
- Push the branch and open the PR with `gh pr create`.

### 8. GitHub loop (task-to-pr steps 4b and 4c, without the review agent)

- Watch CI in the background (`gh pr checks --watch`).
- Collect every unresolved thread and every comment from humans and tools.
- Judge each item as a real issue, a false positive or intended. Then fix it, answer it and resolve it.
- A human thread you rejected stays open, with your answer.
- Done when CI is green and the only open threads are answered human threads.
- Never merge. The user merges.

**Changing the harness itself.** When the same mistake happens twice, propose a lint, hook, test or doc line as its own
PR. It never goes inside the feature PR.

## Agents

Plugin agents load as `solertia:<file name>`. Plugin agents ignore the `hooks`, `mcpServers` and `permissionMode`
frontmatter fields (Claude Code subagent docs), and none of these three agents need them.

| Agent | Source | What changes |
|---|---|---|
| `reviewer` | ride-signup `reviewer` + `ponytail-review` | Keeps its checks: AC coverage traced to `file:line`, test integrity (runs the guard), scope against "Must not change" and the decision log. Golden rules come from `AGENTS.md` and `docs.rules`, not a hardcoded list. Adds the `review` skill's order (correct, safe, holds under load, tested, fast, lean) by loading that skill, without copying its text. |
| `runtime-evaluator` | ride-signup | The setup steps (app URL, how to become a persona, resetting fixtures) come from `browserCheck`. The general method stays: phone and desktop widths, the console, the network, state persisted across a reload. |
| `pipeline-reviewer` | ride-signup | It reads the memory directory of the project being reviewed, not a hardcoded ride-signup path. |

The SubagentStart hook injects the ponytail ruleset into all three. That is wanted for `reviewer`. Projects can limit it
with `PONYTAIL_SUBAGENT_MATCHER`.

## Guard hooks

Written in node, in the style of the existing hooks: `${CLAUDE_PLUGIN_ROOT}` launcher and `node --test`. Linux and macOS only.
Each hook first finds the manifest. With none in the working tree or in git, it exits 0.

| Hook | Event | Does | Replaces in ride-signup |
|---|---|---|---|
| `guard-files.js` | PreToolUse `Read\|Edit\|Write\|MultiEdit` | `protect`: no reads, no edits, immutable files that already exist | `protect-files.sh` |
| `guard-git.js` | PreToolUse `Bash` | no push to `mainBranch`, no force push, no `gh pr merge`; on `git commit`, runs the forbidden scan on the change against `HEAD` (untracked files included) and `onCommit` | `pre-push-gate.sh`, `pre-commit-gate.sh`, deny rules |
| `check-edit.js` | PostToolUse `Edit\|Write\|MultiEdit` | `onEdit.forbidden` on the text just written, then `onEdit.lint`, then a reminder for each comment line added | `forbidden-patterns.sh`, `lint-edited.sh` |
| `check-stop.js` | Stop | `onStop` when files matching it changed | `typecheck-gate.sh` |

The `plugin.json` manifest reference has no permissions field. Whether a `settings.json` at the plugin root accepts
`permissions` is not verified. The design does not depend on it: `guard-git.js` does what ride-signup's `deny` rules did,
and `/solertia:setup` writes the same deny list into the project's `.claude/settings.json` as a second layer.

All four are registered in `hooks/claude-hooks.json` with the existing launcher. That way the launcher and no-freeze
tests cover them too. If a guard cannot read its stdin within 1 s, it lets the call through, as the other
hooks do (#443).

Cost: PreToolUse on `Read` and `Bash` starts node on every call in every project. `guard-git.js` checks the command
text before it looks for a manifest. Measured: about 33 ms per call in a repo without a manifest, or
about 60 ms for the file guard, which asks git for a committed manifest. There is no cache.

## Acceptance guard: `skills/task/scripts/check-acceptance.js`

This is a node port of ride-signup's `check-acceptance.sh`, driven by `acceptance.*`. It reports:
- deleted scenario or test files
- removed or edited scenario lines
- removed or edited assertion lines
- added skip markers

Everything is compared against the merge-base. The guard only reports and always exits 0. The reviewer runs it, and its
output goes into the PR. Its fixture test, ported from `test-check-acceptance.sh`, is in `tests/harness.test.js`, with the hook tests.

## Retro: `/solertia:retro`

- `digest.py` moves as is. It already reads only `~/.claude/projects` and has no paths specific to one project.
- The skill text loses the ride-signup names. It reviews the `task` skill and the project's manifest, hooks and
  `AGENTS.md`.

## Scaffold: `/solertia:setup`

It asks a few questions (language and test framework, verify commands, main branch, browser app or not), then writes:

- `.claude/harness.json`
- `AGENTS.md`: what this is, commands, architecture pointer, golden rules (empty list), how work flows (points at
  `/solertia:task`), definition of done, risk tiers, never. Plus `CLAUDE.md` holding `@AGENTS.md`.
- `docs/product-specs/_template.md` and `docs/exec-plans/_template.md` (+ `active/`, `completed/`). These are the
  ride-signup templates with the domain examples removed.
- `.github/pull_request_template.md`
- `scripts/verify.sh`: the `run <name> <cmd>` stub with per-step logs and fast and full tiers, with the project's
  commands filled in
- `.claude/settings.json`: deny rules (no force push, no `gh pr merge`, no `.env` reads)

It never overwrites an existing file. It lists the files it skipped.

## Rename

- `plugin.json`, `marketplace.json` and `package.json`: name, description and author. Both version files keep one version,
  because `check-versions.js` requires it. Bump to 6.0.0.
- Skills drop the prefix: `ponytail-review` → `review`, and so on. `ponytail` (the mode) keeps its name.
  `ponytail-task-to-pr` is replaced by `task`.
- `INSTALL.md`, `CONTRIBUTING.md`, `scripts/uninstall.js` and the tests that hold the names.
- `LICENSE` keeps Dietrich Gebert's copyright line. MIT requires it. Add the user's line under it.
- The mode's state paths (`~/.claude/.ponytail-active`, `~/.config/ponytail/`) and the `PONYTAIL_*` variables keep their
  names, so existing installs keep their settings.
- `check-rule-copies.js` is not affected as long as `CLAUDE.md` and `skills/ponytail/SKILL.md` keep the invariants.
- Anyone who installed `ponytail@ponytail` has to reinstall. Merging from `upstream` gets harder after the rename.

## Phases

Phases 1 to 5 ship together in one PR in this repo, at the user's request. Phase 6 is a PR in ride-signup.

1. **This doc.**
2. **Contract and guard hooks:**
   - the validator and the four guard hooks
   - `check-acceptance.js`
   - tests: fixture repos with a manifest, without one, and with an invalid one; the worked example above is
     validated too
3. **Agents and retro:** the three agents, `retro` and `digest.py`.
4. **Workflow:** `task` replaces `ponytail-task-to-pr`, plus the rename.
5. **Scaffold:** `setup` and its templates. A test runs the `verify.sh` template green and red.
6. **ride-signup migration (in that repo, its own tier-3 PR):**
   - add `.claude/harness.json`
   - delete the hooks, agents and skills the plugin now provides
   - point `AGENTS.md` and `HARNESS.md` at `/solertia:task`
   - keep everything listed under "Stays in ride-signup"

   If ride-signup still needs its own copy of a plugin piece, that piece was not generic: fix the plugin.

## Open questions

- **Watching the PR.** Step 8 keeps task-to-pr's loop inside the skill, because it works without `/steward`. The
  skill mentions `/steward` for watching longer than one session. Revisit this if `/steward` turns out to do the same
  job better.
- **The reviewer loading a skill.** The `reviewer` agent has the Skill tool and is told to load `solertia:review`, or to
  read the path the brief gives. The first real run shows which of the two works.
- **`path.matchesGlob`** needs Node 22.5 or later. On 22.24 it prints no warning.
