'use strict'

const fs = require('node:fs')
const path = require('node:path')
const globals = require('globals')

// The renderer is a set of classic scripts loaded one after another by index.html, so their
// top-level functions and constants are shared globals. Collect those names so that every file
// can be linted on its own without reporting them as undefined.
function rendererSharedGlobals () {
  const directory = path.join(__dirname, 'src', 'renderer', 'js')
  const names = {}
  for (const file of fs.readdirSync(directory).filter(name => name.endsWith('.js'))) {
    const source = fs.readFileSync(path.join(directory, file), 'utf8')
    for (const match of source.matchAll(/^(?:async\s+)?function\s+(\w+)/gm)) names[match[1]] = 'readonly'
    for (const match of source.matchAll(/^(?:const|let|var)\s+(\w+)/gm)) names[match[1]] = 'writable'
  }
  return names
}

const rules = {
  'no-undef': 'error',
  'no-unused-vars': ['error', { args: 'none', caughtErrors: 'none', ignoreRestSiblings: true }],
  'no-redeclare': 'error',
  'no-dupe-keys': 'error',
  'no-dupe-args': 'error',
  'no-dupe-else-if': 'error',
  'no-duplicate-case': 'error',
  'no-unreachable': 'error',
  'no-const-assign': 'error',
  'no-func-assign': 'error',
  'no-self-assign': 'error',
  'no-unsafe-finally': 'error',
  'no-loss-of-precision': 'error',
  'use-isnan': 'error',
  'valid-typeof': 'error'
}

module.exports = [
  { ignores: ['node_modules/**', 'dist/**', 'out/**', '**/.jest-cache/**'] },
  {
    files: ['eslint.config.js', 'src/main.js', 'src/main/**/*.js', 'src/lib/**/*.js', 'scripts/**/*.js', 'test/**/*.js'],
    languageOptions: { ecmaVersion: 2023, sourceType: 'commonjs', globals: { ...globals.node } },
    rules
  },
  {
    files: ['src/renderer/preload.js'],
    languageOptions: { ecmaVersion: 2023, sourceType: 'commonjs', globals: { ...globals.node, ...globals.browser } },
    rules
  },
  {
    files: ['src/renderer/js/**/*.js'],
    languageOptions: { ecmaVersion: 2023, sourceType: 'script', globals: { ...globals.browser, module: 'readonly', ...rendererSharedGlobals() } },
    rules: {
      ...rules,
      // Top-level declarations are shared between the scripts, so they cannot be judged per file.
      'no-unused-vars': ['error', { args: 'none', caughtErrors: 'none', ignoreRestSiblings: true, vars: 'local' }],
      'no-redeclare': ['error', { builtinGlobals: false }]
    }
  }
]
