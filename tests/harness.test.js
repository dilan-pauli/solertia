#!/usr/bin/env node
// Guard hooks and acceptance guard, driven by .claude/harness.json in a throwaway git repo.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');
const { validate } = require('../hooks/harness');

const root = path.join(__dirname, '..');
const node = JSON.stringify(process.execPath);

function repo(t, manifest) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'solertia-harness-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 't@example.com');
  git('config', 'user.name', 't');
  git('config', 'commit.gpgsign', 'false');
  if (manifest) {
    fs.mkdirSync(path.join(dir, '.claude'));
    fs.writeFileSync(path.join(dir, '.claude', 'harness.json'), typeof manifest === 'string' ? manifest : JSON.stringify(manifest));
  }
  const write = (rel, text) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), text); };
  return { dir, git, write };
}

function hook(script, input) {
  return spawnSync(process.execPath, [path.join(root, 'hooks', script)], { input: JSON.stringify(input), encoding: 'utf8' });
}

const PROTECT = {
  protect: {
    noRead: ['.env', '.env.*'], allowRead: ['.env.example'],
    noEdit: { 'pnpm-lock.yaml': 'generated: use pnpm install' },
    immutable: { 'db/migrations/*.sql': 'applied migrations are history: add a new one' },
  },
};

test('validate names every wrong key and accepts the documented shape', () => {
  assert.deepEqual(validate({ mainBranch: 'main', onEdit: { forbidden: [{ pattern: 'x', fix: 'y', files: ['a/**'] }] }, protect: PROTECT.protect }), []);
  assert.deepEqual(validate({ mainBrnch: 'main', onStop: {}, onEdit: { forbidden: [{ pattern: '(', fix: 'y' }] }, onCommit: 'lint' }).map((e) => e.replace(/: .*/, '')), [
    'harness.json.mainBrnch is not a known key',
    'harness.json.onStop.command is required',
    'harness.json.onEdit.forbidden[0].pattern is not a valid regex',
    'harness.json.onCommit must be an array',
  ]);
});

test('guard-files does nothing in a repo without a manifest', (t) => {
  const { dir } = repo(t);
  assert.equal(hook('guard-files.js', { tool_name: 'Read', cwd: dir, tool_input: { file_path: path.join(dir, '.env') } }).status, 0);
});

test('guard-files blocks secrets, generated and applied files', (t) => {
  const { dir, write } = repo(t, PROTECT);
  const call = (tool_name, rel) => hook('guard-files.js', { tool_name, cwd: dir, tool_input: { file_path: path.join(dir, rel) } });
  assert.equal(call('Read', 'apps/web/.env.local').status, 2);
  assert.equal(call('Read', '.env').status, 2);
  assert.equal(call('Read', '.env.example').status, 0);
  assert.equal(call('Read', 'pnpm-lock.yaml').status, 0);
  assert.equal(call('Edit', 'pnpm-lock.yaml').status, 2);
  assert.match(call('Edit', 'pnpm-lock.yaml').stderr, /use pnpm install/);
  assert.equal(call('Write', 'db/migrations/002.sql').status, 0, 'a new migration may be written');
  write('db/migrations/001.sql', 'create table x();');
  assert.equal(call('Edit', 'db/migrations/001.sql').status, 2);
  assert.equal(call('Edit', 'src/app.ts').status, 0);
});

test('an invalid manifest blocks file tools except the manifest itself', (t) => {
  const { dir } = repo(t, { protect: { noRead: '.env' } });
  const call = (rel) => hook('guard-files.js', { tool_name: 'Edit', cwd: dir, tool_input: { file_path: path.join(dir, rel) } });
  const res = call('src/app.ts');
  assert.equal(res.status, 2);
  assert.match(res.stderr, /protect\.noRead must be an array/);
  assert.equal(call('.claude/harness.json').status, 0);
});

test('guard-git blocks pushes to main, force pushes and merges, and lets feature pushes through', (t) => {
  const { dir, git } = repo(t, { mainBranch: 'main' });
  git('commit', '-q', '--allow-empty', '-m', 'init');
  const run = (command) => hook('guard-git.js', { cwd: dir, tool_input: { command } }).status;
  assert.equal(run('git push'), 2, 'bare push on main');
  assert.equal(run('ls && git push origin'), 2);
  git('switch', '-q', '-c', 'feat/x');
  assert.equal(run('git push -u origin feat/x'), 0);
  assert.equal(run('git push'), 0);
  assert.equal(run('git push origin main'), 2);
  assert.equal(run('git push origin HEAD:refs/heads/main'), 2);
  assert.equal(run('git push --force origin feat/x'), 2);
  assert.equal(run('git push -fu origin feat/x'), 2);
  assert.equal(run('git push --force-with-lease'), 2);
  assert.equal(run('git push origin +feat/x'), 2);
  assert.equal(run('gh pr merge 3 --squash'), 2);
  assert.equal(run('git push -u origin feat/x && gh pr create --base main --body "push to main later"'), 0);
  assert.equal(run('echo main'), 0);
});

