'use strict';
// PreToolUse(Write|Edit|MultiEdit): editing linter/formatter configs requires
// confirmation. Goal: the agent should fix the code, not weaken the rules.

const path = require('path');

const PROTECTED = new Set([
  '.eslintrc', '.eslintrc.js', '.eslintrc.cjs', '.eslintrc.json', '.eslintrc.yaml', '.eslintrc.yml',
  'eslint.config.js', 'eslint.config.mjs', 'eslint.config.cjs', 'eslint.config.ts',
  '.prettierrc', '.prettierrc.js', '.prettierrc.cjs', '.prettierrc.json', '.prettierrc.yaml', '.prettierrc.yml', '.prettierrc.toml',
  'prettier.config.js', 'prettier.config.mjs', 'prettier.config.cjs',
  'biome.json', 'biome.jsonc',
  '.stylelintrc', '.stylelintrc.js', '.stylelintrc.json', '.stylelintrc.yaml', '.stylelintrc.yml',
  'ruff.toml', '.ruff.toml',
  '.editorconfig',
  'commitlint.config.js',
]);

module.exports.run = function run(input) {
  const file = input.tool_input && input.tool_input.file_path;
  if (!file) return null;
  const base = path.basename(String(file)).toLowerCase();
  if (!PROTECTED.has(base)) return null;
  return {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'ask',
      permissionDecisionReason:
        'Editing linter/formatter config (' + base + '). Fix the code instead of ' +
        'weakening the rules; proceed only if this config change is intentional.',
    },
  };
};
