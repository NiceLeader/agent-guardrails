'use strict';
// PreToolUse(Write|Edit|MultiEdit): warns before a CLAUDE.md (or CLAUDE.local.md)
// grows past a line budget. Long instruction files eat context and lower rule
// adherence - the 2026 guidance is to keep CLAUDE.md lean (~200 lines) and split
// or trim rather than append. Threshold via GUARD_CLAUDE_MD_MAX (default 200).
//
// Non-naggy: only asks when the resulting file BOTH exceeds the budget AND grows
// (a shrink or no-growth edit is silent). fail-open: if the result size can't be
// computed cleanly, do nothing.

const fs = require('fs');
const path = require('path');

const NAME = /^CLAUDE(?:\.local)?\.md$/i;

function lineCount(s) {
  return s ? s.split(/\r?\n/).length : 0;
}

function readIfExists(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch { return ''; }
}

function applyEdit(text, oldStr, newStr, all) {
  if (typeof oldStr !== 'string' || typeof newStr !== 'string') return text;
  if (all) return text.split(oldStr).join(newStr);
  const i = text.indexOf(oldStr);
  return i < 0 ? text : text.slice(0, i) + newStr + text.slice(i + oldStr.length);
}

// Returns the file text AFTER this tool call, or null if it can't be determined.
function resultText(tool, ti, current) {
  if (tool === 'Write') return typeof ti.content === 'string' ? ti.content : null;
  if (tool === 'Edit') return applyEdit(current, ti.old_string, ti.new_string, ti.replace_all);
  if (tool === 'MultiEdit' && Array.isArray(ti.edits)) {
    let t = current;
    for (const e of ti.edits) t = applyEdit(t, e.old_string, e.new_string, e.replace_all);
    return t;
  }
  return null;
}

module.exports.run = function run(input) {
  const ti = input.tool_input;
  const file = ti && ti.file_path;
  if (!file || !NAME.test(path.basename(String(file)))) return null;

  const current = readIfExists(String(file));
  const after = resultText(input.tool_name, ti, current);
  if (after == null) return null;

  const max = Number(process.env.GUARD_CLAUDE_MD_MAX || 200);
  if (!Number.isFinite(max) || max <= 0) return null;

  const newLines = lineCount(after);
  const oldLines = lineCount(current);
  // only nag when over budget AND growing
  if (newLines <= max || newLines <= oldLines) return null;

  return {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'ask',
      permissionDecisionReason:
        'This ' + path.basename(String(file)) + ' would be ' + newLines + ' lines (budget ' + max +
        '). Long instruction files eat context and lower rule adherence - trim or split ' +
        'into focused files instead of appending. Proceed only if this growth is intentional.',
    },
  };
};
