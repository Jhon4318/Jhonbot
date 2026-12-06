'use strict'

const { app } = require('electron')
const fs = require('node:fs/promises')
const path = require('node:path')
const bedrockProtocol = require('bedrock-protocol')
const mineflayer = require('mineflayer')
const { pathfinder } = require('mineflayer-pathfinder')
const { serverHttpSignallingOrigin, getTrustedServerKeyFingerprints, DEFAULT_PORT, recordSuccessfulServerConnection } = require('../lib/destinations')
const { assertCanJoinWorld } = require('../lib/account-state')
const { safeErrorMessage } = require('../lib/runtime-guards')
const { installSubClientSupport } = require('../lib/subclients')
const { extractDisconnectReason, isSkinRejectionReason } = require('../lib/skin-login')
const { captureModuleResumeState } = require('../lib/reconnect-policy')
const { isRetryableDisconnect, reconnectDelay } = require('../lib/connection-manager')
const { MC_VERSION } = require('./constants')
const state = require('./state')
const { bots, pendingWorldSelections, pendingServerKeyApprovals } = state
const { encryptedAuthCacheFactory, onMicrosoftDeviceCode } = require('./auth')
const { publicBot, publishAccountStatus, publishBot, setBotStatus } = require('./bot-records')
const { applyBotMovementMode, installBotDimensionSync, preparePathfinder } = require('./controls')
const { describeFailure, diagnosticValue, writeDiagnosticLog } = require('./diagnostics')
const { askForWorldSelection } = require('./discovery')
const { joinGuestBot, reconnectGuestBots } = require('./guests')
const { publishBotInventory, queueBotInventoryPublish } = require('./inventory')
const { pushLog, send } = require('./messaging')
const { scheduleBotModuleResume, stopBotModules } = require('./mods')
const { requestServerKeyApproval } = require('./server-profiles')
const { publicServerProfiles, saveSettings } = require('./settings-store')
const { sendPlayerSkinPacket } = require('./skins')
const { registerChatListeners, registerInventoryPacketListeners, registerPacketCounters, registerWorldListeners } = require('./agent-events')

function createNethernetDiagnosticHandler (bot, attemptId) {
  return (message) => {
    if (bot.connectionAttempt !== attemptId) return
    const detail = String(message).slice(0, 800)
    writeDiagnosticLog(`[nethernet] bot=${bot.id} ${detail}`)
    if (/(?:error|warn|failed|timeout|timed out|rejected|denied|disconnect)/i.test(detail)) {
      pushLog(`${bot.label}: NetherNet接続診断: ${detail}`, /(?:error|failed|timeout|rejected|denied)/i.test(detail) ? 'warning' : 'info', bot.id)
    }
  }
}

function serverKeyOptions (bot, profile, mode, attemptId) {
  const nethernet = {
    webrtcBackend: 'werift',
    signallingConnectTimeout: 30000,
    inactivityTimeoutMs: 15000,
    onDiagnostics: createNethernetDiagnosticHandler(bot, attemptId)
  }
  if (mode === 'http' || mode === 'auto') {
    const expectedOrigin = serverHttpSignallingOrigin(profile)
    nethernet.serverKeys = getTrustedServerKeyFingerprints(state.settings.trustedServerKeys, expectedOrigin)
    // Always allow an unrecognized key to request explicit user approval, even when
    // this origin already has one or more account/backend-specific keys pinned.
    nethernet.onServerKey = (fingerprint, origin) => requestServerKeyApproval(bot, fingerprint, origin, attemptId)
  }
  return nethernet
}

