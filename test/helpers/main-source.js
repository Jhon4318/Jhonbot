'use strict'

// Several tests assert on the Electron main-process source text. The main process
// is split across src/main.js (entry point) and src/main/*.js, so those tests read
// the concatenation of all of them instead of a single file. Line endings are normalised to
// LF because a Windows checkout (autocrlf) turns them into CRLF.

const fs = require('node:fs')
const path = require('node:path')

const srcDirectory = path.join(__dirname, '..', '..', 'src')

function readMainSource () {
  const moduleDirectory = path.join(srcDirectory, 'main')
  const moduleFiles = fs.readdirSync(moduleDirectory)
    .filter(name => name.endsWith('.js'))
    .sort()
    .map(name => path.join(moduleDirectory, name))
  return [path.join(srcDirectory, 'main.js'), ...moduleFiles]
    .map(file => fs.readFileSync(file, 'utf8'))
    .join('\n')
    .replace(/\r\n/g, '\n')
}

module.exports = { readMainSource }
