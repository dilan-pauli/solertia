#!/usr/bin/env node
// solertia: PreToolUse (Bash). plugin.json has no permissions field, so this is the control: no push to the
// main branch, no force push, no `gh pr merge`; and `git commit` waits for the forbidden scan and `onCommit`.

const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { MANIFEST, block, head, loadManifest, onInput, relative, runCommand, violations } = require('./harness');

const at = (words) => new RegExp(`(^|[;&|\\s(])${words.replace(/ /g, '\\s+')}(\\s|$)`);
const PUSH = at('git push');
const COMMIT = at('git commit');
const MERGE = at('gh pr merge');

function git(root, args) {
  try { return execFileSync('git', args, { cwd: root, encoding: 'utf8' }); } catch (e) { return ''; }
}

// Why a push must not run, or null. Only lines that hold the push count: a heredoc PR body or
// `gh pr create --base main` elsewhere in the command is not a push argument.
function pushProblem(command, branch, main) {
  for (const line of command.split('\n').filter((l) => PUSH.test(l))) {
    const words = line.replace(/.*git\s+push/, '').replace(/[;&|].*/, '').trim().split(/\s+/).filter(Boolean);
    if (words.some((w) => /^--force(-with-lease|-if-includes)?(=|$)/.test(w) || /^-[^-]*f/.test(w))) {
      return 'force push is not allowed. Push new commits instead.';
    }
    const positional = words.filter((w) => !w.startsWith('-'));
    const refs = positional.slice(1);
    if (refs.some((r) => r.startsWith('+'))) return 'force push is not allowed. Push new commits instead.';
    const toMain = new RegExp(`^([^:]*:)?(refs/heads/)?${main.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`);
    if (refs.some((r) => toMain.test(r))) return `pushing to ${main} is not allowed. Push a feature branch and open a PR; the owner merges.`;
    if (branch === main && refs.length === 0) return `you are on ${main}. Create a feature branch first (git switch -c feat/<slug>).`;
  }
  return null;
}

// Edits made through Bash skip the PostToolUse scan, so the whole change is scanned again before a commit.
function changeViolations(root, manifest) {
  const found = [];
  const untracked = git(root, ['ls-files', '--others', '--exclude-standard']).split('\n').filter(Boolean);
  const added = {};
  let file = null;
  let header = false;
  // Fixed prefixes and no external diff whatever the user's git config says; '+++' names a file only in a header,
  // since an added line can start with '++' too.
  const diff = git(root, ['-c', 'diff.noprefix=false', '-c', 'core.quotePath=false', 'diff', '-U0', '--no-color',
    '--no-ext-diff', '--src-prefix=a/', '--dst-prefix=b/', 'HEAD']);
  for (const line of diff.split('\n')) {
    if (line.startsWith('diff --git ')) header = true;
    else if (line.startsWith('@@')) header = false;
    else if (header && line.startsWith('+++ ')) file = line === '+++ /dev/null' ? null : line.slice(6);
    else if (!header && file && line.startsWith('+')) (added[file] = added[file] || []).push(line.slice(1));
  }
  for (const rel of untracked) {
    try { added[rel] = [fs.readFileSync(path.join(root, rel), 'utf8')]; } catch (e) {}
  }
  for (const [rel, lines] of Object.entries(added)) {
    const abs = path.join(root, rel);
    for (const v of violations(manifest, relative(root, abs), abs, lines.join('\n'))) found.push(`${rel}: ${v}`);
  }
  return found;
}

onInput((input) => {
  const command = (input.tool_input && input.tool_input.command) || '';
  const push = PUSH.test(command);
  const commit = COMMIT.test(command);
  const merge = MERGE.test(command);
  if (!push && !commit && !merge) return;
  const loaded = loadManifest(input.cwd);
  if (!loaded) return;
  if (loaded.errors) block(`Blocked until ${MANIFEST} is fixed:\n - ${loaded.errors.join('\n - ')}`);
  const { root, manifest } = loaded;

  if (merge) block('Blocked: the owner merges pull requests. Tell the user the PR is ready.');
  if (push) {
    const branch = git(root, ['rev-parse', '--abbrev-ref', 'HEAD']).trim();
    const problem = pushProblem(command, branch, manifest.mainBranch || 'main');
    if (problem) block(`Push blocked: ${problem}`);
  }
  if (commit) {
    const found = changeViolations(root, manifest);
    if (found.length) block(`Commit blocked: rule violations in the change:\n - ${found.join('\n - ')}`);
    for (const cmd of manifest.onCommit || []) {
      const res = runCommand(cmd, root);
      if (!res.ok) block(`Commit blocked: \`${cmd}\` failed:\n${head(res.output, 40)}`);
    }
  }
});
