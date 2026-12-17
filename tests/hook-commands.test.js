#!/usr/bin/env node
// The hook commands in hooks/claude-hooks.json: they launch scripts that ship, never interpolate the plugin
// root into shell text (#824), and never hang on an open stdin (#443).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFileSync, execSync } = require('child_process');

const root = path.join(__dirname, '..');
const HOOKS_JSON = 'hooks/claude-hooks.json';
// Pull the hooks/<script> a command launches, so we can check it exists.
const HOOK_SCRIPT = /hooks\/([\w.-]+\.(?:js|mjs|cjs|sh))/;
// #824: a plugin-root placeholder textually interpolated into shell command
// text is unsafe — the host substitutes it before the shell parses the
// command, so a hostile install path can break out of the quoting.
const PLUGIN_ROOT_PLACEHOLDER = /\$\{(?:CLAUDE_)?PLUGIN_ROOT\}/;

test('mode flags accept up to 64 bytes and replace a symlink without changing its target', (t) => {
  const { readModeFlag, writeModeFlag } = require('../hooks/ponytail-config');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ponytail-mode-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const flag = path.join(dir, '.ponytail-active');
  fs.writeFileSync(flag, 'lite'.padEnd(64));
  assert.equal(readModeFlag(flag), 'lite');
  fs.appendFileSync(flag, ' ');
  assert.equal(readModeFlag(flag), null);

  const target = path.join(dir, 'other-file');
  fs.unlinkSync(flag);
  fs.writeFileSync(target, 'ultra\n');
  try { fs.symlinkSync(target, flag, 'file'); }
  catch (error) {
    throw error;
  }
  assert.equal(readModeFlag(flag), null);
  writeModeFlag(flag, 'full');
  assert.equal(fs.readFileSync(target, 'utf8'), 'ultra\n');
  assert.ok(fs.lstatSync(flag).isFile());
  assert.equal(readModeFlag(flag), 'full');
});

test('a level switch while opening the flag still yields the selected mode', (t) => {
  const { readModeFlag, writeModeFlag } = require('../hooks/ponytail-config');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ponytail-switch-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, '.ponytail-active');
  writeModeFlag(file, 'lite');
  const open = fs.openSync;
  t.mock.method(fs, 'openSync', (...args) => {
    if (args[0] === file) writeModeFlag(file, 'ultra');
    return open(...args);
  });
  assert.equal(readModeFlag(file), 'ultra');
});

// Read inside each case so a missing/malformed file fails as a clean assertion,
// not a load-time crash.
function commandHooks() {
  const config = JSON.parse(fs.readFileSync(path.join(root, HOOKS_JSON), 'utf8'));
  return Object.values(config.hooks)
    .flat()
    .flatMap((entry) => entry.hooks);
}

test('hook commands run node directly, with no shell wrapper waiting on it', () => {
  const commands = commandHooks().map((h) => h.command).filter(Boolean);
  assert.ok(commands.length > 0, 'expected at least one shared command entry');
  for (const cmd of commands) {
    assert.match(cmd, /^node\s+/, `command must invoke node directly: ${cmd}`);
    assert.doesNotMatch(cmd, /;\s*exit 0$/, `command must not leave a shell wrapper waiting on node: ${cmd}`);
  }
});

test('every hook command points at a script that ships in hooks/', () => {
  for (const hook of commandHooks()) {
    const cmd = hook.command;
    const match = cmd.match(HOOK_SCRIPT);
    assert.ok(match, `cannot find a hooks/ script in command: ${cmd}`);
    const script = path.join(root, 'hooks', match[1]);
    assert.ok(fs.existsSync(script), `command references a missing hook script: ${match[1]}`);
  }
});

// Issue #443: a hook must never wait on stdin forever, which freezes the whole
// session. It has to self-exit even when stdin stays open and empty.
for (const script of ['ponytail-mode-tracker.js', 'ponytail-activate.js', 'guard-files.js', 'guard-git.js', 'check-edit.js', 'check-stop.js']) {
  test(`${script} self-exits when stdin never closes (no freeze)`, async () => {
    const hook = path.join(root, 'hooks', script);
    // A throwaway home: the activate fallback writes the flag and the statusline copy.
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ponytail-stdin-'));
    const env = { ...process.env, HOME: home, CLAUDE_CONFIG_DIR: path.join(home, '.claude'), PONYTAIL_MAP: '0' };
    // stdin is a pipe we never write to or end, reproducing the deadlock.
    const child = spawn(process.execPath, [hook], { env, stdio: ['pipe', 'ignore', 'ignore'] });

    const code = await new Promise((resolve, reject) => {
      const guard = setTimeout(() => {
        child.kill('SIGKILL');
        reject(new Error('hook hung on open stdin — it would freeze the session'));
      }, 3000);
      child.on('exit', (c) => { clearTimeout(guard); resolve(c); });
      child.on('error', reject);
    });
    fs.rmSync(home, { recursive: true, force: true });

    assert.equal(code, 0, 'hook must exit cleanly when stdin never closes');
  });
}