async function resolveServerConnectionOptions (bot, profile, attemptId, signal) {
  if (profile.mode === 'http') {
    return {
      method: 'nethernet-http',
      options: {
        host: profile.host,
        port: profile.port,
        transport: 'nethernet',
        skipPing: true,
        connectTimeout: 30000,
        nethernet: { ...serverKeyOptions(bot, profile, 'http', attemptId), signalling: 'http', ...(profile.signallingUrl ? { url: profile.signallingUrl } : {}) }
      }
    }
  }
  if (profile.mode === 'raknet') {
    return {
      method: 'raknet',
      options: {
        host: profile.host,
        port: profile.port,
        transport: 'raknet',
        skipPing: true,
        connectTimeout: 15000
      }
    }
  }

  pushLog(`${bot.label}: ${profile.host}:${profile.port} の接続方式を探索しています（RakNet / NetherNet / HTTP）。`, 'info', bot.id)
  const advertisement = await bedrockProtocol.ping({
    host: profile.host,
    port: profile.port,
    timeout: 8000,
    signal
  })
  if (advertisement.transport === 'raknet') {
    pushLog(`${bot.label}: RakNetサーバーとして検出しました。`, 'success', bot.id)
    return {
      method: 'raknet',
      options: { host: profile.host, port: profile.port, transport: 'raknet', skipPing: true, connectTimeout: 15000 }
    }
  }
  if (advertisement.transport === 'nethernet' && advertisement.signalling === 'http') {
    pushLog(`${bot.label}: NetherNet HTTPサーバーとして検出しました。`, 'success', bot.id)
    return {
      method: 'nethernet-http',
      options: {
        host: profile.host,
        port: profile.port,
        transport: 'nethernet',
        skipPing: true,
        connectTimeout: 30000,
        nethernet: { ...serverKeyOptions(bot, profile, 'http', attemptId), signalling: 'http', ...(profile.signallingUrl ? { url: profile.signallingUrl } : {}) }
      }
    }
  }
  if (advertisement.transport === 'nethernet' && advertisement.networkId != null) {
    pushLog(`${bot.label}: NetherNet LAN広告を検出しました。`, 'success', bot.id)
    return {
      method: 'nethernet-lan',
      options: {
        host: profile.host,
        port: profile.port,
        transport: 'nethernet',
        skipPing: true,
        nethernet: { signalling: 'lan', networkId: advertisement.networkId, webrtcBackend: 'werift' }
      }
    }
  }
  throw new Error('接続方式を判定できませんでした。サーバーの接続方式を手動で選択してください。')
}

function connectGuestBot (bot, options) {
    if (bot.agent || bot.client || bot.connectionStarting) return publicBot(bot)
    const parent = bots.get(bot.parentBotId)
    if (!parent || parent.status !== 'connected' || !parent.client || !parent.agent) {
      throw new Error('ゲスト接続には先に親Botをワールドへ参加させてください。')
    }
    bot.manualDisconnect = false
    if (!options.reconnect) {
      bot.autoReconnectEligible = false
      bot.resumeModulesAfterReconnect = null
      clearTimeout(bot.moduleResumeTimer)
      bot.moduleResumeTimer = null
      if (String(bot.lookDirectionStatus || '').startsWith('適用済み')) bot.lookDirectionStatus = '手動接続・未適用'
    }
    return joinGuestBot(parent, bot, { reconnect: options.reconnect === true })
}

function beginConnectionAttempt (bot, options) {
  if (!options.reconnect) {
    bot.resumeModulesAfterReconnect = null
    clearTimeout(bot.moduleResumeTimer)
    bot.moduleResumeTimer = null
    for (const guest of bots.values()) {
      if (guest.parentBotId !== bot.id) continue
      guest.autoReconnectEligible = false
      guest.resumeModulesAfterReconnect = null
      clearTimeout(guest.moduleResumeTimer)
      guest.moduleResumeTimer = null
      if (String(guest.lookDirectionStatus || '').startsWith('適用済み')) guest.lookDirectionStatus = '手動接続・未適用'
    }
    if (String(bot.lookDirectionStatus || '').startsWith('適用済み')) bot.lookDirectionStatus = '手動接続・未適用'
  }
  const attemptId = ++bot.connectionAttempt
  const abortController = new AbortController()
  bot.connectionAbortController = abortController
  bot.connectionStarting = true
  setBotStatus(bot, 'connecting')
  bot.manualDisconnect = false
  if (!options.reconnect) {
    bot.reconnectAttempts = 0
    bot.hasJoinedWorld = false
    bot.reconnectStatus = '接続開始'
  } else {
    bot.reconnectStatus = '再接続開始'
  }
  bot.kicked = false
  bot.hadError = false
  bot.lastError = ''
  bot.playerName = ''
  bot.movementStatus = '停止中'
  bot.pathfinderReady = false
  bot.startGameReceived = false
  bot.movementAuthority = ''
  bot.correctionPackets = 0
  bot.levelChunkPackets = 0
  bot.subchunkPackets = 0
  bot.worldColumnsLoaded = 0
  bot.lastServerTick = ''
  return { attemptId, abortController }
}

