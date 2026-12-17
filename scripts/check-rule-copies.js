#!/usr/bin/env node
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');

function read(relPath) {
  return fs.readFileSync(path.join(root, relPath), 'utf8').replace(/\r\n/g, '\n').trim();
}

const claudeMd = read('CLAUDE.md');

let failed = false;

// SKILL.md is the runtime source of truth and is longer than the compact
// CLAUDE.md, so they cannot be byte-compared. ponytail: canary, not full
// equality. Assert the load-bearing rules survive verbatim in both. Changing a
// rule's wording trips this, which is the reminder to propagate it to the other.
const INVARIANTS = [
  'in this codebase',                      // ladder rung: reuse what already exists (#217)
  'grep every caller',                     // root-cause bug fix (#245)
  'never about the change itself',         // scope: callers, tests and fixtures the change breaks
  'shortcut: <the limit>, <when to upgrade>',   // shortcut marker comment
  'correct on edge cases',                 // robust-variant rule
  'Lazy code without its check is unfinished', // test reflex
  // the "never cut" carve-outs: pin each so a reword in either file can't silently drop one.
  'validation at trust boundaries',
  'prevents data loss',
  'security',
  'accessibility',
];

const skill = read('skills/ponytail/SKILL.md');
const sources = [['skills/ponytail/SKILL.md', skill], ['CLAUDE.md', claudeMd]];
for (const phrase of INVARIANTS) {
  for (const [label, text] of sources) {
    if (!text.includes(phrase)) {
      console.error(`${label} is missing rule invariant: "${phrase}"`);
      failed = true;
    }
  }
}

if (failed) {
  console.error('Update CLAUDE.md or SKILL.md so the shared rules match.');
  process.exit(1);
}

console.log(`${INVARIANTS.length} rule invariants present in SKILL.md and CLAUDE.md.`);
