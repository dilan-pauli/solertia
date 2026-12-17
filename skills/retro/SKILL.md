---
name: retro
description: >
  Retrospective on a finished /solertia:task run and the harness around it.
  Condenses the session transcript and its reviewer and evaluator subagent
  runs into digests, then has an Opus xhigh pipeline-reviewer agent find
  where the loop wasted tokens, drifted from the spec, stalled, needed late
  rework, or where a repeated correction should become a lint, hook, test,
  manifest entry or doc line. Use after a task run, or when the user types
  /solertia:retro.
argument-hint: "[session id or prefix] [--since 2026-11-13T02:00 (UTC)] [focus, e.g. 'review rework']"
disable-model-invocation: true
---

# Retro: review the pipeline from its own history

Arguments: $ARGUMENTS

The harness is only as good as the lessons fed back into it:
- the `task` skill and the solertia agents
- `.claude/harness.json` and the hooks it drives
- "How work flows" in `AGENTS.md`
- the verify script

This skill turns a session's history into a short, ranked list of proposed harness edits. The reviewer only reports:
the user approves, and this session applies. An agent that rewrites its own pipeline without supervision defeats the
gates the pipeline exists for.

The reviewer runs on Opus at xhigh effort and is expensive. Run it once per retro, not per step. Keep this session's
own work small: briefs by path, and never paste digests or reports into prompts.

## Steps

1. **Build the digests.** From the repo root, run:
   `python3 -I <this skill's folder>/scripts/digest.py <session/--since args from $ARGUMENTS>`
   - **What it does:** it reads the session transcript and every `subagents/` transcript under
     `~/.claude/projects/`, and writes `/tmp/pipeline-review/<session8>/` (`INDEX.md`, `main-timeline.md`, `agents/`,
     `briefs/`, `handbacks/`). The last line it prints is the `INDEX.md` path.
   - **With no session argument,** it takes the newest session that holds subagent runs. If this is a fresh session
     started after the run, that pick is an older session, and the script says so on stderr. Tell the user which
     session it picked.
   - **If the pick is wrong,** run `--list` to see all sessions, then pass `--session`. Use this when the user's
     wording ("the login run", "yesterday") does not match the pick.
   - **To narrow the window,** pass `--since <UTC time>`. All digest times are UTC.
   - **If the session has no `task` activity at all,** say there is nothing to review and stop.

2. **Spawn the reviewer.** Use the Agent tool with `subagent_type: "solertia:pipeline-reviewer"`, `model: "opus"`
   and `effort: "xhigh"`. If that type is missing, use `general-purpose` with the same model and effort, and open the
   prompt with: "Read `<this skill's folder>/../../agents/pipeline-reviewer.md` and follow it exactly."

   The prompt is a brief with paths only:
   - the digest directory, and the `REPORT.md` path inside it
   - the session id and the time window
   - the plugin root (`<this skill's folder>/../..`) and the project's memory directory
   - the user's focus, if `$ARGUMENTS` named one
   - a reminder: write the report to that path, and keep the hand-back under 25 lines

   Do not read the digests yourself first. The reviewer does that.

3. **Relay the result.** Give the user the reviewer's verdict, its numbered one-line findings and the `REPORT.md`
   path. Flag any finding marked `single occurrence` or `unverified`.

4. **Let the user choose.** Ask which findings to apply: with AskUserQuestion, or in prose if there are more than
   four.
   - Make each approved edit in the file it names, and keep it minimal.
   - Apply nothing the user did not approve.
   - Commit only if the user asks.
   - An edit to the solertia plugin itself goes to the solertia repo, not to this project.

5. **Close the loop.**
   - Say which files changed, and that the next task run is their test.
   - If the user declined a finding with a reason, offer to save it as a feedback memory, so a later retro does not
     propose it again.
