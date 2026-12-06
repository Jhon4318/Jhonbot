'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const Module = require('node:module')
const os = require('node:os')
const path = require('node:path')

const mainDirectory = path.join(__dirname, '..', 'src', 'main')
const moduleNames = fs.readdirSync(mainDirectory).filter(name => name.endsWith('.js')).map(name => name.replace(/\.js$/, '')).sort()

// These modules act at load time (pin the userData folder, install process-wide handlers,
// register app events), so the tests only read their source instead of loading them.
const LOAD_TIME_EFFECTS = new Set(['bootstrap', 'process-guards', 'lifecycle'])

function loadWithElectronStub () {
  const ipcHandlers = new Map()
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'bbc-main-modules-'))
  const electron = {
    app: { getPath: () => userData, setPath () {}, setName () {}, on () {}, quit () {}, whenReady: () => new Promise(() => {}) },
    BrowserWindow: class BrowserWindow {},
    ipcMain: { handle: (channel, handler) => ipcHandlers.set(channel, handler), on () {} },
    dialog: {},
    shell: {},
    safeStorage: {}
  }
  const originalLoad = Module._load
  Module._load = function (request, ...rest) { return request === 'electron' ? electron : originalLoad.call(this, request, ...rest) }
  const loaded = new Map()
  try {
    for (const name of moduleNames) {
      if (!LOAD_TIME_EFFECTS.has(name)) loaded.set(name, require(path.join(mainDirectory, name)))
    }
  } finally {
    Module._load = originalLoad
  }
  return { loaded, ipcHandlers }
}

const { loaded, ipcHandlers } = loadWithElectronStub()

test('every main-process module loads without errors', () => {
  const expected = moduleNames.filter(name => !LOAD_TIME_EFFECTS.has(name))
  assert.deepEqual([...loaded.keys()].sort(), expected)
})

test('every cross-module import points at a value the other module really exports', () => {
  const importPattern = /^const \{([^}]+)\} = require\('\.\/([\w-]+)'\)$/gm
  let checked = 0
  for (const name of moduleNames) {
    const source = fs.readFileSync(path.join(mainDirectory, name + '.js'), 'utf8')
    for (const match of source.matchAll(importPattern)) {
      const target = match[2]
      assert.ok(moduleNames.includes(target), `${name}.js requires missing module ./${target}`)
      const exported = loaded.get(target)
      assert.ok(exported, `${name}.js requires ./${target}, which has load-time effects and must not be imported`)
      for (const entry of match[1].split(',')) {
        const imported = entry.trim().split(':')[0].trim()
        assert.notEqual(exported[imported], undefined, `${name}.js imports ${imported} from ./${target}, but it is not exported (or the modules depend on each other in a circle)`)
        checked++
      }
    }
  }
  assert.ok(checked > 100, 'expected to verify the cross-module imports')
})

test('shared state keeps the objects the other modules destructure from it', () => {
  const state = loaded.get('state')
  for (const name of ['bots', 'pendingWorldSelections', 'pendingServerKeyApprovals']) assert.ok(state[name] instanceof Map, `state.${name} must be a Map`)
  assert.ok(Array.isArray(state.logBuffer))
  for (const name of ['mainWindow', 'settings', 'settingsSaveQueue', 'diagnosticLogPath', 'userDataPathMigration']) assert.ok(name in state, `state.${name} must exist`)
  assert.deepEqual(Object.keys(loaded.get('constants')).sort(), ['APP_VERSION', 'MAX_LOGS', 'MC_VERSION', 'PACKAGE'])
})

test('the IPC module registers a handler for every channel it declares', () => {
  const source = fs.readFileSync(path.join(mainDirectory, 'ipc.js'), 'utf8')
  const declared = Array.from(source.matchAll(/ipcMain\.handle\('([^']+)'/g), match => match[1])
  assert.ok(declared.length >= 40, 'expected the IPC channels to be declared in ipc.js')
  assert.equal(new Set(declared).size, declared.length, 'IPC channels must not be declared twice')
  assert.deepEqual([...ipcHandlers.keys()].sort(), [...declared].sort())
})

test('the entry point loads the main-process modules in a safe order', () => {
  const entry = fs.readFileSync(path.join(__dirname, '..', 'src', 'main.js'), 'utf8')
  const order = Array.from(entry.matchAll(/require\('\.\/main\/([\w-]+)'\)/g), match => match[1])
  assert.deepEqual(order, ['bootstrap', 'diagnostics', 'process-guards', 'ipc', 'lifecycle'])
})
