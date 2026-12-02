'use strict'

// Runs `node --check` on every JavaScript file under src/, scripts/ and test/.
// New files are picked up automatically, so package.json does not need a
// hand-maintained list of files.

const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const root = path.join(__dirname, '..')
const targets = ['src', 'scripts', 'test']

function collectJavaScript (directory) {
  const files = []
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue
    const fullPath = path.join(directory, entry.name)
    if (entry.isDirectory()) files.push(...collectJavaScript(fullPath))
    else if (entry.isFile() && entry.name.endsWith('.js')) files.push(fullPath)
  }
  return files
}

const files = targets
  .map(name => path.join(root, name))
  .filter(directory => fs.existsSync(directory))
  .flatMap(collectJavaScript)
  .sort()

const failures = []
for (const file of files) {
  const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' })
  if (result.status !== 0) {
    failures.push({ file: path.relative(root, file), output: (result.stderr || result.stdout || '').trim() })
  }
}

if (failures.length > 0) {
  for (const failure of failures) console.error(`Syntax error in ${failure.file}\n${failure.output}\n`)
  console.error(`${failures.length} of ${files.length} JavaScript files failed the syntax check.`)
  process.exit(1)
}

console.log(`Syntax check passed for ${files.length} JavaScript files.`)