async function resolveConnectionTarget (bot, options, attemptId, abortController) {
  let connectionOptions
  let connectionMethod = ''
  let serverProfileId = ''
  try {
    if (bot.targetType === 'server') {
      const profile = state.settings.servers.find(item => item.id === bot.targetId)
      if (!profile) throw new Error('選択したサーバー設定が見つかりません。参加先を選び直してください。')
      const resolved = await resolveServerConnectionOptions(bot, profile, attemptId, abortController.signal)
      connectionOptions = resolved.options
      connectionMethod = resolved.method
      serverProfileId = profile.id
      pushLog(`${bot.label}: ${profile.label}（${profile.host}:${profile.port}）への接続を開始します。方式=${profile.mode} / 検出=${connectionMethod}`, 'info', bot.id)
    } else if (bot.targetType === 'friend-world') {
      connectionOptions = {
        world: { pickSession: (sessions) => askForWorldSelection(bot, sessions, attemptId, options.reconnect === true) },
        nethernet: {
          webrtcBackend: 'werift',
          signallingConnectTimeout: 30000,
          inactivityTimeoutMs: 15000,
          onDiagnostics: createNethernetDiagnosticHandler(bot, attemptId)
        },
        // The outer watchdog is longer than the 30s response + 15s inactivity windows,
        // leaving room for timer scheduling without masking the more specific timeout.
        connectTimeout: 60000
      }
      pushLog(`${bot.label}: Xboxで参加可能なフレンドのワールドを検索します。`, 'info', bot.id)
    } else if (bot.targetType === 'realm') {
      if (!/^\d{1,20}$/.test(String(bot.targetId || ''))) throw new Error('先にRealms一覧を検索して参加するRealmを選択してください。')
      connectionOptions = { realms: { realmId: bot.targetId } }
      pushLog(`${bot.label}: Realms「${bot.worldName || bot.targetId}」への接続を開始します。`, 'info', bot.id)
    } else if (bot.targetType === 'lan-world') {
      if (!/^\d{1,20}$/.test(String(bot.networkId || ''))) throw new Error('先に「LAN検索」を実行して参加するワールドを選択してください。')
      connectionOptions = {
        host: '255.255.255.255',
        port: DEFAULT_PORT,
        transport: 'nethernet',
        skipPing: true,
        nethernet: { signalling: 'lan', networkId: BigInt(bot.networkId), webrtcBackend: 'werift' }
      }
      pushLog(`${bot.label}: LANワールド「${bot.worldName || 'LANワールド'}」への接続を開始します。`, 'info', bot.id)
    } else {
      throw new Error('Botの参加先を選択してください。')
    }
  } catch (error) {
    if (bot.connectionAttempt !== attemptId || abortController.signal.aborted) return null
    bot.connectionStarting = false
    bot.connectionAbortController = null
    bot.hadError = true
    bot.lastError = safeErrorMessage(error)
    setBotStatus(bot, 'error', { lastError: bot.lastError })
    pushLog(`${bot.label}: 接続先の準備に失敗しました: ${describeFailure(error)}`, 'error', bot.id)
    scheduleBotReconnect(bot, bot.lastError, false)
    throw error
  }
  return { connectionOptions, connectionMethod, serverProfileId }
}

