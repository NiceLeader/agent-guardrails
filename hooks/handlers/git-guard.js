'use strict';
// PreToolUse(Bash): ask before DESTRUCTIVE git operations - the live
// counterpart to audit-report's after-the-fact ⚠ risky flags. Matters most in
// auto/unattended sessions (defaultMode: auto), where nothing else pauses a
// history-rewriting or work-discarding command.
//
// Decision is ASK, never deny: these commands are sometimes exactly right
// (this repo's own history proves it) - the point is a deliberate pause, not
// a wall. Fail-open like every handler.

// Each pattern names what it guards; --force-with-lease is deliberately NOT
// matched (it is the safe variant and should stay frictionless).
const DESTRUCTIVE = [
  { id: 'reset-hard', re: /\bgit\s+[^|;&\n]*\breset\s+(--hard|--merge)\b/ },
  { id: 'force-push', re: /\bgit\s+[^|;&\n]*\bpush\b[^|;&\n]*(\s-f\b|\s--force\b(?!-with-lease))/ },
  { id: 'clean-force', re: /\bgit\s+[^|;&\n]*\bclean\s+[^|;&\n]*-[a-zA-Z]*[fF]/ },
  { id: 'checkout-discard', re: /\bgit\s+[^|;&\n]*\bcheckout\s+(--|\.)(\s|$)/ },
  { id: 'restore-discard', re: /\bgit\s+[^|;&\n]*\brestore\b(?![^|;&\n]*--staged)[^|;&\n]*/ },
  { id: 'branch-force-delete', re: /\bgit\s+[^|;&\n]*\bbranch\s+[^|;&\n]*-D\b/ },
  { id: 'stash-drop', re: /\bgit\s+[^|;&\n]*\bstash\s+(drop|clear)\b/ },
  { id: 'history-rewrite', re: /\bgit\s+[^|;&\n]*\b(filter-branch|filter-repo|reflog\s+expire)\b/ },
];

module.exports.DESTRUCTIVE = DESTRUCTIVE;

module.exports.run = function run(input) {
  const cmd = input && input.tool_input && input.tool_input.command;
  if (!cmd || typeof cmd !== 'string') return null;
  if (!/\bgit\b/.test(cmd)) return null; // fast path: not git at all

  for (const p of DESTRUCTIVE) {
    if (p.re.test(cmd)) {
      return {
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'ask',
          permissionDecisionReason:
            'Destructive git operation (' + p.id + ') - this discards work or rewrites ' +
            'history irreversibly. Confirm it is intentional (your audit trail will flag it either way).',
        },
      };
    }
  }
  return null;
};
