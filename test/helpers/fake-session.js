'use strict'

// A fake Bedrock session for testing connectBot and joinGuestBot without a network:
// a fake Mineflayer agent (createBot is replaced), a stubbed `electron` module and a
// virtual clock. Tests drive the agent by firing the events the real library would emit.
//
//   const session = createFakeSession()
//   beforeEach(() => session.install())     // fake timers, Date and Math.random for the test
//   afterEach(() => session.uninstall())
//   const bot = await session.newServerBot('Alpha')
//   const agent = await session.spawn(bot)
//   session.fire(agent, 'kicked', 'reason')
//   await session.advance(60000)

const crypto = require('node:crypto')
const EventEmitter = require('node:events')
const fs = require('node:fs')
const Module = require('node:module')
const os = require('node:os')
const path = require('node:path')

const root = path.join(__dirname, '..', '..')
const START = Date.UTC(2026, 11, 1, 0, 0, 0)

function createFakeSession () {
  const realSetTimeout = global.setTimeout
  const realSetInterval = global.setInterval
  const realClearTimeout = global.clearTimeout
  const realClearInterval = global.clearInterval
  const RealDate = Date
  const realRandom = Math.random
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'bbc-fake-session-'))

  // ----- virtual clock -----
  let now = START
  let sequence = 0
  let timers = []
  let rngState = 123456789
  const createTimer = (fn, ms, args, interval) => {
    const timer = { id: ++sequence, at: now + Math.max(0, Number(ms) || 0), fn, args, interval, cleared: false, ref () { return this }, unref () { return this }, hasRef () { return true }, refresh () { return this } }
    timers.push(timer)
    return timer
  }
  class FakeDate extends RealDate {
    constructor (...args) { if (args.length === 0) super(now); else super(...args) }
    static now () { return now }
  }
  const fakeTimers = {
    setTimeout: (fn, ms, ...args) => createTimer(fn, ms, args, null),
    setInterval: (fn, ms, ...args) => createTimer(fn, ms, args, Math.max(1, Number(ms) || 1)),
    clearTimeout: timer => { if (timer && typeof timer === 'object') timer.cleared = true }
  }
  const flush = async () => { for (let i = 0; i < 4; i++) await new Promise(resolve => realSetTimeout(resolve, 2)) }
  async function advance (ms) {
    const target = now + ms
    for (;;) {
      timers = timers.filter(timer => !timer.cleared)
      const due = timers.filter(timer => timer.at <= target).sort((a, b) => a.at - b.at || a.id - b.id)[0]
      if (!due) break
      now = due.at
      if (due.interval) due.at = now + due.interval
      else due.cleared = true
      try {
        const result = due.fn(...due.args)
        if (result && typeof result.then === 'function') result.catch(() => {})
      } catch {}
      await flush()
    }
    now = target
    await flush()
  }

  // ----- recording -----
  const session = { calls: [], sent: [], agents: [], specs: [] }
  const log = (...entry) => session.calls.push(entry)
  const fire = (emitter, event, ...args) => { emitter.emit(event, ...args) }

  class LoggedEmitter extends EventEmitter {
    constructor (name) { super(); Object.defineProperty(this, '__name', { value: name, enumerable: false }) }
    on (event, listener) { log('listen', this.__name, String(event)); return super.on(event, listener) }
  }
  const jwt = require(require.resolve('jsonwebtoken', { paths: [path.dirname(require.resolve('bedrock-protocol'))] }))
  const keyPair = crypto.generateKeyPairSync('ec', { namedCurve: 'P-384' })

  class FakeView extends LoggedEmitter {
    constructor (id, label, spec) { super('view'); this.id = id; this.label = label; this.closed = false; this.spec = spec || {} }
    login (tokens) {
      log('view.login', this.id, Object.keys(tokens).sort())
      if (this.spec.loginThrows) throw new Error(this.spec.loginThrows)
      return { subClientId: this.id, byteLength: 321 }
    }

    close (reason) { log('view.close', this.id, String(reason)); this.closed = true }
  }
  class FakeClient extends LoggedEmitter {
    constructor (spec) {
      super('client')
      this.options = { version: 'bedrock_1.26.60' }
      if (!spec.noSubclientApi) { this.sendBuffer = () => {}; this.readPacket = () => {} }
      this.multiplayerToken = spec.noTokens ? undefined : jwt.sign({ mid: 'playfab-1' }, 'secret')
      this.clientUserChain = jwt.sign({ Foo: 1 }, 'secret')
      this.clientIdentityChain = 'chain-1'
      this.accessToken = []
      this.ecdhKeyPair = keyPair
      this.clientX509 = 'x509-base64'
      this.createSubClient = (id, label) => {
        log('createSubClient', id, label)
        return new FakeView(id, label, spec.view)
      }
    }

    disconnect (reason) { log('client.disconnect', String(reason)) }
    close () { log('client.close') }
  }
  class FakeAgent extends LoggedEmitter {
    constructor (client, options, spec) {
      super('agent')
      this._client = client
      this.username = options.username
      this._bedrockWorldSupport = { supported: true }
      this.spec = spec
      this.inventory = { slots: [] }
    }

    loadPlugin () {
      log('loadPlugin')
      if (this.spec.pluginThrows) throw new Error(this.spec.pluginThrows)
      this.pathfinder = { setMovements () {} }
    }
  }
  const fakeMineflayer = {
    createBot (options) {
      const spec = session.specs.shift() || {}
      log('createBot', Object.keys(options).sort())
      if (spec.createThrows) throw new Error(spec.createThrows)
      const client = options.client || new FakeClient(spec)
      const agent = new FakeAgent(client, options, spec)
      session.agents.push(agent)
      session.lastCreateOptions = options
      return agent
    }
  }
  const electron = {
    app: { getPath: name => { const folder = path.join(userData, name); fs.mkdirSync(folder, { recursive: true }); return folder }, setPath () {}, setName () {}, on () {}, quit () {}, whenReady: () => new Promise(() => {}) },
    BrowserWindow: class {},
    ipcMain: { handle () {}, on () {} },
    dialog: {},
    shell: {},
    safeStorage: { isEncryptionAvailable: () => true, encryptString: value => Buffer.from('enc:' + value), decryptString: buffer => buffer.toString().slice(4) }
  }

  // ----- load the real modules against the fakes -----
  const originalLoad = Module._load
  Module._load = function (request, ...rest) {
    if (request === 'electron') return electron
    if (request === 'mineflayer') return fakeMineflayer
    return originalLoad.call(this, request, ...rest)
  }
  let modules
  try {
    const load = name => require(path.join(root, 'src', 'main', name))
    modules = {
      state: load('state'),
      connection: load('connection'),
      guests: load('guests'),
      bots: load('bots'),
      serverProfiles: load('server-profiles')
    }
  } finally {
    Module._load = originalLoad
  }
  const { state } = modules
  state.mainWindow = {
    isDestroyed: () => false,
    webContents: { isDestroyed: () => false, send: (channel, payload) => session.sent.push([channel, JSON.parse(JSON.stringify(payload, (key, value) => typeof value === 'bigint' ? String(value) : value))]) }
  }

  // ----- public API -----
  function reset () {
    timers = []
    now = START
    state.bots.clear()
    state.pendingWorldSelections.clear()
    state.pendingServerKeyApprovals.clear()
    state.logBuffer.length = 0
    state.settings = { servers: [], bots: [], trustedServerKeys: {}, installedMods: [] }
    session.calls.length = 0
    session.sent.length = 0
    session.agents.length = 0
    session.specs.length = 0
    session.lastCreateOptions = null
  }
  function install () {
    reset()
    global.setTimeout = fakeTimers.setTimeout
    global.setInterval = fakeTimers.setInterval
    global.clearTimeout = global.clearInterval = fakeTimers.clearTimeout
    global.Date = FakeDate
    Math.random = () => { rngState = (rngState * 1664525 + 1013904223) % 4294967296; return rngState / 4294967296 }
  }
  function uninstall () {
    global.setTimeout = realSetTimeout
    global.setInterval = realSetInterval
    global.clearTimeout = realClearTimeout
    global.clearInterval = realClearInterval
    global.Date = RealDate
    Math.random = realRandom
  }

  async function newBot (label, extra = {}) {
    const bot = state.bots.get(modules.bots.addBot({ label }).id)
    bot.accountStatus = 'authenticated'
    bot.authflow = { fake: true }
    Object.assign(bot, extra)
    await flush()
    return bot
  }
  const addServer = (mode = 'raknet') => modules.serverProfiles.addServerProfile({ label: 'Local', host: '127.0.0.1', port: 19132, mode })
  async function newServerBot (label, extra = {}) {
    const server = addServer()
    return newBot(label, { targetType: 'server', targetId: server.id, ...extra })
  }
  // Connect a Bot and let the fake server walk it through login, start_game and spawn.
  async function spawn (bot, options = {}) {
    const pending = modules.connection.connectBot(bot.id, options)
    await flush()
    const agent = session.agents[session.agents.length - 1]
    fire(agent._client, 'session', { name: 'AlphaPlayer', uuid: 'uuid-1' })
    fire(agent, 'connect')
    fire(agent, 'login')
    fire(agent._client, 'packet', { data: { name: 'network_settings', params: { compression_algorithm: 'snappy', compression_threshold: 256 } } })
    fire(agent._client, 'start_game', { movement_authority: 'server', current_tick: 123n })
    fire(agent._client, 'level_chunk')
    fire(agent._client, 'level_chunk')
    fire(agent._client, 'subchunk')
    fire(agent, 'spawn')
    await pending
    await flush()
    return agent
  }
  function statusFlow (botId) {
    const flow = []
    for (const [channel, payload] of session.sent) {
      if (channel !== 'bot:updated' || payload.id !== botId) continue
      if (flow[flow.length - 1] !== payload.status) flow.push(payload.status)
    }
    return flow
  }
  // The "listen" calls recorded between the nth createBot call (1-based) and the next one.
  function listenerOrder (createIndex) {
    const order = []
    let created = 0
    for (const entry of session.calls) {
      if (entry[0] === 'createBot') { created++; if (created > createIndex) break }
      if (entry[0] === 'listen' && created === createIndex) order.push(`${entry[1]}:${entry[2]}`)
    }
    return order
  }
  const chatMessagesFor = botId => session.sent.filter(([channel, payload]) => channel === 'bot:chat-message' && payload.botId === botId).map(([, payload]) => payload.message)
  const createBotCalls = () => session.calls.filter(entry => entry[0] === 'createBot').length

  Object.assign(session, {
    ...modules, state, install, uninstall, reset, flush, advance, fire, newBot, newServerBot, addServer, spawn, statusFlow, listenerOrder, chatMessagesFor, createBotCalls,
    queueSpec: spec => session.specs.push(spec),
    cleanup: () => fs.rmSync(userData, { recursive: true, force: true })
  })
  return session
}

module.exports = { createFakeSession }
