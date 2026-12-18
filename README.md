# solertia

A Claude Code plugin that takes a task to a reviewed pull request, the same way in every repo.

It bundles three things:

- **A workflow**, `/solertia:task`. Claude is the only writer from the first line to the PR. It sizes the task, asks you
  to approve the scope and the plan when the task is large, works test-first, gets a clean-context review, opens the PR,
  then fixes CI failures and answers comments until only your merge is left.
- **Guard hooks** that hold Claude to each repo's rules while it works: no reading secrets, no editing generated files,
  no pushing to main, no merging, lint on every edit, a check before every commit.
- **Ponytail mode**, the lazy-senior ruleset: the smallest change that fully solves the task.

The plugin is the same everywhere. What differs per repo (its commands, its secret files, its main branch) lives in one
file in that repo: `.claude/harness.json`.

Linux and macOS only.

## Install

```
/plugin marketplace add dilan-pauli/solertia
```
```
/plugin install solertia@solertia
```

Send them as two separate prompts. Node.js has to be on the PATH of a non-interactive shell. Settings and uninstalling:
[INSTALL.md](INSTALL.md).

## Start using it in a repo

```
/solertia:setup
```

It reads the repo, asks a few questions (verify commands, test framework, browser app or not), and writes:

| File | What it is |
|---|---|
| `.claude/harness.json` | the manifest: this repo's rules and commands |
| `AGENTS.md` (+ `CLAUDE.md` with `@AGENTS.md`) | what the repo is, its commands, golden rules, how work flows, risk tiers |
| `docs/product-specs/_template.md` | spec template: goal, scope, ACs in EARS form |
| `docs/exec-plans/_template.md` | plan template: steps, progress log, decision log |
| `.github/pull_request_template.md` | the PR manifest |
| `scripts/verify.sh` | the single definition of green, in a fast and a full tier |
| `.claude/settings.json` | deny rules, a second layer behind the hooks |

It never overwrites a file you already have. Then:

```
/solertia:task <plain text, an issue number, a ticket URL, or a PR link>
```

## What `harness.json` does

It is a settings file that tells solertia what "good" means in this repo. Two things read it.

**The guard hooks**, on every tool call:

| In `harness.json` | What happens |
|---|---|
| `"protect": { "noRead": [".env", ".env.*"], "allowRead": [".env.example"] }` | Claude tries to read `.env` → blocked |
| `"protect": { "noEdit": { "pnpm-lock.yaml": "use pnpm install" } }` | Claude edits the lockfile → blocked, and told why |
| `"protect": { "immutable": { "db/migrations/*.sql": "add a new migration" } }` | an existing migration can't be edited; a new one can be written |
| `"mainBranch": "main"` | `git push origin main`, a push while on main, any force push, `gh pr merge` → blocked |
| `"onEdit": { "forbidden": [{ "pattern": "console\\.log\\(", "files": ["src/**"], "fix": "use the logger" }] }` | Claude writes `console.log` → told to fix it at once |
| `"onEdit": { "forbidden": [{ "pattern": "XXX", "comments": true, "fix": "link an issue" }] }` | the rule scans comment lines only |
| `"onEdit": { "commentDefaults": false }` | turns off the default comment rules: by default, a new comment saying "never" or "must", a session note (`for now`, `per review`), a `TODO` with no issue link, or commented-out code → told to fix it; any other new comment → Claude is reminded to keep it only for an external quirk or a non-obvious why |
| `"onEdit": { "lint": { "command": "eslint {file}", "files": ["src/**/*.ts"] } }` | each edited file is linted |
| `"onStop": { "command": "pnpm typecheck", "files": ["**/*.ts"] }` | Claude can't end its turn while the typecheck fails |
| `"onCommit": ["pnpm lint", "pnpm typecheck"]` | `git commit` waits for these, and for the forbidden scan over the whole change |

**`/solertia:task`**, when it needs to know how the repo works:

