#!/usr/bin/env node
// solertia: PreToolUse (Read|Edit|Write|MultiEdit). Keeps the files in harness.json `protect` unread or unedited.

const fs = require('fs');
const path = require('path');
const { MANIFEST, block, loadManifest, matches, onInput, relative } = require('./harness');

onInput((input) => {
  const file = input.tool_input && input.tool_input.file_path;
  if (!file) return;
  const loaded = loadManifest(input.cwd);
  if (!loaded) return;
  const abs = path.resolve(loaded.root, file);
  const rel = relative(loaded.root, abs);

  if (loaded.errors) {
    if (rel === MANIFEST.split(path.sep).join('/')) return;
    block(`Blocked until ${MANIFEST} is fixed:\n - ${loaded.errors.join('\n - ')}`);
  }
  const protect = loaded.manifest.protect || {};

  if (matches(rel, abs, protect.noRead) && !matches(rel, abs, protect.allowRead)) {
    block(`Blocked: ${path.basename(abs)} must not be read (harness.json protect.noRead). Ask the user to run what needs it.`);
  }
  if (input.tool_name === 'Read') return;

  for (const [pattern, why] of Object.entries(protect.noEdit || {})) {
    if (matches(rel, abs, [pattern])) block(`Blocked: ${rel || abs}: ${why}`);
  }
  for (const [pattern, why] of Object.entries(protect.immutable || {})) {
    if (matches(rel, abs, [pattern]) && fs.existsSync(abs)) block(`Blocked: ${rel || abs}: ${why}`);
  }
});
