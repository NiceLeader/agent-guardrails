'use strict';
// PreToolUse(Write|Edit|MultiEdit|Bash): blocks writes/commands containing secrets.
// High-confidence patterns -> deny; generic ones -> ask. Example/documentation/
// test paths -> softened to ask (to limit false positives).

const HIGH_CONFIDENCE = [
  { id: 'aws-access-key', re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { id: 'github-token', re: /\bgh[pusor]_[A-Za-z0-9]{36,255}\b/ },
  { id: 'github-fine-grained-pat', re: /\bgithub_pat_[A-Za-z0-9_]{22,}\b/ },
  { id: 'anthropic-key', re: /\bsk-ant-[A-Za-z0-9-]{20,}\b/ },
  { id: 'openai-key', re: /\bsk-(?:proj|svcacct|admin)-[A-Za-z0-9_-]{20,}\b|\bsk-[A-Za-z0-9]{40,}\b/ },
  { id: 'slack-token', re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/ },
  { id: 'private-key', re: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY(?: BLOCK)?-----/ },
  { id: 'jwt', re: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/ },
];

const GENERIC = [
  { id: 'generic-credential', re: /(?:password|passwd|secret|api[_-]?key|auth[_-]?token|connection[_-]?string)\s*[:=]\s*['"][^'"\s]{8,}['"]/i },
];

const SOFT_PATH = /\.(?:example|sample|md|mdx)$|(?:^|[\\/])(?:docs?|examples?|tests?|__tests__|spec|fixtures?)(?:[\\/]|$)/i;

function textOf(input) {
  const t = input.tool_input || {};
  const parts = [t.content, t.new_string, t.command, t.file_text];
  // MultiEdit carries its payload in edits[].new_string - missing it was the
  // deny-guard's primary bypass (review finding: a MultiEdit could write any
  // secret with zero friction while a plain Write of the same key denied).
  if (Array.isArray(t.edits)) {
    for (const e of t.edits) if (e && typeof e.new_string === 'string') parts.push(e.new_string);
  }
  if (typeof t.new_source === 'string') parts.push(t.new_source); // NotebookEdit
  return parts.filter((v) => typeof v === 'string').join('\n');
}

function decision(permissionDecision, reason) {
  return {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: permissionDecision,
      permissionDecisionReason: reason,
    },
  };
}

module.exports.run = function run(input) {
  const text = textOf(input);
  if (!text) return null;
  const file = String((input.tool_input && input.tool_input.file_path) || '');
  const soft = SOFT_PATH.test(file);

  for (const p of HIGH_CONFIDENCE) {
    if (p.re.test(text)) {
      return decision(
        soft ? 'ask' : 'deny',
        'Detected secret pattern (' + p.id + ')' + (file ? ' in ' + file : ' in command') +
        '. Keep secrets in environment variables or an untracked .env file.'
      );
    }
  }
  if (!soft) {
    for (const p of GENERIC) {
      if (p.re.test(text)) {
        return decision('ask',
          'Possible hardcoded credential (' + p.id + ')' + (file ? ' in ' + file : '') +
          '. Confirm this is not a real secret.');
      }
    }
  }
  return null;
};

// Exported so a repo-wide audit (bin/secrets-scan.js) reuses the exact same
// patterns as this per-edit guard, instead of drifting a second copy.
module.exports.HIGH_CONFIDENCE = HIGH_CONFIDENCE;
module.exports.GENERIC = GENERIC;
module.exports.SOFT_PATH = SOFT_PATH;
