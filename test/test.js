'use strict';
// agent-guardrails test suite. Run: node test/test.js
// Every test drives the real dispatcher (hooks/run.js) with a real stdin
// payload - the exact contract Claude Code / Codex use.

const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const RUN = path.join(__dirname, '..', 'hooks', 'run.js');

let pass = 0, fail = 0;
const failures = [];
const tmpDirs = [];

function ok(name, cond, msg) {
  if (cond) pass++;
  else { fail++; failures.push(name + (msg ? ' - ' + msg : '')); }
}

function tmp() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'agr-test-'));
  tmpDirs.push(d);
  return d;
}

function dispatch(ids, payload, env = {}) {
  return execFileSync(process.execPath, [RUN, ids], {
    input: JSON.stringify(payload),
    encoding: 'utf8', timeout: 60000,
    env: { ...process.env, ...env },
  });
}

// --- secrets-guard ----------------------------------------------------------
ok('secrets: AWS key in a write -> deny',
  dispatch('secrets-guard', { tool_name: 'Write', tool_input: { file_path: 'src/app.js', content: 'const k = "AKIAIOSFODNN7EXAMPLE"' } })
    .includes('"permissionDecision":"deny"'));
ok('secrets: same key in docs path -> softened to ask',
  dispatch('secrets-guard', { tool_name: 'Write', tool_input: { file_path: 'docs/setup.md', content: 'AKIAIOSFODNN7EXAMPLE' } })
    .includes('"permissionDecision":"ask"'));
ok('secrets: generic password assignment -> ask',
  dispatch('secrets-guard', { tool_name: 'Write', tool_input: { file_path: 'src/db.js', content: 'password = "hunter2hunter2"' } })
    .includes('"permissionDecision":"ask"'));
ok('secrets: clean code -> silent',
  dispatch('secrets-guard', { tool_name: 'Write', tool_input: { file_path: 'src/ok.js', content: 'const x = 1;' } }) === '');
ok('secrets: private key block in a Bash command -> deny',
  dispatch('secrets-guard', { tool_name: 'Bash', tool_input: { command: 'echo "-----BEGIN RSA PRIVATE KEY-----" > key.pem' } })
    .includes('"permissionDecision":"deny"'));

// --- git-guard --------------------------------------------------------------
const gitAsk = (cmd) => dispatch('git-guard', { tool_name: 'Bash', tool_input: { command: cmd } });
ok('git: reset --hard -> ask', gitAsk('git reset --hard HEAD~1').includes('"permissionDecision":"ask"'));
ok('git: push --force -> ask', gitAsk('git push --force origin main').includes('"permissionDecision":"ask"'));
ok('git: push --force-with-lease -> SILENT (safe variant)', gitAsk('git push --force-with-lease origin main') === '');
ok('git: clean -fd -> ask', gitAsk('git clean -fd').includes('"permissionDecision":"ask"'));
ok('git: checkout -- . -> ask', gitAsk('git checkout -- .').includes('"permissionDecision":"ask"'));
ok('git: restore --staged -> SILENT (non-destructive)', gitAsk('git restore --staged file.js') === '');
ok('git: branch -D -> ask', gitAsk('git branch -D feature').includes('"permissionDecision":"ask"'));
ok('git: stash drop -> ask', gitAsk('git stash drop').includes('"permissionDecision":"ask"'));
ok('git: filter-branch -> ask', gitAsk('git filter-branch --tree-filter "rm -f secret"').includes('"permissionDecision":"ask"'));
ok('git: plain commit -> SILENT', gitAsk('git commit -m "feat: thing"') === '');
ok('git: non-git command -> SILENT', gitAsk('rm -rf node_modules') === '');

// --- config-protection ------------------------------------------------------
ok('config: editing .eslintrc.json -> ask',
  dispatch('config-protection', { tool_name: 'Edit', tool_input: { file_path: 'proj/.eslintrc.json', old_string: 'a', new_string: 'b' } })
    .includes('"permissionDecision":"ask"'));
ok('config: editing regular file -> silent',
  dispatch('config-protection', { tool_name: 'Edit', tool_input: { file_path: 'proj/index.js', old_string: 'a', new_string: 'b' } }) === '');

// --- claude-md-guard --------------------------------------------------------
{
  const d = tmp();
  const f = path.join(d, 'CLAUDE.md');
  fs.writeFileSync(f, Array(50).fill('line').join('\n'));
  const big = Array(300).fill('line').join('\n');
  ok('claude-md: growth past budget -> ask',
    dispatch('claude-md-guard', { tool_name: 'Write', tool_input: { file_path: f, content: big } })
      .includes('"permissionDecision":"ask"'));
  ok('claude-md: shrink -> silent even if over budget',
    dispatch('claude-md-guard', { tool_name: 'Write', tool_input: { file_path: f, content: Array(40).fill('l').join('\n') } }) === '');
  ok('claude-md: custom budget respected',
    dispatch('claude-md-guard', { tool_name: 'Write', tool_input: { file_path: f, content: Array(60).fill('l').join('\n') } },
      { GUARD_CLAUDE_MD_MAX: '55' }).includes('"permissionDecision":"ask"'));
  ok('claude-md: non-CLAUDE.md file ignored',
    dispatch('claude-md-guard', { tool_name: 'Write', tool_input: { file_path: path.join(d, 'README.md'), content: big } }) === '');
}

