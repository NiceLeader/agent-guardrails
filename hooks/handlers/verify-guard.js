'use strict';
// Stop: deterministic verify-before-finish. When a project opts in (a
// .agent-guardrails/verify.json with a `commands` list) and the working tree has
// changes, run the commands in order (fail-fast); on failure, BLOCK the turn
// and hand the failing command's output back so the agent self-corrects.
//
// Uses the JSON {decision:'block'} shape (exit 0), NOT exit code 2: exit-2 Stop
// hooks have known failures when installed via a plugin, and this suite ships
// as a plugin. A per-session attempt counter caps how many times it blocks
// (default 3) so a fundamentally broken approach can't loop forever - after the
// cap it lets the turn through with a non-blocking notice.
//
// Config (.agent-guardrails/verify.json in the project root):
//   { "commands": ["npm run typecheck", "npm run lint", "npm test"],
//     "timeout": 120, "maxAttempts": 3 }
// Override the command list with env GUARD_VERIFY_CMD (single command).
// Silent (fail-open) whenever anything can't be determined cleanly.

const fs = require('fs');
const path = require('path');
const os = require('os');
const { execSync, execFileSync } = require('child_process');

function loadConfig(cwd) {
  const env = process.env.GUARD_VERIFY_CMD;
  if (env && env.trim()) return { commands: [env.trim()], timeout: 120, maxAttempts: 3 };
  try {
    const raw = fs.readFileSync(path.join(cwd, '.agent-guardrails', 'verify.json'), 'utf8');
    const cfg = JSON.parse(raw);
    const commands = Array.isArray(cfg.commands) ? cfg.commands.filter((c) => typeof c === 'string' && c.trim()) : [];
    if (!commands.length) return null;
    return {
      commands,
      timeout: Number(cfg.timeout) > 0 ? Number(cfg.timeout) : 120,
      maxAttempts: Number(cfg.maxAttempts) > 0 ? Number(cfg.maxAttempts) : 3,
    };
  } catch { return null; }
}

function hasChanges(cwd) {
  try {
    const out = execFileSync('git', ['status', '--porcelain'], { cwd, encoding: 'utf8', timeout: 5000 });
    return out.trim().length > 0;
  } catch {
    return true; // no git repo -> can't tell; the project opted in, so run
  }
}

function stateFile(session) {
  const dir = process.env.GUARD_VERIFY_STATE_DIR
    || path.join(os.homedir(), '.agent-guardrails', 'verify-state');
  const s = String(session || 'unknown').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64) || 'unknown';
  return path.join(dir, s + '.json');
}
function readAttempts(f) {
  try { return Number(JSON.parse(fs.readFileSync(f, 'utf8')).attempts) || 0; } catch { return 0; }
}
function writeAttempts(f, n) {
  try { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify({ attempts: n })); } catch {}
}
function clearState(f) { try { fs.rmSync(f, { force: true }); } catch {} }

// Run commands in order; return null on all-pass, or {command, output} on first failure.
function runVerify(cwd, cfg) {
  for (const command of cfg.commands) {
    try {
      execSync(command, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: cfg.timeout * 1000 });
    } catch (e) {
      const out = ((e.stdout || '') + (e.stderr || '')).trim();
      const reason = e.killed || e.signal === 'SIGTERM'
        ? '(timed out after ' + cfg.timeout + 's)'
        : out.slice(-1500);
      return { command, output: reason };
    }
  }
  return null;
}

module.exports.run = function run(input) {
  const cwd = input.cwd || process.cwd();
  const cfg = loadConfig(cwd);
  if (!cfg) return null;            // not opted in
  if (!hasChanges(cwd)) return null; // nothing to verify

  const fail = runVerify(cwd, cfg);
  const sf = stateFile(input.session_id);

  if (!fail) { clearState(sf); return null; } // passed -> allow, reset

  const attempts = readAttempts(sf);
  if (attempts >= cfg.maxAttempts) {
    // bail out: don't loop forever on a broken approach
    clearState(sf);
    return { systemMessage: '⚠️ verify still failing after ' + cfg.maxAttempts
      + ' attempts (' + fail.command + ') - letting the turn through; fix manually.' };
  }
  writeAttempts(sf, attempts + 1);
  return {
    decision: 'block',
    reason: 'Verification failed - do not finish yet.\n$ ' + fail.command + '\n' + fail.output
      + '\n\nFix the failure above, then finish. (attempt ' + (attempts + 1) + '/' + cfg.maxAttempts + ')',
  };
};
