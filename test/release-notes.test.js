'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { composeReleaseNotes, extractReleaseNotes } = require('../scripts/release-notes')

const SAMPLE = [
  '# 変更履歴', '', '## 0.2.0(2027-01-02)', '', '- 追加A', '- 追加B', '', '## 0.1.0(2026-12-06)', '', '最初の版です。', ''
].join('\n')

test('extracts only the section of the requested version', () => {
  assert.equal(extractReleaseNotes(SAMPLE, '0.2.0'), '- 追加A\n- 追加B')
  assert.equal(extractReleaseNotes(SAMPLE, '0.1.0'), '最初の版です。')
})

test('returns null for a version that has no section', () => {
  assert.equal(extractReleaseNotes(SAMPLE, '0.3.0'), null)
  assert.equal(extractReleaseNotes(SAMPLE, '0.2'), null)
})

test('also works with CRLF line endings', () => {
  assert.equal(extractReleaseNotes(SAMPLE.replace(/\n/g, '\r\n'), '0.2.0'), '- 追加A\n- 追加B')
})

test('appends the footer below a separator', () => {
  assert.equal(composeReleaseNotes('- 追加', 'Footer text\r\n'), '- 追加\n\n---\n\nFooter text\n')
  assert.equal(composeReleaseNotes('- 追加', ''), '- 追加\n')
})

test('the CHANGELOG has release notes for the version in package.json', () => {
  const root = path.join(__dirname, '..')
  const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version
  const notes = extractReleaseNotes(fs.readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8'), version)
  assert.ok(notes && notes.length > 20, `CHANGELOG.md needs a "## ${version}" section before this version can be released`)
})
