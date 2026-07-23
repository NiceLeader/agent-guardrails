'use strict';
// Stop: zero-token TOKEN-USAGE meter. The hook payload does NOT carry token
// counts, so we read the session transcript (input.transcript_path, JSONL) and
// sum the `usage` block of every assistant message. Writes a cumulative
// snapshot per session to ~/.agent-guardrails/cost/YYYY-MM-DD-<session>.json
// (override dir with GUARD_COST_DIR).
//
// The real signal is TOKENS - how heavy a session/night was, to reason about
// plan usage limits. On a Claude subscription (Pro/Max) you pay a flat fee, not
// per token, so the `cost_usd` field is an API-price ESTIMATE only; ignore it
// unless you actually run on pay-as-you-go API. Rates are editable below (list
// rates per 1M tokens; unknown models fall back to the Sonnet tier).
//
// Pure observer by DEFAULT: returns nothing (no model tokens spent), no warning.
// A non-blocking systemMessage fires ONLY when you opt in by setting a positive
// GUARD_COST_WARN_USD (there is no default threshold).

const fs = require('fs');
const path = require('path');
const os = require('os');

// USD per 1,000,000 tokens. [input, output, cacheWrite, cacheRead].
const RATES = {
  opus: [15, 75, 18.75, 1.5],
  sonnet: [3, 15, 3.75, 0.3],
  haiku: [0.8, 4, 1, 0.08],
};

function rateFor(model) {
  const m = String(model || '').toLowerCase();
  if (m.includes('opus')) return RATES.opus;
  if (m.includes('haiku')) return RATES.haiku;
  return RATES.sonnet; // sonnet + unknown fall here
}

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

module.exports.run = function run(input) {
  const tpath = input.transcript_path;
  if (!tpath || !fs.existsSync(tpath)) return null;

  let raw;
  try {
    raw = fs.readFileSync(tpath, 'utf8');
  } catch {
    return null;
  }

  const tok = { input: 0, output: 0, cacheWrite: 0, cacheRead: 0 };
  let costUsd = 0;
  // Claude Code writes one transcript line PER CONTENT BLOCK, each repeating
  // the same message.usage - summing naively overcounts ~2.3x (review
  // finding, verified on a real transcript: 4,991 usage lines vs 2,191
  // unique message ids). Count each message id once.
  const seen = new Set();

  for (const line of raw.split('\n')) {
    if (!line) continue;
    let e;
    try {
      e = JSON.parse(line);
    } catch {
      continue; // partial/last line mid-write - skip, never throw
    }
    const u = e && e.message && e.message.usage;
    if (!u) continue;
    const id = e.message.id;
    if (id) {
      if (seen.has(id)) continue;
      seen.add(id);
    }

    const i = num(u.input_tokens);
    const o = num(u.output_tokens);
    const cw = num(u.cache_creation_input_tokens);
    const cr = num(u.cache_read_input_tokens);
    tok.input += i;
    tok.output += o;
    tok.cacheWrite += cw;
    tok.cacheRead += cr;

    const [ri, ro, rcw, rcr] = rateFor(e.message.model);
    costUsd += (i * ri + o * ro + cw * rcw + cr * rcr) / 1e6;
  }

  const totalTok = tok.input + tok.output + tok.cacheWrite + tok.cacheRead;
  if (totalTok === 0) return null; // nothing measurable yet

  const dir = process.env.GUARD_COST_DIR
    || path.join(os.homedir(), '.agent-guardrails', 'cost');
  const session = String(input.session_id || 'unknown')
    .replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64) || 'unknown';
  const now = new Date();
  const file = path.join(dir, now.toISOString().slice(0, 10) + '-' + session + '.json');

  const snapshot = {
    ts: now.toISOString(),
    session,
    cwd: input.cwd || process.cwd(),
    tokens: { ...tok, total: totalTok },
    cost_usd: Math.round(costUsd * 10000) / 10000,
  };

  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, JSON.stringify(snapshot, null, 2)); // overwrite = cumulative snapshot
  } catch {
    return null; // fail-open: a write failure never affects the turn
  }

  // Warn is opt-in: no default threshold. On a subscription the $ figure is
  // meaningless, so the hook stays a pure token recorder unless you set a
  // positive GUARD_COST_WARN_USD (only relevant on pay-as-you-go API).
  const warn = Number(process.env.GUARD_COST_WARN_USD);
  if (Number.isFinite(warn) && warn > 0 && costUsd >= warn) {
    const mt = (totalTok / 1e6).toFixed(1);
    return {
      systemMessage: '⚠️ session ~' + mt + 'M tokens (est. $' + costUsd.toFixed(2)
        + ' at API rates). Snapshot: ' + file,
    };
  }

  return null;
};
