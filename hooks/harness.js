// solertia: shared helpers for the guard hooks, driven by .claude/harness.json in the repo.

const fs = require('fs');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');

const MANIFEST = path.join('.claude', 'harness.json');

// A trailing '!' marks a required key. '*' is the type of every key of a map.
const S = 'string';
const LIST = [S];
const SHAPE = {
  mainBranch: S,
  init: S,
  verify: { fast: S, full: S },
  docs: { specs: S, plans: S, glossary: S, rules: S },
  acceptance: { red: S, scenarios: LIST, tests: LIST, assertion: 'regex', skip: 'regex' },
  onEdit: {
    lint: { command: 'string!', files: LIST },
    forbidden: [{ pattern: 'regex!', files: LIST, except: LIST, fix: 'string!', comments: 'boolean' }],
    commentDefaults: 'boolean',
  },
  onStop: { command: 'string!', files: LIST },
  onCommit: LIST,
  protect: { noRead: LIST, allowRead: LIST, noEdit: { '*': S }, immutable: { '*': S } },
  browserCheck: { appUrl: S, personas: S },
};

function check(value, shape, at, errors) {
  if (typeof shape === 'string') {
    const type = shape.replace(/!$/, '');
    const want = type === 'boolean' ? 'boolean' : 'string';
    if (typeof value !== want) return errors.push(`${at} must be a ${want}`);
    if (type === 'regex') {
      try { new RegExp(value); } catch (e) { errors.push(`${at} is not a valid regex: ${e.message}`); }
    }
    return;
  }
  if (Array.isArray(shape)) {
    if (!Array.isArray(value)) return errors.push(`${at} must be an array`);
    value.forEach((item, i) => check(item, shape[0], `${at}[${i}]`, errors));
    return;
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return errors.push(`${at} must be an object`);
  for (const [key, sub] of Object.entries(shape)) {
    if (typeof sub === 'string' && sub.endsWith('!') && value[key] === undefined) errors.push(`${at}.${key} is required`);
  }
  for (const [key, item] of Object.entries(value)) {
    const sub = shape[key] || shape['*'];
    if (key === '$schema') continue;
    if (!sub) errors.push(`${at}.${key} is not a known key`);
    else check(item, sub, `${at}.${key}`, errors);
  }
}

function validate(manifest) {
  const errors = [];
  check(manifest, SHAPE, 'harness.json', errors);
  return errors;
}

// The nearest folder holding .claude/harness.json, from the session's cwd up to the repo root. Uses the
// cwd, not CLAUDE_PROJECT_DIR, which always names the main checkout: a worktree is judged on its own files.
function findRoot(cwd) {
  let dir = path.resolve(cwd || process.env.CLAUDE_PROJECT_DIR || process.cwd());
  for (;;) {
    if (fs.existsSync(path.join(dir, MANIFEST))) return dir;
    if (fs.existsSync(path.join(dir, '.git'))) return null;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

// The committed manifest, when the working tree has none: deleting the file, or a branch cut before it was
// added, must not switch the guards off.
function committedManifest(dir) {
  while (!fs.existsSync(dir)) dir = path.dirname(dir);
  const git = (args) => {
    try { return execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch (e) { return null; }
  };
  const top = git(['rev-parse', '--show-toplevel']);
  if (!top) return null;
  for (const ref of ['HEAD', 'origin/HEAD']) {
    const text = git(['show', `${ref}:${MANIFEST.split(path.sep).join('/')}`]);
    if (text !== null) return { root: top.trim(), text };
  }
  return null;
}

// { root, manifest } | { root, errors } | null when the repo has no manifest.
function loadManifest(cwd) {
  const start = path.resolve(cwd || process.env.CLAUDE_PROJECT_DIR || process.cwd());
  const root = findRoot(start);
  const found = root ? { root, text: fs.readFileSync(path.join(root, MANIFEST), 'utf8') } : committedManifest(start);
  if (!found) return null;
  return parseManifest(found.root, found.text);
}

function parseManifest(root, text) {
  let manifest;
  try {
    manifest = JSON.parse(text.replace(/^﻿/, ''));
  } catch (e) {
    return { root, errors: [`harness.json is not valid JSON: ${e.message}`] };
  }
  const errors = validate(manifest);
  return errors.length ? { root, errors } : { root, manifest };
}

// The manifest of the repo that holds the file, else the session's: a session in the main checkout editing a
// worktree's file (or the reverse) is judged by that file's repo.
function loadForFile(file, cwd) {
  const abs = path.resolve(cwd || process.env.CLAUDE_PROJECT_DIR || process.cwd(), file);
  const loaded = loadManifest(path.dirname(abs)) || loadManifest(cwd);
  return loaded && { ...loaded, abs, rel: relative(loaded.root, abs) };
}

// Repo-relative posix path, or null when the file is outside the repo.
function relative(root, file) {
  const rel = path.relative(root, path.resolve(root, file));
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return rel.split(path.sep).join('/');
}

// A pattern without a '/' matches the file name anywhere, as in .gitignore.
function matches(rel, file, patterns) {
  return (patterns || []).some((p) => p.includes('/')
    ? rel !== null && path.matchesGlob(rel, p)
    : path.matchesGlob(path.basename(file), p));
}

// Comment-only lines. Code rules skip them, so a rule quoted in a comment doesn't trip the scan; `comments: true`
// rules scan only them. '#' needs a space after it: '#x' is a private field in TypeScript.
const COMMENT = /^\s*(\/\/|\/\*|\*|#(\s|!|$))/;

// Default `comments: true` rules. A line with a link, an issue ID or a `shortcut:` note is exempt: those are the
// comments worth keeping.
const PROSE = ['*.{md,mdx,markdown,txt,rst,adoc}'];
const KEPT = '^(?!.*(https?://|#\\d|\\b[A-Z][A-Z0-9]+-\\d|shortcut:|ponytail:))';
const COMMENT_RULES = [
  { pattern: `${KEPT}.*\\b([Nn]ever|[Mm]ust|[Rr]emember to|[Mm]ake sure|[Dd]on'?t forget)\\b`,
    fix: "change the code so the mistake can't be made, then drop the comment. Only an external quirk keeps a warning, with its issue link." },
  { pattern: `${KEPT}.*\\b([Aa]dded for|[Pp]er review|[Ff]or now|[Tt]emporar(y|ily)|TODO|FIXME)\\b`,
    fix: 'session notes go in the commit or PR, and a TODO or FIXME needs an issue link or ID.' },
  { pattern: '^\\s*//.*[;{}]\\s*$', fix: 'delete commented-out code; git keeps it.' },
].map((rule) => ({ ...rule, comments: true, except: PROSE }));

function violations(manifest, rel, abs, text) {
  const onEdit = manifest.onEdit || {};
  const lines = text.split('\n');
  const code = lines.filter((line) => !COMMENT.test(line)).join('\n');
  const comments = lines.filter((line) => COMMENT.test(line)).join('\n');
  return [...(onEdit.forbidden || []), ...(onEdit.commentDefaults === false ? [] : COMMENT_RULES)]
    .filter((rule) => matches(rel, abs, rule.files || ['**']) && !matches(rel, abs, rule.except))
    .map((rule) => [rule, new RegExp(`${rule.pattern}.*`, 'm').exec(rule.comments ? comments : code)])
    .filter(([, hit]) => hit)
    .map(([rule, hit]) => (rule.comments
      ? `comment "${hit[0].trim()}" is not allowed. Fix: ${rule.fix}`
      : `/${rule.pattern}/ is forbidden here. Fix: ${rule.fix}`));
}

// Comment lines in `text` that are not in `before` and carry no link or issue ID, for the edit hook's reminder.
function addedComments(manifest, rel, abs, text, before) {
  if ((manifest.onEdit || {}).commentDefaults === false || matches(rel, abs, PROSE)) return [];
  const old = new Set(before.split('\n').map((line) => line.trim()));
  const kept = new RegExp(KEPT);
  return text.split('\n').map((line) => line.trim())
    .filter((line) => COMMENT.test(line) && /\w/.test(line) && kept.test(line) && !old.has(line));
}

function quote(arg) {
  return `'${arg.replace(/'/g, `'\\''`)}'`;
}

function runCommand(command, root, vars = {}) {
  const text = command.replace(/\{(file|slug)\}/g, (m, name) => (vars[name] === undefined ? m : quote(vars[name])));
  const res = spawnSync(text, { cwd: root, shell: true, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return { ok: res.status === 0, output: `${res.stdout || ''}${res.stderr || ''}${res.error ? res.error.message : ''}` };
}

function head(text, lines) {
  return text.trim().split('\n').slice(0, lines).join('\n');
}

// Exit 2 hands the message to Claude: PreToolUse blocks the call, PostToolUse and Stop feed it back.
function block(message) {
  fs.writeSync(2, message.endsWith('\n') ? message : `${message}\n`);
  process.exit(2);
}

// Reads the hook JSON from stdin and calls handler(input). Never waits forever (#443, #790): a guard that
// cannot read its input lets the call through.
function onInput(handler) {
  let raw = '';
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    let input = null;
    try { input = JSON.parse(raw.replace(/^﻿/, '')); } catch (e) {}
    if (input) handler(input);
    process.exit(0);
  };
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => { raw += chunk; });
  process.stdin.on('end', finish);
  process.stdin.on('error', finish);
  setTimeout(finish, 1000);
}

module.exports = { MANIFEST, addedComments, block, findRoot, head, loadForFile, loadManifest, matches, onInput, relative, runCommand, validate, violations };
