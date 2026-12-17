#!/usr/bin/env node
// solertia: Stop. Runs harness.json `onStop` (a typecheck, say) when a file it covers changed.

const { execFileSync } = require('child_process');
const path = require('path');
const { MANIFEST, block, head, loadManifest, matches, onInput, runCommand } = require('./harness');

function git(root, args) {
  try { return execFileSync('git', args, { cwd: root, encoding: 'utf8' }).split('\n').filter(Boolean); } catch (e) { return []; }
}

onInput((input) => {
  // Already continuing because of an earlier Stop block: don't loop forever.
  if (input.stop_hook_active) return;
  const loaded = loadManifest(input.cwd);
  if (!loaded) return;
  if (loaded.errors) block(`${MANIFEST} is invalid:\n - ${loaded.errors.join('\n - ')}`);
  const stop = loaded.manifest.onStop;
  if (!stop) return;
  const changed = [...git(loaded.root, ['diff', '--name-only', 'HEAD']), ...git(loaded.root, ['ls-files', '--others', '--exclude-standard'])]
    .filter((rel) => matches(rel, path.join(loaded.root, rel), stop.files || ['**']));
  if (!changed.length) return;
  const res = runCommand(stop.command, loaded.root);
  if (!res.ok) block(`\`${stop.command}\` failed. Fix it before finishing:\n${head(res.output, 60)}`);
});