function createBedrockAgent (bot, connectionOptions) {
  let agent
  try {
    agent = mineflayer.createBot({
      ...connectionOptions,
      edition: 'bedrock',
      version: `bedrock_${MC_VERSION}`,
      username: bot.id,
      offline: false,
      raknetBackend: 'jsp-raknet',
      useRaknetWorkers: false,
      profilesFolder: encryptedAuthCacheFactory(bot.id),
      authflow: bot.authflow,
      skinData: undefined,
      onMsaCode: (data) => onMicrosoftDeviceCode(bot, data),
      conLog: (message) => {
        const detail = String(message || '')
        writeDiagnosticLog(`[bedrock-conLog] bot=${bot.id} ${detail}`)
        if (/(?:error|failed|timeout|timed out|server closed|disconnect requested)/i.test(detail)) {
          pushLog(`${bot.label}: ${detail.slice(0, 500)}`, 'warning', bot.id)
        }
      },
      hideErrors: false,
      logErrors: false,
      respawn: true
    })
  } catch (error) {
    bot.connectionStarting = false
    bot.connectionAbortController = null
    bot.hadError = true
    bot.lastError = safeErrorMessage(error)
    setBotStatus(bot, 'error', { lastError: bot.lastError })
    pushLog(`${bot.label}: Bot生成に失敗しました: ${describeFailure(error)}`, 'error', bot.id)
    scheduleBotReconnect(bot, bot.lastError, false)
    throw error
  }
  return agent
}

function attachAgentToBot (bot, agent, abortController) {
  bot.agent = agent
  applyBotMovementMode(bot, agent)
  bot.client = agent._client
  try { installSubClientSupport(bot.client) } catch (error) {
    try { bot.client?.disconnect('SubClient initialization failed') } catch { try { bot.client?.close() } catch {} }
    bot.agent = null
    bot.client = null
    bot.connectionStarting = false
    bot.connectionAbortController = null
    bot.hadError = true
    bot.lastError = safeErrorMessage(error)
    setBotStatus(bot, 'error', { lastError: bot.lastError })
    throw error
  }
  try {
    installBotDimensionSync(bot, agent)
  } catch (error) {
    try { bot.client?.disconnect('Dimension synchronization initialization failed') } catch { try { bot.client?.close() } catch {} }
    bot.agent = null
    bot.client = null
    bot.connectionStarting = false
    bot.connectionAbortController = null
    bot.hadError = true
    bot.lastError = safeErrorMessage(error)
    setBotStatus(bot, 'error', { lastError: bot.lastError })
    throw error
  }
  bot.connectionAbortController = abortController
  bot.connectionStarting = false
  if (!bot.client || typeof bot.client.on !== 'function') {
    bot.agent = null
    bot.client = null
    bot.connectionAbortController = null
    bot.hadError = true
    bot.lastError = 'Bedrock通信クライアントを初期化できませんでした。依存ライブラリの互換性を確認してください。'
    setBotStatus(bot, 'error', { lastError: bot.lastError })
    throw new Error(bot.lastError)
  }
}

function registerPacketListeners (bot, agent) {
  // Record the negotiated compression once per connection. This is file-only,
  // so it remains available for diagnosis without filling the dashboard log.
  agent._client.on('packet', (packet) => {
    if (bot.agent !== agent) return
    const name = String(packet?.data?.name || packet?.name || '')
    if (name !== 'network_settings') return
    const params = packet?.data?.params || packet?.params || {}
    const algorithmValue = params.compression_algorithm
    const algorithmName = algorithmValue === 'snappy' || algorithmValue === 1 || algorithmValue === '1'
      ? 'snappy'
      : (algorithmValue === 'deflate' || algorithmValue === 0 || algorithmValue === '0'
          ? 'deflate'
          : (algorithmValue === 'none' || algorithmValue === 2 || algorithmValue === 65535 || algorithmValue === '65535'
              ? 'none'
              : 'unknown'))
    const threshold = Number(params.compression_threshold)
    writeDiagnosticLog(`[network-settings] bot=${bot.id} compression=${algorithmName} threshold=${Number.isFinite(threshold) ? String(threshold) : 'unknown'}`)
  })

  // Keep packet-level detail in the diagnostic file; the dashboard shows only a real server kick.
  agent._client.on('packet', (packet) => {
    if (bot.agent !== agent) return
    const name = String(packet?.data?.name || packet?.name || '')
    if (name !== 'disconnect') return
    const reason = extractDisconnectReason(packet)
    if (!reason) return
    bot.lastServerDisconnectReason = reason
    writeDiagnosticLog(`[bedrock-disconnect] bot=${bot.id} reason=${reason}`)
    pushLog(`${bot.label}: サーバー切断: ${reason}`, 'warning', bot.id)
    if (bot.skinData && !bot.skinFallbackActive && isSkinRejectionReason(reason)) {
      bot.skinFallbackPending = true
      pushLog(`${bot.label}: サーバーがカスタムスキンを拒否したため、標準スキンへ切り替えて再接続します。`, 'warning', bot.id)
    }
  })

  agent._client.on('start_game', (packet) => {
    if (bot.agent !== agent) return
    bot.startGameReceived = true
    bot.movementAuthority = packet?.movement_authority == null ? '不明' : String(packet.movement_authority)
    bot.lastServerTick = diagnosticValue(packet?.current_tick)
    const world = agent._bedrockWorldSupport
    writeDiagnosticLog(`[start-game] bot=${bot.id} movementAuthority=${bot.movementAuthority} worldSupport=${world?.supported ? 'yes' : (world?.reason || 'pending')}`)
    publishBot(bot)
  })
  registerPacketCounters(bot, agent)
  registerInventoryPacketListeners(bot, agent)
}