| In `harness.json` | What the workflow does with it |
|---|---|
| `"init": "scripts/init.sh"` | baseline check before it starts |
| `"verify": { "fast": "scripts/verify.sh", "full": "scripts/verify.sh full" }` | runs `fast` after every step; `full` is CI's job |
| `"docs": { "specs": "...", "plans": "...", "glossary": "...", "rules": "..." }` | where specs and plans go, what the reviewer checks against |
| `"acceptance": { "red": "...", "scenarios": [...], "tests": [...], "assertion": "...", "skip": "..." }` | proves new acceptance tests fail first; the acceptance guard watches these files |
| `"browserCheck": { "appUrl": "...", "personas": "..." }` | how the runtime evaluator finds the app and signs in |

Every key is optional: a missing key turns that check off. The one exception is the default comment rules, which stay on until `commentDefaults` is `false`. A repo with no `harness.json` gets nothing from the hooks.
A wrong one blocks with a message naming the bad key, and `.claude/harness.json` itself stays editable so you can fix
it. Changes take effect on the next tool call: the hooks read the file fresh each time.

Paths are globs. A pattern without a `/` matches the file name anywhere, as in `.gitignore`. Regexes are JavaScript.
`{file}` and `{slug}` are filled in, shell-quoted. The full shape is `SHAPE` in [hooks/harness.js](hooks/harness.js),
and a complete real example is in [docs/design.md](docs/design.md#the-manifest-claudeharnessjson).

**Only enable the plugin in repos you trust.** The `onEdit`, `onStop` and `onCommit` commands run whatever the repo's
`harness.json` says.

## The workflow

```
task ─▶ size it ─▶ go (you) ─▶ [large: spec + failing tests ═▶ you approve ─▶ plan ═▶ you approve]
                                           │
                                           ▼
                     implement test-first, verify after each step, commit
                                           │
                                           ▼
                      local review: clean-context reviewer (≤ 2 rounds)
                                           │
                                           ▼
                  PR ─▶ CI and every comment: fix, answer, resolve ─▶ merge (you)
```

- **Small or large.** The large path applies when three or more of these hold: 3+ files, 4+ ACs, crosses a domain
  boundary, changes a schema or public contract, touches auth, permissions or personal data. You can switch paths at
  the first "go".
- **One writer.** Only the main session edits the task's files. Subagents search, review or evaluate.
- **Writing and grading are separate.** The `reviewer` agent sees the diff and the spec, never the writer's reasoning.
  The acceptance guard reports any existing test that was deleted, edited, weakened or skipped.
- **You own intent and merges.** Claude never merges.
- **When the same mistake happens twice,** fix the harness (a lint, hook, test, manifest entry or `AGENTS.md` line) in
  its own PR. `/solertia:retro` finds those from a finished session's transcript.

## Commands

| Command | What it does |
|---|---|
| `/solertia:task` | task to reviewed PR (only when you call it) |
| `/solertia:setup` | add the harness to a repo (only when you call it) |
| `/solertia:retro` | retrospective on a finished task run, proposing harness edits (only when you call it) |
| `/solertia:review` | quality review of a diff |
| `/solertia:review-agent-pr` | evidence brief on someone else's or an agent's PR, for you to decide on |
| `/solertia:audit` | the same review for the whole repo, ranked |
| `/solertia:debt` | list every `shortcut:` comment as a debt ledger |
| `/solertia:ponytail [lite\|full\|ultra\|off]` | ponytail mode and its level |
| `/solertia:help` | quick reference |

Agents: `solertia:reviewer`, `solertia:runtime-evaluator`, `solertia:pipeline-reviewer`.

## Repo layout

| Path | What |
|---|---|
| `hooks/harness.js` | shared engine for the guard hooks: finds and validates the manifest, matches paths, runs commands |
| `hooks/guard-files.js`, `guard-git.js`, `check-edit.js`, `check-stop.js` | the four guard hooks |
| `hooks/claude-hooks.json` | which hook runs on which event |
| `hooks/ponytail-*.js` | ponytail mode and its statusline |
| `skills/<name>/SKILL.md` | one folder per command; `task/scripts/` holds the acceptance guard, `retro/scripts/` the digest, `setup/templates/` the scaffold |
| `agents/` | the three agents |
| `docs/design.md` | why it is built this way |

## Development

```bash
npm test
node scripts/check-rule-copies.js
node scripts/check-versions.js
```

See [.github/CONTRIBUTING.md](.github/CONTRIBUTING.md). MIT licence.
