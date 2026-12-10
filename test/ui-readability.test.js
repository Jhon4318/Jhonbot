'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { readStyles } = require('./helpers/renderer-source')

const stylesheetDirectory = path.join(__dirname, '..', 'src', 'renderer', 'css')
const polish = fs.readFileSync(path.join(stylesheetDirectory, '11-dashboard-polish.css'), 'utf8').replace(/\r\n/g, '\n')

function luminance (hex) {
  const channels = [1, 3, 5].map(index => parseInt(hex.slice(index, index + 2), 16) / 255)
  const [r, g, b] = channels.map(value => value <= 0.03928 ? value / 12.92 : Math.pow((value + 0.055) / 1.055, 2.4))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
function contrast (first, second) {
  const [a, b] = [luminance(first), luminance(second)]
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
}
function declaration (selector, property) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const rule = new RegExp(`${escaped}\\s*\\{([^}]*)\\}`).exec(polish)
  assert.ok(rule, `${selector} must be defined in 11-dashboard-polish.css`)
  const found = new RegExp(`${property}\\s*:\\s*([^;]+);`).exec(rule[1])
  assert.ok(found, `${selector} must set ${property}`)
  return found[1].trim()
}

test('every font size is defined through the shared --font-scale variable and is at least 10px before scaling', () => {
  const styles = readStyles()
  const sizes = Array.from(styles.matchAll(/font-size\s*:\s*([^;}]+)/g), match => match[1].trim())
  assert.ok(sizes.length > 250, 'expected the stylesheets to declare their font sizes')
  for (const size of sizes) {
    const scaled = /^calc\((\d+(?:\.\d+)?)px \* var\(--font-scale, 1\)\)(?:\s*!important)?$/.exec(size)
    if (scaled) assert.ok(Number(scaled[1]) >= 10, `font size ${size} is below 10px`)
    else assert.ok(!/^\d+(?:\.\d+)?px/.test(size), `font size ${size} bypasses --font-scale`)
  }
})

test('smaller windows shrink the text through one variable instead of scattered overrides', () => {
  const scales = Array.from(polish.matchAll(/--font-scale:\s*([\d.]+)/g), match => Number(match[1]))
  assert.deepEqual(scales, [1, 0.88, 0.76])
})

test('white text on the primary and join buttons reaches the WCAG AA contrast ratio', () => {
  const primary = declaration('.primary-button', 'background').match(/#[0-9a-f]{6}/gi)
  const join = declaration('.join-button:not(:disabled)', 'background').match(/#[0-9a-f]{6}/gi)
  for (const stop of [...primary, ...join]) assert.ok(contrast('#ffffff', stop) >= 4.5, `white on ${stop} is below 4.5:1`)
})

test('disabled buttons are flat and dark but still readable', () => {
  const background = declaration('button:disabled', 'background').replace(/\s*!important/, '')
  const color = declaration('button:disabled', 'color').replace(/\s*!important/, '')
  assert.ok(contrast(color, background) >= 4.5, `${color} on ${background} is below 4.5:1`)
})

test('small grey texts use colours that stay readable on the dark background', () => {
  assert.ok(contrast(declaration('.brand-subtitle', 'color'), '#181d29') >= 4.5)
})

test('the notification sits in the top bar and never over the chat input', () => {
  const toast = polish.slice(polish.indexOf('.toast {'), polish.indexOf('}', polish.indexOf('.toast {')))
  assert.match(toast, /top:\s*10px/)
  assert.match(toast, /bottom:\s*auto/)
  assert.doesNotMatch(toast, /bottom:\s*\d/)
})

test('the registered Bot and destination lists fit the window by measuring, not by a fixed page size', () => {
  const helpers = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'js', 'ui-helpers.js'), 'utf8')
  assert.match(helpers, /function fitListRows \(\)/)
  assert.match(helpers, /panel\.scrollHeight <= panel\.clientHeight/)
  const lists = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'js', 'bots-and-servers.js'), 'utf8')
  assert.doesNotMatch(lists, /const pageSize\s*=\s*3/)
})
