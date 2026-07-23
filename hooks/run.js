#!/usr/bin/env node
'use strict';
// agent-guardrails hook dispatcher. Fail-open principle: an internal hook error
// must never block the tool.
const fs = require('fs');
const path = require('path');

const MAX_STDIN = 64 * 1024 * 1024;
const PROFILES = ['minimal', 'standard', 'strict'];
// hookId -> minimum profile at which the hook is active
const REGISTRY = {
  'secrets-guard': 'minimal',
  'git-guard': 'standard',
  'config-protection': 'standard',
  'claude-md-guard': 'standard',
  'verify-guard': 'standard',
  'cost-guard': 'standard',
};

function main() {
  // Comma-separated hook ids run in ONE process (node startup is ~75ms on
  // Windows; three separate spawns per Write added ~225ms of pre-tool latency).
  // Semantics: run in order, FIRST non-null output wins and ends the chain —
  // order deny-capable hooks first in hooks.json.
  const hookIds = (process.argv[2] || '').split(',').map((s) => s.trim())
    .filter((id) => id && id in REGISTRY);
  if (hookIds.length === 0) return;

  const disabled = (process.env.GUARD_DISABLED_HOOKS || '')
    .split(',').map((s) => s.trim()).filter(Boolean);

  let profile = (process.env.GUARD_HOOK_PROFILE || 'standard').toLowerCase();
  if (!PROFILES.includes(profile)) profile = 'standard';

  // readFileSync(0) reads the COMPLETE payload - nothing is truncated, so
  // there is no reason to bail on size (an early version dropped >1MB
  // payloads, which silently disabled every guard for any large Write:
  // a trivial deny-bypass, caught in review). MAX_STDIN only caps
  // pathological inputs where JSON.parse time would exceed the hook budget.
  let raw = '';
  try { raw = fs.readFileSync(0, 'utf8'); } catch { return; }
  if (!raw || raw.length > MAX_STDIN) return;

  let input;
  try { input = JSON.parse(raw); } catch { return; }

  for (const hookId of hookIds) {
    if (disabled.includes(hookId)) continue;
    if (PROFILES.indexOf(profile) < PROFILES.indexOf(REGISTRY[hookId])) continue;
    let out = null;
    try {
      const handler = require(path.join(__dirname, 'handlers', hookId + '.js'));
      out = handler.run(input);
    } catch (e) {
      // fail-open per hook: one broken handler must not kill the chain
      console.error('[agent-guardrails:' + hookId + '] ' + e.message);
      continue;
    }
    if (out) { process.stdout.write(JSON.stringify(out)); return; }
  }
}

try { main(); } catch (e) {
  console.error('[agent-guardrails:' + (process.argv[2] || '?') + '] ' + e.message);
}
process.exit(0);
