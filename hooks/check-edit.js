#!/usr/bin/env node
// solertia: PostToolUse (Edit|Write|MultiEdit). Scans only the text just written for harness.json
// `onEdit.forbidden` patterns, so old violations elsewhere in the file don't nag, then runs `onEdit.lint`, then
// reminds Claude of the comment rule for each comment line it added.

const fs = require('fs');
const { MANIFEST, addedComments, block, head, loadForFile, matches, onInput, runCommand, violations } = require('./harness');

onInput((input) => {
  const tool = input.tool_input || {};
  if (!tool.file_path) return;
  const loaded = loadForFile(tool.file_path, input.cwd);
  if (!loaded) return;
  const { abs, rel } = loaded;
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

  // shortcut: a Write has no old text here, so rewriting a file re-reports its comments; diff against HEAD if that nags.
  const before = [tool.old_string, ...(tool.edits || []).map((e) => e.old_string)]
    .filter((t) => typeof t === 'string').join('\n');
  const added = addedComments(loaded.manifest, rel, abs, text, before);
  if (added.length) {
    const lines = added.slice(0, 20).map((line) => `  ${line}`).join('\n');
    fs.writeSync(1, JSON.stringify({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext:
      `This edit added comment lines to ${rel || abs}:\n${lines}\nThe user keeps comments to a minimum and lets the code `
      + 'speak. A comment stays only for an external quirk with its issue link, or a non-obvious why a reader would '
      + 'otherwise "fix" back. Narration, restated values and session notes get deleted in review.' } }));
  }
});
