'use strict'

const { randomUUID } = require('node:crypto')
const mineflayer = require('mineflayer')
const { pathfinder } = require('mineflayer-pathfinder')
const { nextGuestSubClientId, resolveGuestLabel } = require('../lib/guest-naming')
const { MAX_SUB_CLIENTS, createGuestLoginTokens, createSubClientLoginDispatcher } = require('../lib/subclients')
const { getReconnectableGuestBots, captureModuleResumeState } = require('../lib/reconnect-policy')
const { safeErrorMessage } = require('../lib/runtime-guards')
const { validateSkinLoginData } = require('../lib/skin-login')
const { MC_VERSION } = require('./constants')
const state = require('./state')
const { bots } = state
const { createBotRecord, publicBot, publishBot, setBotStatus } = require('./bot-records')
const { applyBotMovementMode, installBotDimensionSync, preparePathfinder } = require('./controls')
const { describeFailure, diagnosticValue, writeDiagnosticLog } = require('./diagnostics')
const { publishBotInventory } = require('./inventory')
const { pushLog, send } = require('./messaging')
const { scheduleBotModuleResume, stopBotModules } = require('./mods')
const { saveSettings } = require('./settings-store')
const { registerChatListeners, registerInventoryPacketListeners, registerPacketCounters, registerWorldListeners } = require('./agent-events')

async function addGuestBot (parentBotId, input) {
  const parent = bots.get(parentBotId)
  if (!parent) throw new Error('親Botが見つかりません。')
  if (parent.parentBotId) throw new Error('ゲストBotに別のゲストBotを追加することはできません。')
  const allBots = Array.from(bots.values())
  const subClientId = nextGuestSubClientId(allBots, parent.id, MAX_SUB_CLIENTS)
  if (subClientId == null) throw new Error('1アカウントに追加できるゲストBotは最大3体です。')

  // Tsukuyomi's guestKey convention: <parent name> (1), (2), or (3).
  // An explicitly entered name overrides the generated seat name.
  const label = resolveGuestLabel(parent.label, subClientId, input?.label)
  const guest = createBotRecord({
    id: randomUUID(),
    label,
    targetType: parent.targetType,
    targetId: parent.targetId,
    networkId: parent.networkId,
    worldName: parent.worldName,
    movementMode: parent.movementMode,
    parentBotId: parent.id,
    subClientId
  })
  guest.accountStatus = 'shared'
  bots.set(guest.id, guest)
  await saveSettings()
  pushLog(`${guest.label}: ${parent.label}のアカウントにゲストBotとして登録しました (SubClient ${subClientId}/3)。`, 'success', guest.id)
  publishBot(guest)
  publishBot(parent)

  // Registration is separate from joining. The selected guest exposes its own
  // connect button in the Bot operation panel so the user controls when it enters.
  return publicBot(guest)
}

