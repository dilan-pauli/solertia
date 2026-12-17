#!/usr/bin/env node
// solertia: acceptance guard. Reports changes that could weaken the acceptance oracle against a base ref:
//   - deleted scenario or test files
//   - removed or edited scenario lines (comments and blank lines ignored)
//   - removed or edited assertion lines in existing tests (matched per line)
//   - newly added skip markers
// Adding scenarios and tests is always fine. Paths and patterns come from harness.json `acceptance`.
//
//   node check-acceptance.js [base-ref]     (run from inside the repo)
//
// Report-only, always exits 0: the writer lists the findings in the PR and the owner judges them.

const { execFileSync } = require('child_process');
const { loadManifest, matches } = require('../../../hooks/harness');

const git = (args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });

// [{ file, removed: [lines], added: [lines] }] from a -U0 diff.
function parseDiff(text) {
  const files = [];
  let cur = null;
  for (const line of text.split('\n')) {
    if (line.startsWith('diff --git ')) files.push(cur = { file: line.replace(/^diff --git a\/.* b\//, ''), removed: [], added: [] });
    else if (!cur || line.startsWith('+++ ') || line.startsWith('--- ')) continue;
    else if (line.startsWith('-')) cur.removed.push(line.slice(1));
    else if (line.startsWith('+')) cur.added.push(line.slice(1));
  }
  return files;
}

function findings(acc, from) {
  const scenarios = acc.scenarios || [];
  const tests = acc.tests || [];
  const assertion = acc.assertion && new RegExp(acc.assertion);
  const skip = acc.skip && new RegExp(acc.skip);
  const is = (file, globs) => matches(file, file, globs);
  const out = [];

  for (const file of git(['diff', '--name-only', '--no-renames', '--diff-filter=D', from]).split('\n').filter(Boolean)) {
    if (is(file, scenarios) || is(file, tests)) out.push(`deleted: ${file}`);
  }
  for (const d of parseDiff(git(['diff', '-U0', '--no-renames', '--no-color', '--diff-filter=M', from]))) {
    if (is(d.file, scenarios)) {
      for (const l of d.removed) if (!/^\s*(#|$)/.test(l)) out.push(`scenario removed/edited: ${d.file}: ${l}`);
    } else if (assertion && is(d.file, tests)) {
      for (const l of d.removed) if (!/^\s*(\/\/|#)/.test(l) && assertion.test(l)) out.push(`assertion removed/edited: ${d.file}: ${l}`);
    }
  }
  if (skip) {
    for (const d of parseDiff(git(['diff', '-U0', '--no-renames', '--no-color', from]))) {
      if (!is(d.file, scenarios) && !is(d.file, tests)) continue;
      for (const l of d.added) if (skip.test(l)) out.push(`skip marker added: ${d.file}: ${l}`);
    }
  }
  return out;
}

const loaded = loadManifest(process.cwd());
if (!loaded || loaded.errors || !loaded.manifest.acceptance) {
  console.log(`acceptance guard: no valid \`acceptance\` in .claude/harness.json${loaded && loaded.errors ? `: ${loaded.errors.join('; ')}` : ''}`);
  process.exit(0);
}
process.chdir(loaded.root);
let base = process.argv[2] || `origin/${loaded.manifest.mainBranch || 'main'}`;
try { git(['rev-parse', '--verify', '-q', base]); } catch (e) { base = loaded.manifest.mainBranch || 'main'; }
// The fork point, so scenarios added on the base after branching do not read as removed.
let from = base;
try { from = git(['merge-base', base, 'HEAD']).trim(); } catch (e) {}

const found = findings(loaded.manifest.acceptance, from);
if (!found.length) {
  console.log(`acceptance guard: no existing scenarios or tests weakened (base ${base})`);
} else {
  console.log(`acceptance guard: ${found.length} change(s) to existing acceptance criteria or tests (base ${base}):`);
  for (const f of found) console.log(`  ${f}`);
  console.log("(reported only: list these under 'Acceptance changes' in the PR)");
}
