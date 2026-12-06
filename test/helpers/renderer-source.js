'use strict'

// The renderer is a set of classic scripts loaded in the order given by index.html.
// Tests that assert on the renderer source read the application scripts concatenated
// in that same order (the two small helper libraries have their own tests). Line endings are
// normalised to LF because a Windows checkout (autocrlf) turns them into CRLF.

const fs = require('node:fs')
const path = require('node:path')

const rendererDirectory = path.join(__dirname, '..', '..', 'src', 'renderer')
const LIBRARY_SCRIPTS = new Set(['js/control-keys.js', 'js/item-textures.js'])

function rendererScriptPaths () {
  const html = fs.readFileSync(path.join(rendererDirectory, 'index.html'), 'utf8')
  return Array.from(html.matchAll(/<script[^>]*\ssrc="([^"]+)"/g), match => match[1])
}

function readRendererSource () {
  return rendererScriptPaths()
    .filter(script => !LIBRARY_SCRIPTS.has(script))
    .map(script => fs.readFileSync(path.join(rendererDirectory, script), 'utf8'))
    .join('\n')
    .replace(/\r\n/g, '\n')
}

function rendererStylesheetPaths () {
  const html = fs.readFileSync(path.join(rendererDirectory, 'index.html'), 'utf8')
  return Array.from(html.matchAll(/<link[^>]*rel="stylesheet"[^>]*\shref="([^"]+)"/g), match => match[1])
}

// The stylesheets are loaded in the order given by index.html; later files override earlier ones.
function readStyles () {
  return rendererStylesheetPaths().map(sheet => fs.readFileSync(path.join(rendererDirectory, sheet), 'utf8')).join('\n').replace(/\r\n/g, '\n')
}

module.exports = { readRendererSource, readStyles, rendererScriptPaths, rendererStylesheetPaths }
