'use strict'

// Prints the CHANGELOG.md section of one version (used as the GitHub release notes).
//   node scripts/release-notes.js 0.1.0 [--footer .github/release-footer.md] [--out release-notes.md]
// With --out the text is written to a UTF-8 file instead of standard output, which avoids console
// encoding problems on Windows.

const fs = require('node:fs')
const path = require('node:path')

function extractReleaseNotes (changelog, version) {
  const lines = changelog.replace(/\r\n/g, '\n').split('\n')
  const heading = /^## (\d+\.\d+\.\d+)(?![\d.])/
  const start = lines.findIndex(line => { const match = heading.exec(line); return match && match[1] === version })
  if (start < 0) return null
  let end = lines.findIndex((line, index) => index > start && /^## /.test(line))
  if (end < 0) end = lines.length
  return lines.slice(start + 1, end).join('\n').trim()
}

function composeReleaseNotes (notes, footer) {
  return footer ? `${notes}\n\n---\n\n${footer.replace(/\r\n/g, '\n').trim()}\n` : `${notes}\n`
}

function parseArguments (argv) {
  const options = { version: argv[0], footer: null, out: null }
  for (let index = 1; index < argv.length; index++) {
    if (argv[index] === '--footer') options.footer = argv[++index]
    else if (argv[index] === '--out') options.out = argv[++index]
    else throw new Error(`Unknown argument: ${argv[index]}`)
  }
  return options
}

function main () {
  let options
  try { options = parseArguments(process.argv.slice(2)) } catch (error) { console.error(error.message); process.exit(2) }
  if (!/^\d+\.\d+\.\d+$/.test(options.version || '')) {
    console.error('Usage: node scripts/release-notes.js <version> [--footer <file>] [--out <file>]   (for example 0.1.0)')
    process.exit(2)
  }
  const changelog = fs.readFileSync(path.join(__dirname, '..', 'CHANGELOG.md'), 'utf8')
  const notes = extractReleaseNotes(changelog, options.version)
  if (!notes) {
    console.error(`CHANGELOG.md has no "## ${options.version}" section with content.`)
    process.exit(1)
  }
  const text = composeReleaseNotes(notes, options.footer ? fs.readFileSync(options.footer, 'utf8') : '')
  if (options.out) fs.writeFileSync(options.out, text, 'utf8')
  else process.stdout.write(text)
}

if (require.main === module) main()

module.exports = { composeReleaseNotes, extractReleaseNotes }