function loadPathfinderPlugin (bot, agent) {
  try {
    agent.loadPlugin(pathfinder)
  } catch (error) {
    bot.hadError = true
    bot.lastError = safeErrorMessage(error)
    try { bot.client?.disconnect('Plugin initialization failed') } catch { try { bot.client?.close() } catch {} }
    setBotStatus(bot, 'error', { lastError: bot.lastError })
    pushLog(`${bot.label}: 経路探索プラグインの初期化に失敗しました: ${describeFailure(error)}`, 'error', bot.id)
    throw error
  }
}

function registerSessionListeners (bot, agent, target, options) {
  const { connectionMethod, serverProfileId } = target
  agent._client.on('session', (profile) => {
    bot.playerName = profile?.name || ''
    bot.playerUuid = profile?.uuid || ''
    publishAccountStatus(bot, 'authenticated')
    setBotStatus(bot, 'connecting')
  })
  agent.on('connect', () => { if (bot.agent === agent) setBotStatus(bot, 'connecting') })
  agent.on('login', () => {
    if (bot.agent === agent) {
      bot.playerName = agent.username || bot.playerName
      setBotStatus(bot, 'joining')
      pushLog(`${bot.label}: サーバーへのログインが完了しました。`, 'success', bot.id)
    }
  })
  agent.on('spawn', () => {
    if (bot.agent !== agent) return
    if (bot.targetType === 'server' && serverProfileId && connectionMethod) {
      const profile = state.settings.servers.find(item => item.id === serverProfileId)
      if (profile && recordSuccessfulServerConnection(profile, connectionMethod)) {
        const methodLabel = ({ raknet: 'RakNet', 'nethernet-http': 'NetherNet HTTP', 'nethernet-lan': 'NetherNet LAN' })[connectionMethod] || connectionMethod
        saveSettings().then(() => {
          send('servers:updated', publicServerProfiles())
          pushLog(`${bot.label}: 接続成功した方式「${methodLabel}」を接続先設定に保存しました。`, 'success', bot.id)
        }).catch(error => {
          pushLog(`${bot.label}: 成功した接続方式の保存に失敗しました: ${error.message}`, 'warning', bot.id)
        })
      }
    }
    clearTimeout(bot.reconnectTimer)
    bot.reconnectTimer = null
    bot.reconnectAttempts = 0
    bot.reconnectDelayMs = 0
    bot.hasJoinedWorld = true
    bot.reconnectStatus = '接続済み'
    setBotStatus(bot, 'connected')
    preparePathfinder(bot)
    if (bot.skinData && !bot.skinFallbackActive) {
      try {
        sendPlayerSkinPacket(bot, agent)
        pushLog(`${bot.label}: PlayerSkinPacketを送信キューに追加しました（サーバー受理・表示は未確認）。`, 'info', bot.id)
      } catch (error) {
        writeDiagnosticLog(`[skin-apply-on-spawn] bot=${bot.id} ${describeFailure(error)}`)
        pushLog(`${bot.label}: 保存済みスキンを適用できませんでした: ${safeErrorMessage(error)}`, 'warning', bot.id)
      }
    }
    publishBotInventory(bot)
    pushLog(`${bot.label}: ワールドにスポーンしました。`, 'success', bot.id)
    if (options.reconnect) {
      reconnectGuestBots(bot).catch(error => {
        writeDiagnosticLog(`[guest-reconnect] parent=${bot.id} ${describeFailure(error)}`)
        pushLog(`${bot.label}: ゲストBotの再参加処理に失敗しました: ${safeErrorMessage(error)}`, 'warning', bot.id)
      })
    }
    scheduleBotModuleResume(bot, agent, options.reconnect === true)
  })
}