test('guard-files judges a file by the repo that holds it, from any session directory', (t) => {
  const main = repo(t, PROTECT);
  main.git('add', '.');
  main.git('commit', '-q', '-m', 'init');
  const wt = path.join(main.dir, '.claude', 'worktrees', 'w');
  main.git('worktree', 'add', '-q', '-b', 'feat/w', wt);
  const call = (cwd, file, tool_name = 'Edit') => hook('guard-files.js', { tool_name, cwd, tool_input: { file_path: file } }).status;
  assert.equal(call(main.dir, path.join(wt, 'pnpm-lock.yaml')), 2, 'main-checkout session editing a worktree file');
  assert.equal(call(wt, path.join(main.dir, 'pnpm-lock.yaml')), 2, 'worktree session editing a main-checkout file');
  assert.equal(call(os.tmpdir(), path.join(main.dir, '.env'), 'Read'), 2, 'session outside the repo');
});

test('a deleted or missing manifest falls back to the committed one', (t) => {
  const { dir, git } = repo(t, { mainBranch: 'main', ...PROTECT });
  git('add', '.');
  git('commit', '-q', '-m', 'init');
  fs.rmSync(path.join(dir, '.claude', 'harness.json'));
  assert.equal(hook('guard-git.js', { cwd: dir, tool_input: { command: 'git push origin main' } }).status, 2);
  assert.equal(hook('guard-files.js', { tool_name: 'Edit', cwd: dir, tool_input: { file_path: path.join(dir, 'pnpm-lock.yaml') } }).status, 2);
  git('commit', '-q', '-am', 'drop the manifest');
  assert.equal(hook('guard-git.js', { cwd: dir, tool_input: { command: 'git push origin main' } }).status, 0,
    'committed removal with no origin: nothing left to fall back to');
});

test('guard-git checks the whole change and runs onCommit before a commit', (t) => {
  const { dir, git, write } = repo(t, {
    onEdit: { forbidden: [{ pattern: 'console\\.log\\(', files: ['src/**'], fix: 'use the logger' }] },
    onCommit: [`${node} -e "process.exit(require('fs').existsSync('BROKEN') ? 1 : 0)"`],
  });
  write('src/a.js', 'ok();\n');
  git('add', '.');
  git('commit', '-q', '-m', 'init');
  const commit = () => hook('guard-git.js', { cwd: dir, tool_input: { command: 'git commit -am x' } });
  assert.equal(commit().status, 0);
  write('src/a.js', 'ok();\nconsole.log(1);\n');
  assert.match(commit().stderr, /src\/a\.js: .*use the logger/);
  write('src/a.js', 'ok();\n');
  write('src/new.js', 'console.log(2);\n');
  assert.equal(commit().status, 2, 'untracked files are scanned too');
  fs.rmSync(path.join(dir, 'src/new.js'));
  write('src/a.js', 'ok();\n++ x;\nconsole.log(3);\n');
  assert.equal(commit().status, 2, 'an added line starting with ++ is not a file header');
  git('config', 'diff.noprefix', 'true');
  assert.equal(commit().status, 2, 'diff.noprefix does not hide the file');
  git('config', '--unset', 'diff.noprefix');
  write('src/a.js', 'ok();\n');
  write('BROKEN', '');
  assert.match(commit().stderr, /Commit blocked: `.*` failed/);
});