test('the Claude manifest points at the hook config and the band module', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, '.claude-plugin', 'plugin.json'), 'utf8'));
  assert.deepEqual(manifest.hooks, [`./${HOOKS_JSON}`, './hooks/claude-band.json'],
    'the manifest must not rely on root hooks auto-discovery');
});

// #824: lifecycle hook commands must not interpolate the plugin-root
// placeholder into shell text — a host that substitutes it textually before
// the shell parses the command lets a hostile install path break out of the
// quoting. Commands must instead have the invoked script read the root from
// its own process.env.
test('claude-hooks.json commands contain no plugin-root placeholder', () => {
  const commands = commandHooks().map((h) => h.command).filter(Boolean);
  assert.ok(commands.length > 0, 'expected at least one shared command entry');
  for (const cmd of commands) {
    assert.doesNotMatch(cmd, PLUGIN_ROOT_PLACEHOLDER, `command interpolates the plugin root into shell text: ${cmd}`);
  }
});

test('configured launchers deliver the event to the expected hook (#1452)', () => {
  const plugin = fs.mkdtempSync(path.join(os.tmpdir(), 'ponytail hook '));
  const scripts = path.join(plugin, 'hooks');
  const shared = JSON.parse(fs.readFileSync(path.join(root, HOOKS_JSON), 'utf8')).hooks;
  const env = { ...process.env, CLAUDE_PLUGIN_ROOT: plugin };
  const events = [
    ['SessionStart', 'ponytail-activate.js'],
    ['SubagentStart', 'ponytail-subagent.js'],
    ['UserPromptSubmit', 'ponytail-mode-tracker.js'],
  ];
  try {
    fs.mkdirSync(scripts);
    for (const [, file] of events) {
      fs.writeFileSync(path.join(scripts, file), [
        "const input = JSON.parse(require('fs').readFileSync(0, 'utf8').trim());",
        "console.log(require('path').basename(__filename), input.hook_event_name);",
      ].join('\n'));
    }
    for (const [event, file] of events) {
      const expected = file + ' ' + event;
      const options = { env, input: JSON.stringify({ hook_event_name: event }), encoding: 'utf8', timeout: 15000 };
      const command = shared[event][0].hooks[0].command;
      assert.equal(execSync(command, options).trim(), expected, command);
    }
  } finally {
    fs.rmSync(plugin, { recursive: true, force: true });
  }
});

// End-to-end proof for #824. The reported mechanism is specifically a HOST
// that textually substitutes a ${CLAUDE_PLUGIN_ROOT}/${PLUGIN_ROOT}
// placeholder into the command STRING itself before a shell parses it — a
// real shell's own quoted ${VAR} expansion is safe (no re-parsing inside
// double quotes), so invoking the raw command with the env var merely SET
// does not reproduce the bug. This test instead performs that host-style
// substitution explicitly, matching the threat model in the issue: before
// the fix this created MARKER; after the fix there is no placeholder left to
// substitute, so the hostile value never reaches shell text at all.
test('a hostile plugin root cannot inject shell commands via host-side textual substitution (#824)', () => {
  const commands = commandHooks().map((h) => h.command).filter(Boolean);
  assert.ok(commands.length > 0, 'expected at least one command to check');

  const marker = path.join(os.tmpdir(), `ponytail-824-marker-${process.pid}`);
  const hostileRoot = `/tmp/x"; touch "${marker}"; echo "`;

  for (const cmd of commands) {
    fs.rmSync(marker, { force: true });
    const substituted = cmd
      .replace(/\$\{CLAUDE_PLUGIN_ROOT\}/g, hostileRoot)
      .replace(/\$\{PLUGIN_ROOT\}/g, hostileRoot);
    try {
      execFileSync('bash', ['-c', substituted], { stdio: 'ignore' });
    } catch (e) {
      // Expected to fail (resolves to a bogus module path) — only whether
      // MARKER was created matters.
    }
    assert.equal(fs.existsSync(marker), false, `hostile plugin root injected shell commands via: ${cmd}`);
  }
  fs.rmSync(marker, { force: true });
});