function registerHeldItemListener (bot, agent) {
  agent.on('heldItemChanged', () => {
    if (bot.agent === agent) queueBotInventoryPublish(bot, agent)
  })
}

function registerKickAndErrorListeners (bot, agent) {
  agent.on('kicked', (reason) => {
    if (bot.agent !== agent) return
    bot.kicked = true
    bot.hadError = true
    bot.lastError = String(reason || 'サーバーから切断されました。')
    const disconnectReason = extractDisconnectReason(reason) || bot.lastError
    if (bot.skinData && !bot.skinFallbackActive && isSkinRejectionReason(disconnectReason)) {
      bot.skinFallbackPending = true
      pushLog(`${bot.label}: キック理由からカスタムスキン拒否を検出しました。標準スキンで一度だけ再接続します。`, 'warning', bot.id)
    }
    pushLog(`${bot.label}: キックされました: ${bot.lastError}`, 'warning', bot.id)
  })
  agent.on('error', (error) => {
    if (bot.agent !== agent) return
    bot.hadError = true
    bot.lastError = error?.message || String(error)
    setBotStatus(bot, 'error', { lastError: bot.lastError })
    pushLog(`${bot.label}: 接続エラー: ${describeFailure(error)}`, 'error', bot.id)
  })
}

function registerEndListener (bot, agent) {
  agent.on('end', (reason) => {
    if (bot.agent !== agent) return
    const skinTrace = bot.lastSkinPacketTrace
    if (skinTrace?.agent === agent) {
      const ageMs = Math.max(0, Date.now() - skinTrace.queuedAt)
      writeDiagnosticLog(`[skin-packet-lifecycle] bot=${bot.id} event=connection-end ageMs=${ageMs} serverDisconnect=${bot.lastServerDisconnectReason || 'none'} source=${skinTrace.sourceFormat} packetBytes=${skinTrace.packetBytes} packetSha256=${skinTrace.packetHash}`)
      bot.lastSkinPacketTrace = null
    }
    const wasConnected = bot.hasJoinedWorld || bot.status === 'connected'
    const moduleResumeState = captureModuleResumeState(bot)
    if (bot.manualDisconnect) bot.resumeModulesAfterReconnect = null
    else if (moduleResumeState) bot.resumeModulesAfterReconnect = moduleResumeState
    clearTimeout(bot.moduleResumeTimer)
    bot.moduleResumeTimer = null
    const finalReason = extractDisconnectReason(reason) || String(reason || '')
    if (bot.skinData && !bot.skinFallbackActive && isSkinRejectionReason(finalReason)) bot.skinFallbackPending = true
    const retryWithoutSkin = bot.skinFallbackPending === true && !!bot.skinData && !bot.skinFallbackActive && !bot.skinFallbackUsed && !bot.manualDisconnect
    bot.skinFallbackPending = false
    bot.hasJoinedWorld = false
    bot.movementRequestId++
    clearInterval(bot.movementTimer)
    bot.movementTimer = null
    clearTimeout(bot.inventoryPublishTimer)
    bot.inventoryPublishTimer = null
    send('bot:inventory-updated', { botId: bot.id, items: [], gear: [], quickBarSlot: 0, updatedAt: new Date().toISOString() })
    bot.client = null
    bot.agent = null
    bot.connectionStarting = false
    bot.connectionAbortController = null
    bot.pathfinderReady = false
    stopBotModules(bot, '接続終了')
    const finalStatus = bot.hadError ? 'error' : 'disconnected'
    setBotStatus(bot, finalStatus)
    if (!bot.manualDisconnect) pushLog(`${bot.label}: 接続が終了しました。${reason ? ` (${String(reason)})` : ''}`, bot.hadError ? 'warning' : 'info', bot.id)
    if (retryWithoutSkin) {
      bot.skinFallbackActive = true
      bot.skinFallbackUsed = true
      bot.reconnectStatus = '標準スキンで再接続中'
      bot.reconnectDelayMs = 1200
      pushLog(`${bot.label}: 保存済みカスタムスキンは保持したまま、今回の接続では標準スキンに切り替えて再接続します。`, 'warning', bot.id)
      publishBot(bot)
      bot.reconnectTimer = setTimeout(async () => {
        bot.reconnectTimer = null
        if (bot.manualDisconnect || bot.agent || bot.connectionStarting || !bots.has(bot.id)) return
        bot.reconnectStatus = '標準スキンで再接続中'
        bot.reconnectDelayMs = 0
        try {
          await connectBot(bot.id, { reconnect: true })
        } catch (error) {
          if (!bots.has(bot.id) || bot.manualDisconnect) return
          bot.hadError = true
          bot.lastError = safeErrorMessage(error)
          scheduleBotReconnect(bot, bot.lastError, false)
        }
      }, 1200)
      return
    }
    scheduleBotReconnect(bot, reason || bot.lastError, wasConnected)
  })
}

