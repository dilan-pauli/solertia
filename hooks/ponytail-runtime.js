const fs = require('fs');
const path = require('path');
const { createHash } = require('crypto');
const { getClaudeDir, readModeFlag, writeModeFlag } = require('./ponytail-config');

const STATE_FILE = '.ponytail-active';

const statePath = path.join(getClaudeDir(), STATE_FILE);

// Claude Code hands every hook its project dir, so the live mode is kept per
// project and concurrent sessions in different repos stop overwriting each other
// (#662, #809). Without it the single shared flag is used.
// ponytail: sessions in the SAME repo still share one mode, and the statusline
// scripts read the shared flag (last write wins); key by session_id if either matters.
const projectDir = (process.env.CLAUDE_PROJECT_DIR || '').trim();
// Replacing separators with '_' aliases e.g. /work/a/b and /work/a_b (#662).
// Do not read old sanitized keys: they cannot be assigned to one project safely.
const projectStatePath = projectDir
  ? path.join(getClaudeDir(), 'ponytail-modes',
    createHash('sha256').update(path.normalize(projectDir)).digest('hex'))
  : null;

// The shared flag is still written, for the statusline and project-less sessions.
function setMode(mode) {
  for (const file of [projectStatePath, statePath]) {
    if (file) writeModeFlag(file, mode);
  }
}

function clearMode() {
  for (const file of [projectStatePath, statePath]) {
    if (file) try { fs.unlinkSync(file); } catch (e) {}
  }
}

// Live mode written by activate/mode-tracker. Absent flag = ponytail off.
// Anything but a known mode counts as absent: callers echo it into the model's context.
function readMode() {
  return readModeFlag(projectStatePath || statePath);
}

// Synchronous: every hook calls process.exit() right after this, and on macOS a pipe
// write is async, so a pending write died with the process (#1043).
function writeOut(text) {
  fs.writeSync(1, text);
}

function writeHookOutput(event, mode, context = '') {
  // SessionStart accepts raw stdout, but SubagentStart needs the
  // hookSpecificOutput JSON form or the context is dropped.
  if (event === 'SubagentStart') {
    writeOut(JSON.stringify(
      { hookSpecificOutput: { hookEventName: event, additionalContext: context } }));
    return;
  }
  writeOut(context);
}

module.exports = {
  clearMode,
  readMode,
  setMode,
  writeHookOutput,
};