test('check-edit scans only the new text, honours except and comments, then lints', (t) => {
  const { dir, write } = repo(t, {
    onEdit: {
      forbidden: [{ pattern: '\\bany\\b', files: ['src/**/*.ts'], except: ['**/*.test.ts'], fix: 'declare a type' }],
      lint: { command: `${node} -e "process.exit(require('fs').readFileSync(process.argv[1],'utf8').includes('LINT') ? 1 : 0)" {file}`, files: ['src/**'] },
    },
  });
  const edit = (rel, text) => {
    write(rel, text);
    return hook('check-edit.js', { cwd: dir, tool_input: { file_path: path.join(dir, rel), new_string: text } });
  };
  assert.equal(edit('src/a.ts', 'let x: any;').status, 2);
  assert.equal(edit('src/a.test.ts', 'let x: any;').status, 0);
  assert.equal(edit('src/b.ts', '// any is banned').status, 0);
  assert.equal(edit('src/e.ts', '#cache: any = null;').status, 2, 'a private field is code, not a # comment');
  assert.equal(edit('src/f.ts', '# any here is a comment').status, 0);
  assert.equal(edit('lib/c.ts', 'let x: any;').status, 0);
  assert.match(edit('src/d.ts', 'LINT').stderr, /Lint errors in src\/d\.ts/);
  assert.equal(edit('src/it\'s.ts', 'fine').status, 0, 'a quote in the path reaches the linter intact');
});

test('default comment rules block warnings, session notes and commented-out code, and can be turned off', (t) => {
  const on = repo(t, { mainBranch: 'main' });
  const edit = (rel, text, { dir, write } = on) => {
    write(rel, text);
    return hook('check-edit.js', { cwd: dir, tool_input: { file_path: path.join(dir, rel), new_string: text } });
  };
  const warning = edit('src/a.js', '// never call this before init\ninit();');
  assert.equal(warning.status, 2);
  assert.match(warning.stderr, /never call this before init.*change the code/);
  for (const bad of ['/** Must be set first. */', ' * Make sure to close it.', '# added for the login flow', '// TODO: tidy', '// FIXME later', '//   cache.clear();', '// if (x) {']) {
    assert.equal(edit('src/b.js', bad).status, 2, bad);
  }
  for (const ok of [
    '// Safari must get the prefixed name (https://bugs.webkit.org/show_bug.cgi?id=1)',
    '// TODO(#42): drop once the API ships',
    '// FIXME ABC-12',
    '// shortcut: one process only for now, move to a lock when we scale',
    '// 37 is the vendor\'s page size, not ours',
    'const never = mustRun();',
  ]) {
    assert.equal(edit('src/c.js', ok).status, 0, ok);
  }
  assert.equal(edit('docs/a.md', '# You must read this\n* Never skip it').status, 0, 'prose is not code');
  assert.equal(validate({ onEdit: { commentDefaults: 'no' } })[0], 'harness.json.onEdit.commentDefaults must be a boolean');

  const off = repo(t, { onEdit: { commentDefaults: false, forbidden: [{ pattern: 'XXX', comments: true, fix: 'link it' }] } });
  assert.equal(edit('src/d.js', '// never mind', off).status, 0, 'defaults off');
  assert.match(edit('src/d.js', '// XXX here', off).stderr, /XXX here.*link it/, 'repo comment rule');
  assert.equal(edit('src/d.js', 'const XXX = 1;', off).status, 0, 'comment rule skips code');
});

test('check-edit reminds Claude of the comment rule for each comment line it adds', (t) => {
  const on = repo(t, { mainBranch: 'main' });
  const edit = (rel, tool, { dir } = on) => hook('check-edit.js', { cwd: dir, tool_input: { file_path: path.join(dir, rel), ...tool } });
  const context = (res) => (res.stdout ? JSON.parse(res.stdout).hookSpecificOutput.additionalContext : '');

  const res = edit('src/a.js', { old_string: 'load();', new_string: '// load the user\nload();' });
  assert.equal(res.status, 0, 'a reminder, not a block');
  assert.match(context(res), /src\/a\.js:\n {2}\/\/ load the user\n.*minimum/);
  assert.equal(edit('src/a.js', { old_string: '// load the user\nload();', new_string: '// load the user\nload(1);' }).stdout, '', 'a kept comment is not new');
  assert.equal(edit('src/a.js', { old_string: 'x', new_string: '// see https://bugs.example.com/1\nx' }).stdout, '', 'a linked quirk');
  assert.equal(edit('src/a.js', { old_string: 'x', new_string: '/**\n */\nx' }).stdout, '', 'bare delimiters');
  assert.equal(edit('a.md', { content: '# Title\n* point' }).stdout, '', 'prose');
  assert.match(context(edit('src/b.js', { edits: [{ old_string: 'a', new_string: '# why it is 37\na' }] })), /why it is 37/, 'MultiEdit');
  assert.match(context(edit('src/c.py', { content: '# reads the config\nread()' })), /reads the config/, 'Write');

  const off = repo(t, { onEdit: { commentDefaults: false } });
  assert.equal(edit('src/a.js', { new_string: '// load the user' }, off).stdout, '', 'defaults off');
});

