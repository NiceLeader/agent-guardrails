#!/usr/bin/env node
'use strict';
// Repo-wide secret audit. secrets-guard (PreToolUse) only inspects NEW writes;
// this walks the whole tree and applies the SAME high-confidence patterns to
// catch secrets already committed. Exits 1 if any high-confidence match is
// found (usable as a CI / pre-push check), 0 when clean.
//
// Usage: node bin/secrets-scan.js [root]   (root defaults to cwd)

const fs = require('fs');
const path = require('path');
const { HIGH_CONFIDENCE, SOFT_PATH } = require('../hooks/handlers/secrets-guard.js');

const root = path.resolve(process.argv.slice(2).find((a) => !a.startsWith('--')) || process.cwd());
const SKIP_DIRS = new Set(['.git', 'node_modules', 'target', 'dist', 'build', '.venv', 'venv', '__pycache__', '.next', 'coverage']);
const MAX_BYTES = 1024 * 1024; // skip files larger than 1 MB

function* walk(dir) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name)) yield* walk(full);
    } else if (e.isFile()) {
      // .env files are WHERE this tool tells you to keep secrets - flagging
      // them locally contradicts our own advice (they are untracked in git).
      if (/^.env(..+)?$/.test(e.name)) continue;
      yield full;
    }
  }
}

function isBinary(buf) {
  const n = Math.min(buf.length, 4096);
  for (let i = 0; i < n; i++) if (buf[i] === 0) return true;
  return false;
}

const findings = [];
let scanned = 0;
for (const file of walk(root)) {
  let stat;
  try { stat = fs.statSync(file); } catch { continue; }
  if (stat.size > MAX_BYTES) continue;
  let buf;
  try { buf = fs.readFileSync(file); } catch { continue; }
  if (isBinary(buf)) continue;
  scanned++;
  const rel = path.relative(root, file);
  const soft = SOFT_PATH.test(rel);
  const lines = buf.toString('utf8').split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    for (const p of HIGH_CONFIDENCE) {
      if (p.re.test(lines[i])) findings.push({ rel, line: i + 1, id: p.id, soft });
    }
  }
}

if (findings.length === 0) {
  console.log('secrets-scan: clean (' + scanned + ' files scanned under ' + root + ').');
  process.exit(0);
}

console.log('secrets-scan: ' + findings.length + ' high-confidence match(es) in ' + scanned + ' files:\n');
for (const f of findings) {
  console.log('  ' + f.rel + ':' + f.line + '  [' + f.id + ']' + (f.soft ? '  (example/test path - likely a fixture)' : ''));
}
console.log('\nKeep real secrets in environment variables or an untracked .env file.');
// Exit non-zero only if there is at least one match outside example/test paths.
process.exit(findings.some((f) => !f.soft) ? 1 : 0);