async function connectBot (botId, options = {}) {
  const bot = bots.get(botId)
  if (!bot) throw new Error('Botが見つかりません。')
  if (bot.parentBotId) return connectGuestBot(bot, options)
  assertCanJoinWorld(bot)
  const { attemptId, abortController } = beginConnectionAttempt(bot, options)

  const target = await resolveConnectionTarget(bot, options, attemptId, abortController)
  if (!target || bot.connectionAttempt !== attemptId || abortController.signal.aborted) return publicBot(bot)

  const agent = createBedrockAgent(bot, target.connectionOptions)
  attachAgentToBot(bot, agent, abortController)
  registerPacketListeners(bot, agent)
  loadPathfinderPlugin(bot, agent)
  registerSessionListeners(bot, agent, target, options)
  registerChatListeners(bot, agent)
  registerHeldItemListener(bot, agent)
  registerKickAndErrorListeners(bot, agent)
  registerEndListener(bot, agent)
  registerWorldListeners(bot, agent)
  publishBot(bot)
}

function scheduleBotReconnect (bot, reason, wasConnected = false) {
  if (!bot || bot.parentBotId || bot.manualDisconnect || bot.kicked || bot.reconnectTimer) return false
  if (!isRetryableDisconnect(reason, bot.lastError, wasConnected || bot.hasJoinedWorld)) {
    bot.reconnectStatus = '自動再接続対象外'
    bot.reconnectDelayMs = 0
    publishBot(bot)
    return false
  }
  bot.reconnectAttempts++
  const delay = reconnectDelay(bot.reconnectAttempts)
  bot.reconnectDelayMs = delay
  bot.reconnectStatus = '再接続 ' + bot.reconnectAttempts + '回目 · ' + Math.ceil(delay / 1000) + '秒後'
  pushLog(bot.label + ': 予期しない切断を検知しました。自動で再接続します（' + bot.reconnectAttempts + '回目、' + Math.ceil(delay / 1000) + '秒後）。', 'warning', bot.id)
  publishBot(bot)
  bot.reconnectTimer = setTimeout(async () => {
    bot.reconnectTimer = null
    if (bot.manualDisconnect || bot.status === 'connected' || bot.connectionStarting || !bots.has(bot.id)) return
    bot.reconnectStatus = '再接続中'
    bot.reconnectDelayMs = 0
    publishBot(bot)
    try {
      await connectBot(bot.id, { reconnect: true })
    } catch (error) {
      if (!bots.has(bot.id) || bot.manualDisconnect) return
      bot.hadError = true
      bot.lastError = safeErrorMessage(error)
      scheduleBotReconnect(bot, bot.lastError, false)
    }
  }, delay)
  return true
}