test('guard-git blocks a commit that adds a warning comment', (t) => {
  const { dir, git, write } = repo(t, { mainBranch: 'main' });
  write('src/a.js', 'ok();\n');
  git('add', '.');
  git('commit', '-q', '-m', 'init');
  write('src/a.js', 'ok();\n// remember to call ok first\n');
  assert.match(hook('guard-git.js', { cwd: dir, tool_input: { command: 'git commit -am x' } }).stderr, /src\/a\.js: comment/);
});

test('check-stop runs onStop only when a covered file changed, and never twice in a row', (t) => {
  const { dir, git, write } = repo(t, { onStop: { command: `${node} -e "process.exit(1)"`, files: ['**/*.ts'] } });
  write('a.md', 'x');
  git('add', '.');
  git('commit', '-q', '-m', 'init');
  assert.equal(hook('check-stop.js', { cwd: dir }).status, 0);
  write('src/a.ts', 'x');
  assert.equal(hook('check-stop.js', { cwd: dir }).status, 2);
  assert.equal(hook('check-stop.js', { cwd: dir, stop_hook_active: true }).status, 0);
});

test('acceptance guard reports weakened scenarios and tests, not additions', (t) => {
  const { dir, git, write } = repo(t, {
    acceptance: {
      scenarios: ['features/*.feature'], tests: ['src/**/*.test.js'],
      assertion: 'expect\\(', skip: '@skip(\\s|$)|\\.(skip|only)\\(',
    },
  });
  write('features/a.feature', 'Feature: a\n  Scenario: one\n    Then it works\n');
  write('features/b.feature', 'Feature: b\n');
  write('src/a.test.js', "test('a', () => {\n  expect(1).toBe(1);\n});\n");
  git('add', '.');
  git('commit', '-q', '-m', 'init');
  git('switch', '-q', '-c', 'feat/x');
  const guard = () => execFileSync(process.execPath, [path.join(root, 'skills/task/scripts/check-acceptance.js'), 'main'], { cwd: dir, encoding: 'utf8' });

  write('features/a.feature', 'Feature: a\n  # note\n  Scenario: one\n    Then it works\n  Scenario: two\n    Then more\n');
  write('src/a.test.js', "test('a', () => {\n  expect(1).toBe(1);\n  expect(2).toBe(2);\n});\n");
  assert.match(guard(), /no existing scenarios or tests weakened/);

  write('features/a.feature', 'Feature: a\n  @skip\n  Scenario: one\n    Then it mostly works\n');
  write('src/a.test.js', "test.only('a', () => {\n  expect(1).toBeTruthy();\n});\n");
  fs.rmSync(path.join(dir, 'features/b.feature'));
  const out = guard();
  assert.match(out, /deleted: features\/b\.feature/);
  assert.match(out, /scenario removed\/edited: features\/a\.feature:     Then it works/);
  assert.match(out, /assertion removed\/edited: src\/a\.test\.js:   expect\(1\)\.toBe\(1\);/);
  assert.match(out, /skip marker added: features\/a\.feature:   @skip/);
  assert.match(out, /skip marker added: src\/a\.test\.js: test\.only/);
});

test('the worked-example manifest in docs/design.md passes the validator', () => {
  const doc = fs.readFileSync(path.join(root, 'docs', 'design.md'), 'utf8');
  const example = doc.match(/## The manifest[\s\S]*?```json\n([\s\S]*?)```/)[1];
  assert.deepEqual(validate(JSON.parse(example)), []);
});

test('the verify.sh template goes green or red on its steps', (t) => {
  const { dir, git } = repo(t);
  git('commit', '-q', '--allow-empty', '-m', 'init');
  const template = fs.readFileSync(path.join(root, 'skills/setup/templates/verify.sh'), 'utf8');
  const run = (unit) => {
    fs.writeFileSync(path.join(dir, 'verify.sh'), template.replace(/__UNIT__/g, unit).replace(/__[A-Z]+__/g, 'true'));
    return spawnSync('bash', ['verify.sh'], { cwd: dir, encoding: 'utf8', env: { ...process.env, VERIFY_LOG_DIR: path.join(dir, 'logs') } });
  };
  const green = run('true');
  assert.equal(green.status, 0, green.stdout);
  assert.match(green.stdout, /VERIFY \(fast\): GREEN/);
  const red = run('false');
  assert.equal(red.status, 1);
  assert.match(red.stdout, /FAIL  unit[\s\S]*failed: unit/);
});