// --- verify-guard -----------------------------------------------------------
{
  const proj = tmp();
  execFileSync('git', ['init', '-q'], { cwd: proj });
  fs.writeFileSync(path.join(proj, 'a.txt'), 'dirty'); // uncommitted change
  fs.mkdirSync(path.join(proj, '.agent-guardrails'), { recursive: true });
  const stateDir = tmp();

  fs.writeFileSync(path.join(proj, '.agent-guardrails', 'verify.json'),
    JSON.stringify({ commands: ['"' + process.execPath + '" -e "process.exit(1)"'], maxAttempts: 2 }));
  const out1 = dispatch('verify-guard', { session_id: 'vg-1', cwd: proj }, { GUARD_VERIFY_STATE_DIR: stateDir });
  ok('verify: failing command blocks the stop', out1.includes('"decision":"block"'));
  const out2 = dispatch('verify-guard', { session_id: 'vg-1', cwd: proj }, { GUARD_VERIFY_STATE_DIR: stateDir });
  ok('verify: second failure still blocks (attempt 2/2)', out2.includes('"decision":"block"'));
  const out3 = dispatch('verify-guard', { session_id: 'vg-1', cwd: proj }, { GUARD_VERIFY_STATE_DIR: stateDir });
  ok('verify: attempts cap reached -> lets through with notice',
    !out3.includes('"decision":"block"') && out3.includes('systemMessage'));

  fs.writeFileSync(path.join(proj, '.agent-guardrails', 'verify.json'),
    JSON.stringify({ commands: ['"' + process.execPath + '" -e "process.exit(0)"'] }));
  ok('verify: passing command -> silent allow',
    dispatch('verify-guard', { session_id: 'vg-2', cwd: proj }, { GUARD_VERIFY_STATE_DIR: stateDir }) === '');

  const clean = tmp();
  ok('verify: project without verify.json -> silent',
    dispatch('verify-guard', { session_id: 'vg-3', cwd: clean }) === '');
}

// --- cost-guard -------------------------------------------------------------
{
  const costDir = tmp();
  const transcript = path.join(tmp(), 'session.jsonl');
  const msg = (inTok, outTok) => JSON.stringify({
    type: 'assistant',
    message: { model: 'claude-sonnet-x', usage: { input_tokens: inTok, output_tokens: outTok, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } },
  });
  fs.writeFileSync(transcript, msg(1000, 500) + '\n' + msg(2000, 1000) + '\n');
  const out = dispatch('cost-guard', { session_id: 'cg-1', transcript_path: transcript }, { GUARD_COST_DIR: costDir });
  ok('cost: pure observer by default (no output)', out === '');
  const snap = fs.readdirSync(costDir).find((f) => f.endsWith('.json'));
  const data = snap ? JSON.parse(fs.readFileSync(path.join(costDir, snap), 'utf8')) : null;
  ok('cost: snapshot written with summed tokens',
    data && data.tokens && data.tokens.input === 3000 && data.tokens.output === 1500,
    JSON.stringify(data && data.tokens));
}

// --- review findings pinned -------------------------------------------------
ok('secrets: MultiEdit edits[].new_string is scanned (was the primary deny bypass)',
  dispatch('secrets-guard', { tool_name: 'MultiEdit', tool_input: { file_path: 'src/a.js',
    edits: [{ old_string: 'x', new_string: 'const k = "AKIAIOSFODNN7EXAMPLE"' }] } })
    .includes('"permissionDecision":"deny"'));
ok('secrets: modern OpenAI sk-proj key -> deny',
  dispatch('secrets-guard', { tool_name: 'Write', tool_input: { file_path: 'src/a.js',
    content: 'sk-proj-' + 'Ab1'.repeat(10) } }).includes('"permissionDecision":"deny"'));
ok('secrets: GitHub fine-grained PAT -> deny',
  dispatch('secrets-guard', { tool_name: 'Write', tool_input: { file_path: 'src/a.js',
    content: 'github_pat_' + 'A1_'.repeat(10) } }).includes('"permissionDecision":"deny"'));
ok('secrets: >1MB payload no longer disables the guard',
  dispatch('secrets-guard', { tool_name: 'Write', tool_input: { file_path: 'src/big.js',
    content: 'A'.repeat(1200000) + ' AKIAIOSFODNN7EXAMPLE' } }).includes('"permissionDecision":"deny"'));
ok('git: case-insensitive (Git Reset --Hard on Windows) -> ask',
  gitAsk('Git Reset --Hard HEAD~1').includes('"permissionDecision":"ask"'));