async function removeBot (botId) {
  const bot = bots.get(botId)
  if (!bot) return
  if (bot.authStarting) throw new Error('アカウント認証中はBotを削除できません。')
  const removed = bot.parentBotId
    ? [bot]
    : [...Array.from(bots.values()).filter(item => item.parentBotId === bot.id), bot]
  for (const item of removed) {
    stopBotModules(item, 'Bot削除')
    clearTimeout(item.moduleResumeTimer)
    item.moduleResumeTimer = null
    item.resumeModulesAfterReconnect = null
    clearTimeout(item.reconnectTimer)
    item.reconnectTimer = null
    if (item.client || item.connectionStarting) {
      try { disconnectBot(item.id) } catch (error) { writeDiagnosticLog(`[remove-bot] ${item.id}: ${error.message}`) }
    }
  }
  for (const item of removed) {
    bots.delete(item.id)
    await fs.rm(path.join(app.getPath('userData'), 'auth', item.id), { recursive: true, force: true })
    send('bot:removed', item.id)
    pushLog(`${item.label}を一覧から削除しました。`, 'info', item.id)
  }
  await saveSettings()
}

function cancelPendingBotOperations (bot, reason = '接続処理がキャンセルされました。') {
  for (const [requestId, pending] of pendingWorldSelections) {
    if (pending.botId !== bot.id) continue
    pendingWorldSelections.delete(requestId)
    pending.reject(new Error(reason))
  }
  for (const [requestId, pending] of pendingServerKeyApprovals) {
    if (pending.botId !== bot.id) continue
    pendingServerKeyApprovals.delete(requestId)
    pending.resolve(false)
  }
}

function disconnectBot (botId) {
  const bot = bots.get(botId)
  if (!bot) throw new Error('Botが見つかりません。')
  bot.manualDisconnect = true
  bot.resumeModulesAfterReconnect = null
  clearTimeout(bot.moduleResumeTimer)
  bot.moduleResumeTimer = null
  if (String(bot.lookDirectionStatus || '').startsWith('適用済み')) bot.lookDirectionStatus = '手動切断・未適用'
  if (bot.parentBotId) {
    bot.autoReconnectEligible = false
  } else {
    for (const guest of bots.values()) {
      if (guest.parentBotId !== bot.id) continue
      guest.autoReconnectEligible = false
      guest.resumeModulesAfterReconnect = null
      clearTimeout(guest.moduleResumeTimer)
      guest.moduleResumeTimer = null
      if (String(guest.lookDirectionStatus || '').startsWith('適用済み')) guest.lookDirectionStatus = '手動切断・未適用'
    }
  }
  clearTimeout(bot.reconnectTimer)
  bot.reconnectTimer = null
  bot.reconnectStatus = '手動切断'
  stopBotModules(bot, '手動切断')
  bot.connectionAttempt++
  try { bot.connectionAbortController?.abort(new Error('接続処理がキャンセルされました。')) } catch {}
  bot.connectionAbortController = null
  cancelPendingBotOperations(bot)
  if (!bot.client) {
    bot.connectionStarting = false
    setBotStatus(bot, 'disconnected')
    return
  }

  bot.manualDisconnect = true
  bot.movementRequestId++
  try { bot.agent?.clearControlStates() } catch {}
  try { bot.agent?.pathfinder?.setGoal(null) } catch {}
  const client = bot.client
  pushLog(`${bot.label}: 切断します。`, 'info', bot.id)
  try {
    client.disconnect('Bot leaving')
  } catch (error) {
    try { client.close() } catch {}
    bot.client = null
    bot.agent = null
    bot.connectionStarting = false
    bot.pathfinderReady = false
    setBotStatus(bot, 'disconnected')
    pushLog(`${bot.label}: 切断処理中のエラー: ${error.message}`, 'warning', bot.id)
  }
}

module.exports = {
  connectBot,
  disconnectBot,
  removeBot,
  scheduleBotReconnect
}