async function waitForGuestConnectionRelease (guest, timeoutMs = 8000) {
  const waitUntilReleased = async deadline => {
    while (Date.now() < deadline) {
      if (guest.manualDisconnect || guest.autoReconnectEligible !== true) return false
      if (!guest.agent && !guest.client && !guest.connectionStarting) return true
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    return !guest.agent && !guest.client && !guest.connectionStarting &&
      guest.manualDisconnect !== true && guest.autoReconnectEligible === true
  }

  if (await waitUntilReleased(Date.now() + timeoutMs)) return true
  if (guest.manualDisconnect || guest.autoReconnectEligible !== true) return false
  try { guest.client?.close?.('Parent Bot automatic reconnect cleanup') } catch {}
  return waitUntilReleased(Date.now() + 4000)
}

async function reconnectGuestBots (parent) {
  if (!parent || parent.parentBotId || parent.status !== 'connected' || !parent.client) return
  const guests = getReconnectableGuestBots(Array.from(bots.values()), parent.id)
  for (const guest of guests) {
    const released = await waitForGuestConnectionRelease(guest)
    if (!released) {
      if (guest.autoReconnectEligible && !guest.manualDisconnect) {
        pushLog(`${guest.label}: 前回のSubClient接続が終了しなかったため、自動再参加を見送りました。`, 'warning', guest.id)
      }
      continue
    }
    if (guest.autoReconnectEligible !== true || guest.manualDisconnect) continue
    try {
      await joinGuestBot(parent, guest, { reconnect: true })
    } catch (error) {
      guest.hadError = true
      guest.lastError = safeErrorMessage(error)
      setBotStatus(guest, 'error', { lastError: guest.lastError })
      pushLog(`${guest.label}: 親Botへのゲスト接続に失敗しました: ${describeFailure(error)}`, 'warning', guest.id)
    }
    await new Promise(resolve => setTimeout(resolve, 250))
  }
}

function createGuestAgent (parent, guest, subClientId) {
  let view = null
  let agent
  let dispatchSubClientLogin
  try {
    const tokens = createGuestLoginTokens(parent.client)
    dispatchSubClientLogin = createSubClientLoginDispatcher(tokens)
    view = parent.client.createSubClient(subClientId, guest.label)
    agent = mineflayer.createBot({
      edition: 'bedrock',
      version: parent.client.options?.version || MC_VERSION,
      username: guest.label,
      client: view,
      skinData: guest.skinFallbackActive ? undefined : (guest.skinData ? validateSkinLoginData(guest.skinData) : undefined),
      hideErrors: false,
      logErrors: false,
      respawn: true
    })
  } catch (error) {
    try { view?.close('Guest bot creation failed') } catch {}
    guest.connectionStarting = false
    guest.hadError = true
    guest.lastError = safeErrorMessage(error)
    setBotStatus(guest, 'error', { lastError: guest.lastError })
    throw error
  }
  return { view, agent, dispatchSubClientLogin }
}

function attachGuestAgent (guest, agent, view) {
  guest.agent = agent
  applyBotMovementMode(guest, agent)
  guest.client = view
  try {
    installBotDimensionSync(guest, agent)
  } catch (error) {
    try { view.close('Dimension synchronization initialization failed') } catch {}
    guest.agent = null
    guest.client = null
    guest.connectionStarting = false
    guest.hadError = true
    guest.lastError = safeErrorMessage(error)
    setBotStatus(guest, 'error', { lastError: guest.lastError })
    throw error
  }
}

function prepareGuestState (parent, guest, options, subClientId) {
  guest.manualDisconnect = false
  if (!options.reconnect) {
    guest.resumeModulesAfterReconnect = null
    clearTimeout(guest.moduleResumeTimer)
    guest.moduleResumeTimer = null
  }
  guest.hadError = false
  guest.lastError = ''
  guest.playerName = guest.label
  guest.pathfinderReady = false
  guest.movementStatus = '停止中'
  setBotStatus(guest, 'connecting')
  pushLog(`${guest.label}: ${parent.label}の接続を共有してSubClient ${subClientId} に参加します。`, 'info', guest.id)
}

function registerGuestPacketListeners (guest, agent) {
  agent._client.on('start_game', (packet) => {
    if (guest.agent !== agent) return
    guest.startGameReceived = true
    guest.movementAuthority = packet?.movement_authority == null ? '共有接続' : String(packet.movement_authority)
    guest.lastServerTick = diagnosticValue(packet?.current_tick)
    publishBot(guest)
  })
  registerPacketCounters(guest, agent)
  registerChatListeners(guest, agent)
  registerInventoryPacketListeners(guest, agent)
}

function loadGuestPathfinder (guest, agent, view) {
  try {
    agent.loadPlugin(pathfinder)
  } catch (error) {
    try { view.close('Plugin initialization failed') } catch {}
    guest.agent = null
    guest.client = null
    guest.connectionStarting = false
    guest.hadError = true
    guest.lastError = safeErrorMessage(error)
    setBotStatus(guest, 'error', { lastError: guest.lastError })
    pushLog(`${guest.label}: 経路探索プラグインの初期化に失敗しました: ${describeFailure(error)}`, 'error', guest.id)
    throw error
  }
}

function registerGuestSessionListeners (guest, agent, options) {
  agent.on('connect', () => { if (guest.agent === agent) setBotStatus(guest, 'connecting') })
  agent.on('login', () => {
    if (guest.agent !== agent) return
    guest.playerName = agent.username || guest.label
    setBotStatus(guest, 'joining')
    pushLog(`${guest.label}: ゲストプレイヤーのログインが完了しました。`, 'success', guest.id)
  })
  agent.on('spawn', () => {
    if (guest.agent !== agent) return
    guest.connectionStarting = false
    setBotStatus(guest, 'connected')
    guest.hasJoinedWorld = true
    guest.autoReconnectEligible = true
    preparePathfinder(guest)
    publishBotInventory(guest)
    pushLog(`${guest.label}: ワールドにゲストBotとしてスポーンしました。`, 'success', guest.id)
    scheduleBotModuleResume(guest, agent, options.reconnect === true)
  })
}

function registerGuestFailureListeners (guest, agent) {
  agent.on('kicked', (reason) => {
    if (guest.agent !== agent) return
    guest.hadError = true
    guest.lastError = String(reason || 'サーバーから切断されました。')
    pushLog(`${guest.label}: ゲスト接続が拒否されました: ${guest.lastError}`, 'warning', guest.id)
  })
  agent.on('error', (error) => {
    if (guest.agent !== agent) return
    guest.hadError = true
    guest.lastError = error?.message || String(error)
    setBotStatus(guest, 'error', { lastError: guest.lastError })
    pushLog(`${guest.label}: ゲスト接続エラー: ${describeFailure(error)}`, 'error', guest.id)
  })
}

function registerGuestEndListener (guest, agent) {
  agent.on('end', (reason) => {
    if (guest.agent !== agent) return
    const parentBot = bots.get(guest.parentBotId)
    const guestModuleResumeState = captureModuleResumeState(guest)
    if (guest.manualDisconnect || parentBot?.manualDisconnect) guest.resumeModulesAfterReconnect = null
    else if (guestModuleResumeState) guest.resumeModulesAfterReconnect = guestModuleResumeState
    clearTimeout(guest.moduleResumeTimer)
    guest.moduleResumeTimer = null
    guest.hasJoinedWorld = false
    if (guest.manualDisconnect) guest.autoReconnectEligible = false
    guest.movementRequestId++
    clearInterval(guest.movementTimer)
    guest.movementTimer = null
    clearTimeout(guest.inventoryPublishTimer)
    guest.inventoryPublishTimer = null
    guest.connectionStarting = false
    send('bot:inventory-updated', { botId: guest.id, items: [], gear: [], quickBarSlot: 0, updatedAt: new Date().toISOString() })
    guest.client = null
    guest.agent = null
    guest.pathfinderReady = false
    stopBotModules(guest, 'ゲスト接続終了')
    const finalStatus = guest.hadError ? 'error' : 'disconnected'
    setBotStatus(guest, finalStatus)
    if (!guest.manualDisconnect) pushLog(`${guest.label}: ゲスト接続が終了しました。${reason ? ` (${String(reason)})` : ''}`, guest.hadError ? 'warning' : 'info', guest.id)
  })
}

function dispatchGuestLogin (guest, agent, view, dispatchSubClientLogin, subClientId) {
  // createBot schedules plugin injection on the next event-loop turn. Send SubClientLogin
  // after its per-session listeners have been registered. The dispatcher owns the
  // credential closure, avoiding caller-scope leaks in this delayed callback.
  dispatchSubClientLogin(view, {
    isCurrent: () => guest.agent === agent,
    onSent: (sent) => {
      pushLog(`${guest.label}: SubClientLoginパケットを送信しました (SubClient ${sent.subClientId}, ${sent.byteLength} bytes)。`, 'info', guest.id)
    },
    onError: (error) => {
      guest.hadError = true
      guest.lastError = safeErrorMessage(error)
      setBotStatus(guest, 'error', { lastError: guest.lastError })
      writeDiagnosticLog(`[subclient-login-failure] bot=${guest.id} subClientId=${subClientId} error=${error?.stack || error}`)
      pushLog(`${guest.label}: SubClientLogin送信に失敗しました: ${guest.lastError}`, 'error', guest.id)
      try { view.close(`SubClientLogin送信失敗: ${guest.lastError}`) } catch {}
    }
  })
}

async function joinGuestBot (parent, guest, options = {}) {
  if (!parent || parent.parentBotId || parent.status !== 'connected' || !parent.client || !parent.agent) {
    throw new Error('先に親Botをワールドに参加させてください。')
  }
  if (!guest || guest.parentBotId !== parent.id) throw new Error('親BotとゲストBotの組み合わせが正しくありません。')
  if (guest.agent || guest.client || guest.connectionStarting) return publicBot(guest)
  const subClientId = Number(guest.subClientId)
  guest.connectionStarting = true
  const { view, agent, dispatchSubClientLogin } = createGuestAgent(parent, guest, subClientId)

  attachGuestAgent(guest, agent, view)
  prepareGuestState(parent, guest, options, subClientId)

  registerGuestPacketListeners(guest, agent)
  loadGuestPathfinder(guest, agent, view)
  registerGuestSessionListeners(guest, agent, options)
  registerGuestFailureListeners(guest, agent)
  registerGuestEndListener(guest, agent)
  registerWorldListeners(guest, agent)

  dispatchGuestLogin(guest, agent, view, dispatchSubClientLogin, subClientId)
  publishBot(guest)
  return publicBot(guest)
}

module.exports = {
  addGuestBot,
  joinGuestBot,
  reconnectGuestBots
}
