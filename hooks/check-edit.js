#!/usr/bin/env node
// solertia: PostToolUse (Edit|Write|MultiEdit). Scans only the text just written for harness.json
// `onEdit.forbidden` patterns, so old violations elsewhere in the file don't nag, then runs `onEdit.lint`.

const path = require('path');
const { MANIFEST, block, head, loadManifest, matches, onInput, relative, runCommand, violations } = require('./harness');

onInput((input) => {
  const tool = input.tool_input || {};
  if (!tool.file_path) return;
  const loaded = loadManifest(input.cwd);
  if (!loaded) return;
  const abs = path.resolve(loaded.root, tool.file_path);
  const rel = relative(loaded.root, abs);
  if (loaded.errors) block(`${MANIFEST} is invalid:\n - ${loaded.errors.join('\n - ')}`);

  const text = [tool.new_string, tool.content, ...(tool.edits || []).map((e) => e.new_string)]
    .filter((t) => typeof t === 'string').join('\n');
  const found = violations(loaded.manifest, rel, abs, text);
  if (found.length) block(`Rule violations in ${rel || abs}:\n - ${found.join('\n - ')}`);

  const lint = (loaded.manifest.onEdit || {}).lint;
  if (lint && rel && matches(rel, abs, lint.files || ['**'])) {
    const res = runCommand(lint.command, loaded.root, { file: abs });
    if (!res.ok) block(`Lint errors in ${rel}:\n${head(res.output, 60)}`);
  }
});
