#!/usr/bin/env node
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');

test('Claude keeps webhook task names off by default', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, '.claude-plugin', 'plugin.json'), 'utf8'));
  assert.equal(manifest.userConfig.sendNames.default, false);
});

test('Claude can auto-invoke the ponytail skill for any coding task', () => {
  const skill = fs.readFileSync(path.join(root, 'skills', 'ponytail', 'SKILL.md'), 'utf8');
  assert.match(skill, /any coding task/i);
  assert.doesNotMatch(skill, /disable-model-invocation:\s*true/i);
});

// Claude Code auto-discovers hooks/hooks.json on top of the manifest's list,
// which would run every hook twice.
test('no auto-discovered hooks/hooks.json next to the declared hook files', () => {
  assert.equal(fs.existsSync(path.join(root, 'hooks', 'hooks.json')), false);
});