ok('git: combined short flags push -fu -> ask',
  gitAsk('git push -fu origin main').includes('"permissionDecision":"ask"'));
ok('git: checkout with ref before -- (git checkout HEAD -- .) -> ask',
  gitAsk('git checkout HEAD -- .').includes('"permissionDecision":"ask"'));
ok('git: restore --staged --worktree (destructive combo) -> ask',
  gitAsk('git restore --staged --worktree .').includes('"permissionDecision":"ask"'));
ok('git: checkout -b feature (branch create) -> SILENT',
  gitAsk('git checkout -b feature') === '');
ok('git: push --follow-tags -> SILENT',
  gitAsk('git push --follow-tags origin main') === '');
{
  // cost-guard dedups repeated usage lines by message.id (was ~2.3x overcount)
  const costDir = tmp();
  const transcript = path.join(tmp(), 'dedup.jsonl');
  const line = JSON.stringify({ type: 'assistant',
    message: { id: 'msg_1', model: 'claude-sonnet-x',
      usage: { input_tokens: 1000, output_tokens: 500, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } } });
  fs.writeFileSync(transcript, line + '\n' + line + '\n' + line + '\n');
  dispatch('cost-guard', { session_id: 'cg-dedup', transcript_path: transcript }, { GUARD_COST_DIR: costDir });
  const snap = fs.readdirSync(costDir).find((f) => f.endsWith('.json'));
  const data = JSON.parse(fs.readFileSync(path.join(costDir, snap), 'utf8'));
  ok('cost: same message.id counted once', data.tokens.input === 1000, JSON.stringify(data.tokens));
}
{
  // verify-guard gives up for the SESSION after the cap (no endless 3-block cycles)
  const proj = tmp();
  execFileSync('git', ['init', '-q'], { cwd: proj });
  fs.writeFileSync(path.join(proj, 'a.txt'), 'dirty');
  fs.mkdirSync(path.join(proj, '.agent-guardrails'), { recursive: true });
  fs.writeFileSync(path.join(proj, '.agent-guardrails', 'verify.json'),
    JSON.stringify({ commands: ['"' + process.execPath + '" -e "process.exit(1)"'], maxAttempts: 1 }));
  const stateDir = tmp();
  const env = { GUARD_VERIFY_STATE_DIR: stateDir };
  dispatch('verify-guard', { session_id: 'vg-giveup', cwd: proj }, env);           // block (attempt 1)
  const gaveUp = dispatch('verify-guard', { session_id: 'vg-giveup', cwd: proj }, env); // cap -> notice
  ok('verify: cap produces give-up notice', gaveUp.includes('giving up'));
  const after = dispatch('verify-guard', { session_id: 'vg-giveup', cwd: proj }, env);
  ok('verify: after give-up stays silent (no fresh block cycle)', after === '');
  fs.writeFileSync(path.join(proj, '.agent-guardrails', 'verify.json'),
    JSON.stringify({ commands: ['"' + process.execPath + '" -e "process.exit(0)"'] }));
  ok('verify: a pass re-arms the guard',
    dispatch('verify-guard', { session_id: 'vg-giveup', cwd: proj }, env) === '');
}

// --- dispatcher chain semantics ---------------------------------------------
ok('chain: first non-null output wins (deny beats later hooks)',
  dispatch('secrets-guard,git-guard', { tool_name: 'Bash', tool_input: { command: 'echo "sk-ant-abcdefghij0123456789" && git reset --hard' } })
    .includes('deny'));
ok('chain: disabled hook skipped, rest still runs',
  dispatch('secrets-guard,git-guard', { tool_name: 'Bash', tool_input: { command: 'git reset --hard' } },
    { GUARD_DISABLED_HOOKS: 'git-guard' }) === '');
ok('chain: minimal profile silences standard hooks but keeps secrets-guard',
  dispatch('secrets-guard,git-guard', { tool_name: 'Bash', tool_input: { command: 'git reset --hard' } },
    { GUARD_HOOK_PROFILE: 'minimal' }) === '' &&
  dispatch('secrets-guard', { tool_name: 'Write', tool_input: { file_path: 'x.js', content: 'ghp_' + 'a'.repeat(40) } },
    { GUARD_HOOK_PROFILE: 'minimal' }).includes('deny'));
ok('chain: unknown hook id ignored gracefully',
  dispatch('does-not-exist,git-guard', { tool_name: 'Bash', tool_input: { command: 'git stash clear' } })
    .includes('"permissionDecision":"ask"'));
ok('chain: malformed stdin -> silent fail-open',
  execFileSync(process.execPath, [RUN, 'secrets-guard'], { input: 'not json{{', encoding: 'utf8', timeout: 30000 }) === '');

// --- verdict ----------------------------------------------------------------
for (const d of tmpDirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch {} }
console.log(pass + ' passed, ' + fail + ' failed');
if (fail) { console.log('\nFAILURES:'); for (const f of failures) console.log('  ✗ ' + f); }
process.exit(fail ? 1 : 0);
