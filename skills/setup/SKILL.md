---
name: setup
description: >
  Adds the solertia harness to a repo: .claude/harness.json (the manifest the
  guard hooks and /solertia:task read), AGENTS.md, spec and exec-plan
  templates, a PR template, scripts/verify.sh and project deny rules. Asks a
  few questions first and never overwrites an existing file. Run it only when
  the user calls /solertia:setup.
disable-model-invocation: true
---

# Setup: add the harness to this repo

Templates are in this skill's `templates/` folder. The manifest shape is in `docs/design.md` of the solertia repo, in
the section "The manifest". The validator in `<this skill's folder>/../../hooks/harness.js` (`SHAPE`) is the source of
truth.

## 1. Read before asking

Find what the repo already has:
- package scripts, Makefile, `pyproject.toml`, `Cargo.toml`, `go.mod`
- the test, lint and typecheck commands
- CI workflows, the main branch name
- an existing `AGENTS.md`, `CLAUDE.md` or `docs/`
- generated files (lockfiles) and secret files (`.env*`)

## 2. Ask what the repo cannot answer

Use one AskUserQuestion call, with your best guess as the recommended option for each question:
- **Verify commands:** confirm the commands for lint, typecheck, unit tests and acceptance tests in the fast and full
  tiers.
- **Acceptance tests:** which framework, where the files go, and the command that runs one slug's tests (for
  `acceptance.red`).
- **Browser:** does it have a UI to check in a browser? If yes, the app URL, and how to sign in as each role.
- **Forbidden patterns:** which code patterns should block on every edit, if any. Examples: `console.log` outside the
  logger, `any`.

## 3. Write the files

Write each file only if it does not exist yet. List the files you skipped.

| File | From |
|---|---|
| `.claude/harness.json` | the answers. Set `mainBranch`, `init`, `verify`, `docs`, `acceptance`, `onEdit`, `onStop`, `onCommit`, `protect` (lockfiles in `noEdit`, `.env`/`.env.*` in `noRead` with `.env.example` allowed), and `browserCheck` if there is a UI. Leave out any key with no answer. |
| `AGENTS.md` | `templates/AGENTS.md`. Fill in the commands and the architecture. Leave the golden rules for the user, unless they named some. |
| `CLAUDE.md` | the one line `@AGENTS.md`, if neither file exists |
| `docs/product-specs/_template.md` | `templates/product-spec.md` |
| `docs/exec-plans/_template.md` | `templates/exec-plan.md`, plus empty `active/` and `completed/` folders (each with a `.gitkeep`) |
| `.github/pull_request_template.md` | `templates/pull_request_template.md` |
| `scripts/verify.sh` | `templates/verify.sh`. Replace each `__TOKEN__` with the confirmed command, and delete a step's line when there is no command for it. Keep it executable. |
| `.claude/settings.json` | `templates/settings.json`. If the file exists, add only the missing deny rules to it. |

## 4. Check it

- Run `node -e "const h=require('<this skill's folder>/../../hooks/harness.js'); const l=h.loadManifest(process.cwd()); console.log(l && (l.errors || 'manifest ok'))"`.
  It must print `manifest ok`.
- Run `scripts/verify.sh`. If it is red, report it: a red baseline is the user's to fix or accept.
- Commit nothing. Tell the user:
  - which files you wrote, and which you skipped
  - that the guard hooks are active from the next tool call
  - that `/solertia:task` is the way in from now on
