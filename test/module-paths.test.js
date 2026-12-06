'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const root = path.join(__dirname, '..')

function listFiles (directory, extension) {
  const files = []
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue
    const fullPath = path.join(directory, entry.name)
    if (entry.isDirectory()) files.push(...listFiles(fullPath, extension))
    else if (entry.name.endsWith(extension)) files.push(fullPath)
  }
  return files
}

const sourceFiles = ['src', 'scripts', 'test'].flatMap(name => listFiles(path.join(root, name), '.js'))

function resolvesFrom (directory, specifier) {
  const target = path.resolve(directory, specifier)
  return [target, target + '.js', target + '.json', path.join(target, 'index.js')].some(candidate => fs.existsSync(candidate) && fs.statSync(candidate).isFile())
}

test('every relative require() and require.resolve() points at an existing file', () => {
  let checked = 0
  for (const file of sourceFiles) {
    const source = fs.readFileSync(file, 'utf8')
    const isTest = file.startsWith(path.join(root, 'test') + path.sep)
    for (const match of source.matchAll(/require(?:\.resolve)?\(\s*'(\.{1,2}\/[^']+)'\s*\)/g)) {
      // Some tests write fixture files whose contents contain require() text; only check real imports.
      if (isTest && !match[1].startsWith('../') && !match[1].startsWith('./helpers/')) continue
      assert.ok(resolvesFrom(path.dirname(file), match[1]), `${path.relative(root, file)} requires '${match[1]}', which does not exist`)
      checked++
    }
  }
  assert.ok(checked > 150, 'expected to check the relative requires')
})

test('path.join(__dirname, ...) references with literal segments point at existing files', () => {
  let checked = 0
  for (const file of sourceFiles.filter(name => name.startsWith(path.join(root, 'src')))) {
    const source = fs.readFileSync(file, 'utf8')
    for (const match of source.matchAll(/path\.join\(__dirname((?:,\s*'[^']*')+)\)/g)) {
      const segments = Array.from(match[1].matchAll(/'([^']*)'/g), part => part[1])
      assert.ok(fs.existsSync(path.join(path.dirname(file), ...segments)), `${path.relative(root, file)} refers to ${segments.join('/')}, which does not exist next to it`)
      checked++
    }
  }
  assert.ok(checked >= 2, 'expected the window to reference the preload script and index.html')
})

test('index.html only references scripts and stylesheets that exist', () => {
  const rendererDirectory = path.join(root, 'src', 'renderer')
  const html = fs.readFileSync(path.join(rendererDirectory, 'index.html'), 'utf8')
  const references = [...Array.from(html.matchAll(/<script[^>]*\ssrc="([^"]+)"/g), match => match[1]), ...Array.from(html.matchAll(/<link[^>]*\shref="([^"]+)"/g), match => match[1])]
  assert.ok(references.length >= 3)
  for (const reference of references) assert.ok(fs.existsSync(path.join(rendererDirectory, reference)), `index.html references ${reference}, which does not exist`)
})
