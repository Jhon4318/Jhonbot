'use strict'

const { app, BrowserWindow, ipcMain, safeStorage, shell, dialog } = require('electron')
const PACKAGE = require('../package.json')
const APP_VERSION = PACKAGE.version
const path = require('node:path')
const fs = require('node:fs/promises')
const fsSync = require('node:fs')
const { readSettingsFile } = require('./settings-file')
const { findExistingUserDataPath } = require('./user-data-path')

// Keep the same Electron userData directory used by the ZIP builds.
app.setName(PACKAGE.name)
if (process.platform === 'win32') app.setAppUserModelId('com.jhonbot.bedrockbotconsole')

// Some older packages used the display name instead of package.name for the
// Electron userData directory. Reuse an existing data directory when the
// current one has no settings file; never create a second empty profile over it.
let userDataPathMigration = null
try {
  const currentUserData = path.resolve(app.getPath('userData'))
  const appData = app.getPath('appData')
  const candidateNames = [...new Set([
    PACKAGE.name,
    PACKAGE.build?.productName,
    PACKAGE.build?.appId,
    'Bedrock Bot Console',
    'bedrock-bot-console'
  ].filter(name => typeof name === 'string' && name.trim()))]
  // A prior broken startup could have created a syntactically valid but empty
  // settings.json in the new directory. Prefer a legacy directory containing
  // actual saved Bots/servers instead of treating that empty file as the user profile.
  const legacyUserData = findExistingUserDataPath({
    currentUserData,
    appData,
    candidateNames,
    fs: fsSync,
    path
  })
  if (legacyUserData) {
    app.setPath('userData', legacyUserData.path)
    userDataPathMigration = { from: currentUserData, ...legacyUserData }
  }
} catch (error) {
  // Keep Electron's default path and record the diagnostic after logging starts.
  userDataPathMigration = { error: error.message }
}
const util = require('node:util')
const { Vec3 } = require('vec3')
const { randomUUID, createHash } = require('node:crypto')
const mineflayer = require('mineflayer')
const bedrockProtocol = require('bedrock-protocol')
const { Authflow, Titles } = require('prismarine-auth')
const { pathfinder, Movements, goals } = require('mineflayer-pathfinder')
const { validateControl, normalizeCoordinates } = require('./control-validation')
const { safeErrorMessage, isAllowedAuthUrl } = require('./runtime-guards')
const { assertCanAuthenticate, assertCanJoinWorld } = require('./account-state')
const { createEncryptedAuthCacheFactory, hasEncryptedAuthCache } = require('./auth-cache')
const { restoreSavedAuthflow } = require('./auth-restore')
const { isFishingHookSpawn, isFishingHookBite, findFishingRod, runtimeEntityId } = require('./auto-fishing')
const { normalizeChatMessage, normalizeDropRequest, createInventorySnapshot, extractItemEnchantments } = require('./bot-actions')
const { extractDisconnectReason, isSkinRejectionReason, validateSkinLoginData } = require('./skin-login')
const { formatBedrockChatMessage } = require('./chat-format')
const { createInventoryDropPlan, tossStackConfirmed } = require('./inventory-drop')
const { moveInventorySlotConfirmed, selectHotbarSlot } = require('./inventory-ops')
const { buildFriendWorldIdentity, findMatchingFriendWorldSession } = require('./friend-world-selection')
const { importSkinEntries, clientSkinToPlayerSkin } = require('./skin-import')
const { normalizeSkinHistory, rememberSkin } = require('./skin-history')
const { skinImportChoiceOptions, skinImportFileDialogOptions, skinImportFolderDialogOptions } = require('./skin-import-dialog')
const { installSubClientSupport, createGuestLoginTokens, createSubClientLoginDispatcher, MAX_SUB_CLIENTS } = require('./subclients')
const { nextGuestSubClientId, resolveGuestLabel } = require('./guest-naming')
const { installBedrockDimensionSync } = require('./bedrock-dimension-sync')
const { normalizeBotModules, moduleConfigComplete, isModuleAssigned } = require('./modules')
const { BOT_MOVEMENT_MODES, normalizeBotMovementMode, suppressPlayerAuthInput, requiresPlayerInput } = require('./bot-modes')
const { normalizeLookDirection, applyLookDirection } = require('./look-direction')
const { reconnectDelay, isRetryableDisconnect } = require('./connection-manager')
const { shouldAutoSelectPreviousFriendWorld, getReconnectableGuestBots, captureModuleResumeState, hasModuleResumeState } = require('./reconnect-policy')
const { MOD_CATALOG, normalizeInstalledMods, addInstalledMod, removeInstalledMod } = require('./mod-registry')
const { listRealms, getRealmFromInvite } = require('./realms')
const { discoverLanWorlds } = require('./lan-discovery')
const { DEFAULT_PORT, normalizeServerProfile, normalizeTarget, migrateSettings, serverOriginKey, serverHttpSignallingOrigin, getTrustedServerKeyFingerprints, addTrustedServerKey, recordSuccessfulServerConnection, resetTrustedServerKey } = require('./destinations')

const MC_VERSION = '1.26.60'
const MAX_LOGS = 300

let mainWindow = null
let settings = { servers: [], bots: [], trustedServerKeys: {}, installedMods: [] }
let settingsSaveQueue = Promise.resolve()
const bots = new Map()
const pendingWorldSelections = new Map()
const pendingServerKeyApprovals = new Map()
const logBuffer = []
let diagnosticLogPath = null

function writeDiagnosticLog (message) {
  if (!diagnosticLogPath) return
  try {
    fsSync.appendFileSync(diagnosticLogPath, `${new Date().toISOString()} ${String(message)}\n`, 'utf8')
  } catch { /* diagnostics must never break the bot application */ }
}

function initializeDiagnosticLog () {
  try {
    const logDir = path.join(app.getPath('userData'), 'logs')
    fsSync.mkdirSync(logDir, { recursive: true })
    diagnosticLogPath = path.join(logDir, 'bot-console.log')
    try {
      const stat = fsSync.statSync(diagnosticLogPath)
      if (stat.size > 5 * 1024 * 1024) {
        const previous = `${diagnosticLogPath}.old`
        try { fsSync.rmSync(previous, { force: true }) } catch {}
        fsSync.renameSync(diagnosticLogPath, previous)
      }
    } catch {}
    writeDiagnosticLog(`\n===== Bedrock Bot Console ${APP_VERSION} 起動 =====`)
    writeDiagnosticLog(`platform=${process.platform} arch=${process.arch} node=${process.versions.node} electron=${process.versions.electron}`)
    writeDiagnosticLog(`logFile=${diagnosticLogPath}`)
    writeDiagnosticLog(`userDataPath=${app.getPath('userData')}`)
    if (userDataPathMigration?.to) {
      writeDiagnosticLog(`[user-data-migration] Found existing user data and reused data directory: ${userDataPathMigration.from} -> ${userDataPathMigration.to} (candidates=${userDataPathMigration.candidates}, currentWasEmpty=${Boolean(userDataPathMigration.currentWasEmpty)})`)
    } else if (userDataPathMigration?.error) {
      writeDiagnosticLog(`[user-data-migration] Could not scan legacy data directories: ${userDataPathMigration.error}`)
    }

    // Library warnings/errors were previously only visible in the terminal. Mirror them to a persistent file.
    for (const method of ['log', 'info', 'warn', 'error']) {
      const original = console[method].bind(console)
      console[method] = (...args) => {
        try { writeDiagnosticLog(`[console.${method}] ${util.format(...args)}`) } catch {}
        original(...args)
      }
    }
  } catch (error) {
    try { console.error('Diagnostic logger initialization failed:', error) } catch {}
  }
}

function send (channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
    try { mainWindow.webContents.send(channel, payload) } catch {}
  }
}

function pushLog (message, level = 'info', botId = null) {
  const entry = { at: new Date().toISOString(), message: String(message), level, botId }
  logBuffer.push(entry)
  if (logBuffer.length > MAX_LOGS) logBuffer.shift()
  writeDiagnosticLog(`[${entry.level}]${botId ? ` [bot:${botId}]` : ''} ${entry.message}`)
  send('app:log', entry)
}

function describeFailure (reason) {
  if (reason instanceof Error) return [reason.message, reason.stack].filter(Boolean).join('\n')
  if (typeof reason === 'string') return reason
  if (reason == null) return String(reason)
  return `非Error値によるPromise拒否 (${reason.constructor?.name || typeof reason})`
}

process.on('unhandledRejection', (reason) => {
  const detail = describeFailure(reason)
  writeDiagnosticLog(`[unhandledRejection] ${detail}`)
  pushLog(`未処理の非同期エラーを検出しました:\n${detail}`, 'error')
})
process.on('uncaughtExceptionMonitor', (error, origin) => {
  writeDiagnosticLog(`[uncaughtExceptionMonitor:${origin}] ${describeFailure(error)}`)
})
process.on('exit', (code) => {
  writeDiagnosticLog(`[process.exit] code=${code}`)
})

// A third-party Bedrock plugin can throw outside the Promise/event chain.
// Keep the console available, but fail closed: disconnect active bots because
// continuing after an uncaught exception could leave protocol state corrupted.
process.on('uncaughtException', (error) => {
  writeDiagnosticLog(`[uncaughtException] ${describeFailure(error)}`)
  pushLog(`致命的な内部エラーを検出しました。安全のため接続中のBotを停止します:\n${describeFailure(error)}`, 'error')
  for (const bot of bots.values()) {
    bot.hadError = true
    bot.lastError = safeErrorMessage(error)
    bot.movementRequestId++
    clearInterval(bot.movementTimer)
    bot.movementTimer = null
    try { bot.agent?.clearControlStates() } catch {}
    try { bot.client?.disconnect('Internal application error') } catch {
      try { bot.client?.close() } catch {}
    }
    bot.client = null
    bot.agent = null
    bot.connectionStarting = false
    bot.pathfinderReady = false
    setBotStatus(bot, 'error', { lastError: bot.lastError })
  }
  dialog.showErrorBox('Bedrock Bot Console - 内部エラー', `${safeErrorMessage(error)}\n\n詳細はアプリのログを確認してください。`)
})
process.on('warning', (warning) => {
  writeDiagnosticLog(`[process.warning] ${warning.name}: ${warning.message}\n${warning.stack || ''}`)
  pushLog(`Node.js警告: ${warning.name}: ${warning.message}`, 'warning')
})

function diagnosticValue (value) {
  if (value == null) return ''
  if (typeof value === 'bigint') return value.toString()
  if (Array.isArray(value)) return value.map(part => Number(part) >>> 0).join(':')
  return String(value)
}

function rounded (value) {
  return Number.isFinite(value) ? Math.round(value * 100) / 100 : null
}

function publicBot (bot) {
  const entity = bot.agent?.entity
  const parent = bot.parentBotId ? bots.get(bot.parentBotId) : null
  const guestCount = bot.parentBotId ? 0 : Array.from(bots.values()).filter(item => item.parentBotId === bot.id).length
  const pos = entity?.position
  return {
    id: bot.id,
    label: bot.label,
    isGuest: !!bot.parentBotId,
    parentBotId: bot.parentBotId || '',
    parentBotLabel: parent?.label || '',
    subClientId: bot.parentBotId ? Number(bot.subClientId) || 0 : 0,
    guestCount,
    guestLimit: MAX_SUB_CLIENTS,
    targetType: bot.targetType || 'none',
    targetId: bot.targetId || '',
    networkId: bot.networkId || '',
    worldName: bot.worldName || '',
    friendWorldSelection: bot.friendWorldSelection ? { ...bot.friendWorldSelection } : null,
    skin: bot.skinMeta ? { ...bot.skinMeta } : null,
    skinHistory: normalizeSkinHistory(bot.skinHistory).map(entry => ({ ...entry.skinMeta })),
    skinFallbackActive: bot.skinFallbackActive === true,
    selectedHotbarSlot: Number.isInteger(bot.agent?.quickBarSlot) ? bot.agent.quickBarSlot : 0,
    movementMode: normalizeBotMovementMode(bot.movementMode),
    modules: normalizeBotModules(bot.modules),
    moduleStatus: {
      itemUse: bot.itemUseStatus || '未実行',
      containerSupply: bot.containerSupplyStatus || '未実行',
      reconnectAttempts: bot.reconnectAttempts || 0,
      itemUseRunning: bot.itemUseRunning === true,
      containerSupplyRunning: bot.containerSupplyRunning === true,
      autoFishing: bot.autoFishingStatus || '未実行',
      autoFishingRunning: bot.autoFishingRunning === true,
      lookDirection: bot.lookDirectionStatus || '未実行'
    },
    autoReconnect: {
      enabled: !bot.parentBotId,
      status: bot.parentBotId ? '親Botに連動' : (bot.reconnectStatus || '待機中'),
      attempts: bot.reconnectAttempts || 0,
      delayMs: bot.reconnectDelayMs || 0
    },
    targetLabel: describeBotTarget(bot),
    status: bot.status,
    connectionActive: !!(bot.agent || bot.client || bot.connectionStarting),
    accountStatus: bot.accountStatus || 'unverified',
    accountError: bot.accountError || '',
    playerName: bot.playerName || '',
    lastError: bot.lastError || '',
    position: pos ? { x: rounded(pos.x), y: rounded(pos.y), z: rounded(pos.z) } : null,
    health: Number.isFinite(bot.agent?.health) ? rounded(bot.agent.health) : null,
    food: Number.isFinite(bot.agent?.food) ? rounded(bot.agent.food) : null,
    movementStatus: bot.movementStatus || '停止中',
    pathfinderReady: !!bot.pathfinderReady,
    worldSupport: bot.agent?._bedrockWorldSupport?.supported ?? false,
    worldSupportReason: bot.agent?._bedrockWorldSupport?.reason || '',
    startGameReceived: !!bot.startGameReceived,
    movementAuthority: bot.movementAuthority || '',
    correctionPackets: bot.correctionPackets || 0,
    levelChunkPackets: bot.levelChunkPackets || 0,
    subchunkPackets: bot.subchunkPackets || 0,
    worldColumnsLoaded: bot.worldColumnsLoaded || 0,
    lastServerTick: bot.lastServerTick || ''
  }
}

function publishBot (bot) {
  send('bot:updated', publicBot(bot))
}


function cleanLabel (value) {
  const label = String(value || '').trim()
  if (!label || label.length > 32) return null
  return label
}


function createBotRecord (saved) {
  return {
    ...saved,
    modules: normalizeBotModules(saved.modules),
    parentBotId: saved.parentBotId || '',
    subClientId: saved.parentBotId ? Number(saved.subClientId) || 0 : 0,
    targetType: saved.targetType || 'none',
    targetId: saved.targetId || '',
    networkId: saved.networkId || '',
    worldName: saved.worldName || '',
    friendWorldSelection: saved.friendWorldSelection && typeof saved.friendWorldSelection === 'object' ? saved.friendWorldSelection : null,
    skinData: saved.skinData && typeof saved.skinData === 'object' ? saved.skinData : null,
    skinMeta: saved.skinMeta && typeof saved.skinMeta === 'object' ? saved.skinMeta : null,
    skinHistory: normalizeSkinHistory(saved.skinHistory?.length ? saved.skinHistory : (saved.skinData && saved.skinMeta ? [{ skinData: saved.skinData, skinMeta: saved.skinMeta }] : [])),
    skinFallbackActive: false,
    skinFallbackPending: false,
    skinFallbackUsed: false,
    autoReconnectEligible: false,
    resumeModulesAfterReconnect: null,
    moduleResumeTimer: null,
    movementMode: normalizeBotMovementMode(saved.movementMode),
    status: 'disconnected',
    client: null,
    agent: null,
    connectionStarting: false,
    connectionAttempt: 0,
    connectionAbortController: null,
    authStarting: false,
    authflow: null,
    accountStatus: saved.parentBotId ? 'shared' : 'unverified',
    accountError: '',
    manualDisconnect: false,
    hadError: false,
    playerName: '',
    lastError: '',
    movementStatus: '停止中',
    pathfinderReady: false,
    movementTimer: null,
    lastUiPositionUpdate: 0,
    movementRequestId: 0,
    startGameReceived: false,
    movementAuthority: '',
    correctionPackets: 0,
    levelChunkPackets: 0,
    subchunkPackets: 0,
    worldColumnsLoaded: 0,
    lastServerTick: '',
    chatHistory: [],
    inventoryPublishTimer: null,
    inventoryDropBusy: false,
    inventoryMoveBusy: false,
    itemUseTimer: null,
    itemUseRunning: false,
    itemUseBusy: false,
    itemUseGeneration: 0,
    itemUseSlot: null,
    itemUseStatus: '未実行',
    autoFishingTimer: null,
    autoFishingRunning: false,
    autoFishingBusy: false,
    autoFishingGeneration: 0,
    autoFishingStatus: '未実行',
    lookDirectionStatus: '未実行',
    autoFishingCancelWait: null,
    autoFishingHookId: null,
    containerSupplyTimer: null,
    containerSupplyRunning: false,
    containerSupplyBusy: false,
    containerSupplyGeneration: 0,
    containerSupplyNavigating: false,
    containerSupplyStatus: '未実行',
    reconnectTimer: null,
    reconnectAttempts: 0,
    reconnectStatus: '待機中',
    reconnectDelayMs: 0,
    hasJoinedWorld: false,
    kicked: false
  }
}

function describeBotTarget (bot) {
  if (bot?.parentBotId) {
    const parent = bots.get(bot.parentBotId)
    return parent ? `親Bot「${parent.label}」の参加先を共有 (SubClient ${bot.subClientId})` : '親Botが見つかりません'
  }
  if (!bot || bot.targetType === 'none') return '参加先未設定'
  if (bot.targetType === 'friend-world') return 'フレンドのワールド（参加時に選択）'
  if (bot.targetType === 'realm') return bot.targetId ? `Realms：${bot.worldName || bot.targetId}` : 'Realms（一覧から選択）'
  if (bot.targetType === 'lan-world') return bot.networkId ? `${bot.worldName || 'LANワールド'}（LAN）` : 'LANワールド（未検索）'
  const server = settings.servers.find(item => item.id === bot.targetId)
  return server ? `${server.label} · ${server.host}:${server.port}` : 'サーバー設定が見つかりません'
}

function publicServerProfiles () {
  return settings.servers.map(({ id, label, host, port, mode, signallingUrl, lastSuccessfulMode, lastSuccessfulAt }) => ({
    id, label, host, port, mode, signallingUrl, lastSuccessfulMode: lastSuccessfulMode || '', lastSuccessfulAt: lastSuccessfulAt || ''
  }))
}

async function loadSettings () {
  const userDataPath = app.getPath('userData')
  const file = path.join(userDataPath, 'settings.json')
  writeDiagnosticLog(`[settings] Loading settings from ${file}`)
  const loaded = await readSettingsFile(file)
  if (!loaded.exists) {
    settings = { servers: [], bots: [], trustedServerKeys: {}, installedMods: [] }
    writeDiagnosticLog('[settings] No settings file exists; starting a new profile.')
    await saveSettings()
    return
  }

  const parsed = loaded.parsed
  settings = migrateSettings(parsed)
  settings.installedMods = normalizeInstalledMods(parsed.installedMods, parsed.bots)

  // Keep the pre-migration file so a future schema problem cannot destroy the
  // user's last readable settings snapshot.
  const backupFile = `${file}.pre-migration.bak`
  try {
    await fs.copyFile(file, backupFile, fsSync.constants.COPYFILE_EXCL)
    writeDiagnosticLog(`[settings] Preserved original settings at ${backupFile}`)
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
  }

  for (const saved of settings.bots) {
    const bot = createBotRecord(saved)
    if (!bot.parentBotId) {
      try {
        if (await hasEncryptedAuthCache(userDataPath, bot.id)) bot.accountStatus = 'saved'
      } catch (error) {
        pushLog(`${bot.label}: 保存済み認証情報の確認に失敗しました: ${error.message}`, 'warning', bot.id)
      }
    } else {
      bot.accountStatus = 'shared'
    }
    bots.set(saved.id, bot)
  }
  writeDiagnosticLog(`[settings] Loaded ${settings.bots.length} Bots, ${settings.servers.length} servers and ${settings.installedMods.length} installed Mods.`)
  await saveSettings()
}

function saveSettings () {
  const snapshot = {
    installedMods: [...(settings.installedMods || [])],
    servers: settings.servers.map(({ id, label, host, port, mode, signallingUrl, lastSuccessfulMode, lastSuccessfulAt }) => ({
      id, label, host, port, mode, signallingUrl, lastSuccessfulMode: lastSuccessfulMode || '', lastSuccessfulAt: lastSuccessfulAt || ''
    })),
    trustedServerKeys: { ...settings.trustedServerKeys },
    bots: Array.from(bots.values()).map(({ id, label, targetType, targetId, networkId, worldName, movementMode, modules, parentBotId, subClientId, friendWorldSelection, skinData, skinMeta, skinHistory }) => ({
      id, label, targetType, targetId, networkId, worldName, movementMode: normalizeBotMovementMode(movementMode), modules: normalizeBotModules(modules),
      friendWorldSelection: friendWorldSelection || null, skinData: skinData || null, skinMeta: skinMeta || null,
      skinHistory: normalizeSkinHistory(skinHistory),
      ...(parentBotId ? { parentBotId, subClientId } : {})
    }))
  }
  settingsSaveQueue = settingsSaveQueue.catch(() => {}).then(async () => {
    const file = path.join(app.getPath('userData'), 'settings.json')
    await fs.mkdir(path.dirname(file), { recursive: true })
    const temp = `${file}.${randomUUID()}.tmp`
    try {
      await fs.writeFile(temp, JSON.stringify(snapshot, null, 2), 'utf8')
      await fs.rename(temp, file)
    } catch (error) {
      try { await fs.rm(temp, { force: true }) } catch {}
      throw error
    }
  })
  return settingsSaveQueue
}

// prismarine-auth supports a CacheFactory. Electron's async decrypt API
// returns { shouldReEncrypt, result }; auth-cache.js unwraps `result` before
// JSON parsing and keeps the encrypted cache compatible with the sync API.
function encryptedAuthCacheFactory (botId) {
  return createEncryptedAuthCacheFactory({
    userDataPath: app.getPath('userData'),
    safeStorage
  })(botId)
}

function createAuthflowForBot (bot) {
  return new Authflow(
    bot.id,
    encryptedAuthCacheFactory(bot.id),
    { flow: 'live', authTitle: Titles.MinecraftNintendoSwitch, deviceType: 'Nintendo' },
    (data) => onMicrosoftDeviceCode(bot, data)
  )
}

function restoreSavedAuthentications () {
  for (const bot of bots.values()) {
    if (bot.parentBotId || bot.accountStatus !== 'saved' || bot.authStarting) continue
    bot.authStarting = true
    publishAccountStatus(bot, 'authenticating')
    pushLog(`${bot.label}: 保存済みのMicrosoft / Xbox認証情報を復元しています。`, 'info', bot.id)
    void restoreSavedAuthflow(bot, {
      hasCache: (botId) => hasEncryptedAuthCache(app.getPath('userData'), botId),
      createAuthflow: createAuthflowForBot
    }).then((result) => {
      if (!bots.has(bot.id)) return
      bot.authflow = result.authflow
      bot.pendingAuthCode = null
      publishAccountStatus(bot, 'authenticated')
      pushLog(`${bot.label}: 保存済みのMicrosoft / Xbox認証を復元しました。ワールド参加できます。`, 'success', bot.id)
    }).catch((error) => {
      if (!bots.has(bot.id)) return
      bot.authflow = null
      if (!bot.pendingAuthCode) {
        publishAccountStatus(bot, 'saved', safeErrorMessage(error))
        pushLog(`${bot.label}: 保存済み認証を復元できませんでした。再認証が必要です: ${safeErrorMessage(error)}`, 'warning', bot.id)
      }
    }).finally(() => {
      if (!bots.has(bot.id)) return
      bot.authStarting = false
      publishBot(bot)
    })
  }
}

function setBotStatus (bot, status, extra = {}) {
  bot.status = status
  Object.assign(bot, extra)
  publishBot(bot)
}

function preparePathfinder (bot) {
  const agent = bot.agent
  if (!requiresPlayerInput(bot?.movementMode)) {
    bot.pathfinderReady = false
    return
  }
  if (!agent || !agent.pathfinder) return
  try {
    const movement = new Movements(agent)
    // Coordinate navigation must not mine or place blocks in this first movement build.
    movement.canDig = false
    movement.allow1by1towers = false
    movement.allowParkour = true
    agent.pathfinder.setMovements(movement)
    bot.pathfinderReady = true
    bot.pathfinderError = ''
    pushLog(`${bot.label}: 経路探索の準備ができました。`, 'success', bot.id)
  } catch (error) {
    bot.pathfinderReady = false
    bot.pathfinderError = error.message
    pushLog(`${bot.label}: 経路探索を初期化できませんでした: ${error.message}`, 'warning', bot.id)
  }
  publishBot(bot)
}

function installBotDimensionSync (bot, agent) {
  return installBedrockDimensionSync(agent, {
    onStart: ({ dimension, positionPending }) => {
      bot.movementRequestId++
      bot.movementStatus = 'ディメンション移動中'
      bot.pathfinderReady = false
      bot.worldColumnsLoaded = 0
      bot.levelChunkPackets = 0
      bot.subchunkPackets = 0
      if (bot.containerSupplyRunning || bot.containerSupplyBusy) stopContainerSupply(bot, 'ディメンション移動中')
      publishBot(bot)
      pushLog(`${bot.label}: ディメンション切替を検出しました (dimension=${dimension}${positionPending ? " / 到着座標待ち" : ""}). 移動入力を一時停止します。`, 'info', bot.id)
    },
    onComplete: ({ dimension }) => {
      bot.movementStatus = '停止中'
      bot.pathfinderReady = false
      preparePathfinder(bot)
      publishBot(bot)
      pushLog(`${bot.label}: ディメンション切替後の座標・移動tickを再同期しました (dimension=${dimension}).`, 'success', bot.id)
    },
    onError: (error) => {
      pushLog(`${bot.label}: ディメンション同期エラー: ${safeErrorMessage(error)}`, 'warning', bot.id)
    }
  })
}

function publishAccountStatus (bot, status, error = '') {
  bot.accountStatus = status
  bot.accountError = error
  publishBot(bot)
}

function onMicrosoftDeviceCode (bot, data) {
  publishAccountStatus(bot, 'authenticating')
  const authInfo = {
    botId: bot.id,
    botLabel: bot.label,
    userCode: data?.user_code || data?.userCode || '',
    verificationUri: data?.verification_uri || data?.verificationUri || 'https://www.microsoft.com/link',
    message: data?.message || '表示されたコードをMicrosoftの認証ページに入力してください。'
  }
  bot.pendingAuthCode = authInfo
  send('auth:device-code', authInfo)
  pushLog(`${bot.label}: Microsoftのデバイスコード認証が必要です。`, 'info', bot.id)
}

function askForWorldSelection (bot, sessions, attemptId, isAutomaticReconnect = false) {
  if (!Array.isArray(sessions) || sessions.length === 0) throw new Error('参加可能なワールドが見つかりませんでした。')
  if (shouldAutoSelectPreviousFriendWorld(isAutomaticReconnect) && bot.friendWorldSelection) {
    const matched = findMatchingFriendWorldSession(sessions, bot.friendWorldSelection)
    if (matched) {
      const label = matched.identity?.worldName || matched.identity?.hostName || '保存済みワールド'
      pushLog(`${bot.label}: 前回参加したフレンドワールド「${label}」を自動選択しました。`, 'success', bot.id)
      return Promise.resolve(matched.session)
    }
    pushLog(`${bot.label}: 前回のフレンドワールドを一覧から特定できませんでした。選択画面を表示します。`, 'warning', bot.id)
  }
  const requestId = randomUUID()
  const safeSessions = sessions.map((session, index) => {
    const properties = session?.customProperties || {}
    const reference = session?.sessionRef || {}
    return {
      id: String(index),
      label: String(properties.worldName || properties.hostName || reference.templateName || `ワールド ${index + 1}`),
      details: [properties.version, reference.templateName].filter(Boolean).join(' · ')
    }
  })
  return new Promise((settle, reject) => {
    const timer = setTimeout(() => {
      pendingWorldSelections.delete(requestId)
      reject(new Error('ワールド選択がタイムアウトしました。'))
    }, 120000)
    pendingWorldSelections.set(requestId, {
      botId: bot.id,
      attemptId,
      sessions,
      resolve: async (index) => {
        clearTimeout(timer)
        bot.friendWorldSelection = buildFriendWorldIdentity(sessions[index])
        try { await saveSettings() } catch (error) {
          pushLog(`${bot.label}: 選択したフレンドワールドの保存に失敗しました: ${error.message}`, 'warning', bot.id)
        }
        settle(sessions[index])
      },
      reject: (error) => { clearTimeout(timer); reject(error) }
    })
    send('world:sessions', { requestId, botId: bot.id, botLabel: bot.label, sessions: safeSessions })
    pushLog(`${bot.label}: Xboxで参加可能なワールドが${sessions.length}件見つかりました。参加先を選択してください。`, 'info', bot.id)
  })
}

function requestServerKeyApproval (bot, fingerprint, origin, attemptId) {
  const key = serverOriginKey(origin)
  const trustedFingerprints = getTrustedServerKeyFingerprints(settings.trustedServerKeys, origin)
  if (trustedFingerprints.includes(fingerprint)) return Promise.resolve(true)

  const previouslyTrusted = trustedFingerprints.length > 0
  const requestId = randomUUID()
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      pendingServerKeyApprovals.delete(requestId)
      resolve(false)
    }, 60000)
    pendingServerKeyApprovals.set(requestId, {
      botId: bot.id,
      attemptId,
      key,
      fingerprint,
      origin,
      previouslyTrusted,
      resolve: (approved) => { clearTimeout(timer); resolve(approved) }
    })
    send('security:server-key-approval', {
      requestId,
      botId: bot.id,
      botLabel: bot.label,
      fingerprint,
      origin,
      previouslyTrusted
    })
    pushLog(previouslyTrusted
      ? `${bot.label}: ${origin} から以前と異なるNetherNetサーバー鍵が提示されました。追加の信頼確認が必要です。`
      : `${bot.label}: ${origin} のNetherNetサーバー鍵を確認してください。`, 'warning', bot.id)
  })
}

async function resolveServerKeyApproval (requestId, approved) {
  const pending = pendingServerKeyApprovals.get(String(requestId))
  if (!pending) throw new Error('サーバー鍵の確認要求が見つからないか、期限切れです。')
  pendingServerKeyApprovals.delete(String(requestId))
  if (approved === true) {
    addTrustedServerKey(settings.trustedServerKeys, pending.origin, pending.fingerprint)
    await saveSettings()
    pushLog(pending.previouslyTrusted
      ? `${pending.botId}: ${pending.origin} の追加サーバー鍵を既存の信頼情報を残して保存しました。`
      : `${pending.botId}: ${pending.origin} のサーバー鍵をこのPCに保存しました。`, 'success', pending.botId)
    pending.resolve(true)
    return true
  }
  pending.resolve(false)
  return false
}

function addServerProfile (input) {
  const profile = normalizeServerProfile(input)
  const existing = settings.servers.find(item => item.host.toLowerCase() === profile.host.toLowerCase() && item.port === profile.port && item.mode === profile.mode && (item.signallingUrl || '') === profile.signallingUrl)
  if (existing) return existing
  settings.servers.push(profile)
  saveSettings().catch(error => pushLog(`サーバー設定の保存に失敗しました: ${error.message}`, 'warning'))
  send('servers:updated', publicServerProfiles())
  pushLog(`接続先「${profile.label}」を登録しました。`, 'success')
  return profile
}

async function updateServerProfile (serverId, input) {
  const index = settings.servers.findIndex(item => item.id === String(serverId || ''))
  if (index < 0) throw new Error('編集する接続先が見つかりません。')
  const previous = settings.servers[index]
  const profile = normalizeServerProfile(input)
  const duplicate = settings.servers.find(item =>
    item.id !== previous.id &&
    item.host.toLowerCase() === profile.host.toLowerCase() &&
    item.port === profile.port &&
    item.mode === profile.mode &&
    (item.signallingUrl || '') === profile.signallingUrl
  )
  if (duplicate) throw new Error(`同じ接続先「${duplicate.label}」が既に登録されています。`)

  profile.id = previous.id
  const sameEndpoint = previous.host.toLowerCase() === profile.host.toLowerCase() &&
    previous.port === profile.port &&
    previous.mode === profile.mode &&
    (previous.signallingUrl || '') === (profile.signallingUrl || '')
  if (sameEndpoint) {
    profile.lastSuccessfulMode = previous.lastSuccessfulMode || ''
    profile.lastSuccessfulAt = previous.lastSuccessfulAt || ''
  } else {
    profile.lastSuccessfulMode = ''
    profile.lastSuccessfulAt = ''
  }

  settings.servers[index] = profile
  try {
    await saveSettings()
  } catch (error) {
    settings.servers[index] = previous
    throw error
  }
  send('servers:updated', publicServerProfiles())
  pushLog(`接続先「${previous.label}」を「${profile.label}」に編集しました。`, 'success')
  return profile
}

function addHiveAsiaPreset () {
  return addServerProfile({
    label: 'The Hive（アジア）',
    host: 'as.nethernet.playhive.com',
    port: DEFAULT_PORT,
    mode: 'http',
    signallingUrl: 'https://as.nethernet.playhive.com'
  })
}

function removeServerProfile (serverId) {
  const profile = settings.servers.find(item => item.id === serverId)
  if (!profile) return
  if (Array.from(bots.values()).some(bot => bot.targetType === 'server' && bot.targetId === serverId)) {
    throw new Error('この接続先を使用しているBotがあります。先にBotの参加先を変更してください。')
  }
  settings.servers = settings.servers.filter(item => item.id !== serverId)
  saveSettings().catch(error => pushLog(`サーバー設定の保存に失敗しました: ${error.message}`, 'warning'))
  send('servers:updated', publicServerProfiles())
  pushLog(`接続先「${profile.label}」を削除しました。`, 'info')
}

async function resetServerKey (serverId) {
  const profile = settings.servers.find(item => item.id === String(serverId || ''))
  if (!profile) throw new Error('接続先が見つかりません。')
  if (profile.mode === 'raknet') throw new Error('RakNet接続先にはNetherNetサーバー鍵がありません。')

  const activeBot = Array.from(bots.values()).find(bot =>
    bot.targetType === 'server' &&
    bot.targetId === profile.id &&
    (bot.connectionStarting || bot.client || ['connecting', 'joining', 'connected'].includes(bot.status))
  )
  if (activeBot) {
    throw new Error(`Bot「${activeBot.label}」がこの接続先を使用中です。先にBotを切断してください。`)
  }

  const origin = serverHttpSignallingOrigin(profile)
  const key = serverOriginKey(origin)
  const previous = settings.trustedServerKeys[key]
  if (!resetTrustedServerKey(settings.trustedServerKeys, origin)) {
    pushLog(`接続先「${profile.label}」にはリセット対象の保存済み鍵がありません。`, 'info')
    return { reset: false, origin }
  }

  try {
    await saveSettings()
  } catch (error) {
    settings.trustedServerKeys[key] = previous
    throw error
  }

  pushLog(`接続先「${profile.label}」のサーバー鍵の信頼情報をリセットしました。次回接続時に新しい鍵を確認します。`, 'success')
  return { reset: true, origin }
}

function setBotTarget (botId, input) {
  const bot = bots.get(botId)
  if (!bot) throw new Error('Botが見つかりません。')
  if (bot.parentBotId) throw new Error('ゲストBotの参加先は親Botと共有されます。')
  if (bot.client || bot.connectionStarting) throw new Error('接続中は参加先を変更できません。先に切断してください。')
  clearTimeout(bot.reconnectTimer)
  bot.reconnectTimer = null
  bot.reconnectAttempts = 0
  bot.reconnectDelayMs = 0
  bot.reconnectStatus = '待機中'
  const target = normalizeTarget(input, settings.servers)
  bot.targetType = target.type
  bot.targetId = target.serverId
  bot.networkId = target.networkId
  bot.worldName = target.worldName
  for (const guest of bots.values()) {
    if (guest.parentBotId !== bot.id) continue
    guest.targetType = bot.targetType
    guest.targetId = bot.targetId
    guest.networkId = bot.networkId
    guest.worldName = bot.worldName
    publishBot(guest)
  }
  saveSettings().catch(error => pushLog(`参加先の保存に失敗しました: ${error.message}`, 'warning'))
  publishBot(bot)
  pushLog(`${bot.label}: 参加先を「${describeBotTarget(bot)}」に設定しました。`, 'info', bot.id)
  return publicBot(bot)
}

async function discoverLanWorldsForBot (botId) {
  const bot = bots.get(botId)
  if (!bot) throw new Error('Botが見つかりません。')
  if (bot.parentBotId) throw new Error('ゲストBotは親Botの参加先を共有します。')
  if (bot.client || bot.connectionStarting) throw new Error('接続中はLANワールドを検索できません。')
  pushLog(`${bot.label}: LAN上のNetherNetワールドを複数検索しています。`, 'info', bot.id)
  try {
    const worlds = await discoverLanWorlds(6000)
    pushLog(worlds.length
      ? `${bot.label}: LANワールドを${worlds.length}件検出しました。`
      : `${bot.label}: LANワールドは見つかりませんでした。`, worlds.length ? 'success' : 'warning', bot.id)
    return worlds
  } catch (error) {
    pushLog(`${bot.label}: LAN検索に失敗しました: ${describeFailure(error)}`, 'warning', bot.id)
    throw error
  }
}

async function discoverLanWorld (botId) {
  const worlds = await discoverLanWorldsForBot(botId)
  if (!worlds.length) throw new Error('LAN上に参加可能なワールドが見つかりませんでした。')
  return worlds[0]
}

async function getBotRealms (botId) {
  const bot = bots.get(botId)
  if (!bot) throw new Error('Botが見つかりません。')
  const accountBot = bot.parentBotId ? bots.get(bot.parentBotId) : bot
  if (!accountBot?.authflow || accountBot.accountStatus !== 'authenticated') {
    throw new Error('先にこのBotのMicrosoft / Xboxアカウントを認証してください。')
  }
  pushLog(`${bot.label}: 認証済みアカウントのRealms一覧を取得しています。`, 'info', bot.id)
  try {
    const realms = await listRealms(accountBot.authflow, MC_VERSION)
    pushLog(`${bot.label}: Realmsを${realms.length}件取得しました。`, realms.length ? 'success' : 'warning', bot.id)
    return realms
  } catch (error) {
    pushLog(`${bot.label}: Realms一覧の取得に失敗しました: ${describeFailure(error)}`, 'warning', bot.id)
    throw error
  }
}

async function getBotRealmFromInvite (botId, inviteCode) {
  const bot = bots.get(botId)
  if (!bot) throw new Error('Botが見つかりません。')
  if (bot.parentBotId) throw new Error('ゲストBotではなく親Botのアカウントで招待コードを登録してください。')
  if (!bot.authflow || bot.accountStatus !== 'authenticated') throw new Error('先にこのBotのMicrosoft / Xboxアカウントを認証してください。')
  pushLog(`${bot.label}: Realms招待コードを確認しています。`, 'info', bot.id)
  try {
    const realm = await getRealmFromInvite(bot.authflow, inviteCode, MC_VERSION)
    pushLog(`${bot.label}: Realm「${realm.name}」の招待を受け入れました。`, 'success', bot.id)
    return realm
  } catch (error) {
    pushLog(`${bot.label}: Realms招待コードの確認に失敗しました: ${describeFailure(error)}`, 'warning', bot.id)
    throw error
  }
}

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
    nethernet.serverKeys = getTrustedServerKeyFingerprints(settings.trustedServerKeys, expectedOrigin)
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

async function authenticateBot (botId) {
  const bot = bots.get(botId)
  if (bot?.parentBotId) throw new Error('ゲストBotは親アカウントの認証を共有するため、個別認証は不要です。')
  assertCanAuthenticate(bot)
  bot.authStarting = true
  publishAccountStatus(bot, 'authenticating')
  pushLog(`${bot.label}: Microsoft / Xboxアカウント認証を開始します。ワールドにはまだ参加しません。`, 'info', bot.id)

  try {
    const encryptionAvailable = typeof safeStorage.isAsyncEncryptionAvailable === 'function'
      ? await safeStorage.isAsyncEncryptionAvailable()
      : safeStorage.isEncryptionAvailable()
    if (!encryptionAvailable) throw new Error('Windowsの安全な認証情報保存機能を利用できません。')

    // Match bedrock-protocol 3.60.1's online Bedrock defaults. The Authflow is
    // retained and later passed to Mineflayer so world joining reuses this login.
    const authflow = createAuthflowForBot(bot)
    bot.authflow = authflow
    const xbox = await authflow.getXboxToken()
    if (!xbox?.XSTSToken || !xbox?.userXUID) {
      throw new Error('Microsoft / Xboxから有効な認証トークンを取得できませんでした。')
    }

    publishAccountStatus(bot, 'authenticated')
    pushLog(`${bot.label}: Microsoft / Xboxアカウント認証が完了しました。次に「ワールド参加」を押してください。`, 'success', bot.id)
    return publicBot(bot)
  } catch (error) {
    bot.authflow = null
    publishAccountStatus(bot, 'error', safeErrorMessage(error))
    pushLog(`${bot.label}: アカウント認証に失敗しました: ${describeFailure(error)}`, 'error', bot.id)
    throw error
  } finally {
    bot.authStarting = false
    publishBot(bot)
  }
}

async function connectBot (botId, options = {}) {
  const bot = bots.get(botId)
  if (!bot) throw new Error('Botが見つかりません。')
  if (bot.parentBotId) {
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
  assertCanJoinWorld(bot)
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

  let connectionOptions
  let connectionMethod = ''
  let serverProfileId = ''
  try {
    if (bot.targetType === 'server') {
      const profile = settings.servers.find(item => item.id === bot.targetId)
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
    if (bot.connectionAttempt !== attemptId || abortController.signal.aborted) return publicBot(bot)
    bot.connectionStarting = false
    bot.connectionAbortController = null
    bot.hadError = true
    bot.lastError = safeErrorMessage(error)
    setBotStatus(bot, 'error', { lastError: bot.lastError })
    pushLog(`${bot.label}: 接続先の準備に失敗しました: ${describeFailure(error)}`, 'error', bot.id)
    scheduleBotReconnect(bot, bot.lastError, false)
    throw error
  }

  if (bot.connectionAttempt !== attemptId || abortController.signal.aborted) return publicBot(bot)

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
  agent._client.on('correct_player_move_prediction', (packet) => {
    if (bot.agent !== agent) return
    bot.correctionPackets++
    if (packet?.tick != null) bot.lastServerTick = diagnosticValue(packet.tick)
  })
  agent._client.on('level_chunk', () => { if (bot.agent === agent) bot.levelChunkPackets++ })
  agent._client.on('subchunk', () => { if (bot.agent === agent) bot.subchunkPackets++ })
  for (const packetName of ['inventory_content', 'inventory_slot', 'inventory_transaction', 'item_stack_response']) {
    agent._client.on(packetName, () => queueBotInventoryPublish(bot, agent))
  }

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
      const profile = settings.servers.find(item => item.id === serverProfileId)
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
  agent.on('chat', (username, message, translate, messageObject) => {
    if (bot.agent !== agent) return
    const sender = String(username || '')
    if (sender && sender === String(agent.username || bot.playerName || '')) return
    const source = messageObject || (translate ? { translate } : message)
    recordBotChatMessage(bot, 'incoming', sender, source, message)
  })
  agent.on('whisper', (username, message, translate, messageObject) => {
    if (bot.agent !== agent) return
    const sender = String(username || '')
    if (sender && sender === String(agent.username || bot.playerName || '')) return
    const source = messageObject || (translate ? { translate } : message)
    recordBotChatMessage(bot, 'incoming', sender ? sender + ' (whisper)' : 'Whisper', source, message)
  })
  agent.on('message', (message, position, source) => {
    if (bot.agent !== agent || position !== 'system') return
    recordBotChatMessage(bot, 'system', String(source || 'System'), message, message?.toString?.() ?? message)
  })
  agent.on('heldItemChanged', () => {
    if (bot.agent === agent) queueBotInventoryPublish(bot, agent)
  })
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
  agent.on('move', () => {
    if (bot.agent !== agent) return
    const now = Date.now()
    if (now - bot.lastUiPositionUpdate >= 500) {
      bot.lastUiPositionUpdate = now
      publishBot(bot)
    }
  })
  agent.on('chunkColumnLoad', () => {
    if (bot.agent !== agent) return
    bot.worldColumnsLoaded++
    publishBot(bot)
  })
  agent.on('health', () => { if (bot.agent === agent) publishBot(bot) })
  agent.on('food', () => { if (bot.agent === agent) publishBot(bot) })
  agent.on('goal_reached', () => {
    if (bot.agent !== agent) return
    bot.movementStatus = '目的地に到着しました'
    publishBot(bot)
    pushLog(`${bot.label}: 指定座標付近に到着しました。`, 'success', bot.id)
  })
  agent.on('path_update', (result) => {
    if (bot.agent !== agent || !String(bot.movementStatus).startsWith('座標移動中')) return
    if (result?.status === 'noPath' || result?.status === 'timeout') {
      bot.movementStatus = '経路を見つけられませんでした'
      publishBot(bot)
      pushLog(`${bot.label}: 目的地までの経路を見つけられませんでした。`, 'warning', bot.id)
    }
  })
  agent.on('blockUpdateError', (_pos, runtimeId) => {
    if (bot.agent !== agent) return
    pushLog(`${bot.label}: 未知のブロックID ${runtimeId} を受信しました。地形データに影響する可能性があります。`, 'warning', bot.id)
  })
  publishBot(bot)
}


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

async function joinGuestBot (parent, guest, options = {}) {
  if (!parent || parent.parentBotId || parent.status !== 'connected' || !parent.client || !parent.agent) {
    throw new Error('先に親Botをワールドに参加させてください。')
  }
  if (!guest || guest.parentBotId !== parent.id) throw new Error('親BotとゲストBotの組み合わせが正しくありません。')
  if (guest.agent || guest.client || guest.connectionStarting) return publicBot(guest)
  const subClientId = Number(guest.subClientId)
  guest.connectionStarting = true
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

  agent._client.on('start_game', (packet) => {
    if (guest.agent !== agent) return
    guest.startGameReceived = true
    guest.movementAuthority = packet?.movement_authority == null ? '共有接続' : String(packet.movement_authority)
    guest.lastServerTick = diagnosticValue(packet?.current_tick)
    publishBot(guest)
  })
  agent._client.on('correct_player_move_prediction', (packet) => {
    if (guest.agent !== agent) return
    guest.correctionPackets++
    if (packet?.tick != null) guest.lastServerTick = diagnosticValue(packet.tick)
  })
  agent._client.on('level_chunk', () => { if (guest.agent === agent) guest.levelChunkPackets++ })
  agent._client.on('subchunk', () => { if (guest.agent === agent) guest.subchunkPackets++ })
  agent.on('chat', (username, message, translate, messageObject) => {
    if (guest.agent !== agent) return
    const sender = String(username || '')
    if (sender && sender === String(agent.username || guest.playerName || '')) return
    const source = messageObject || (translate ? { translate } : message)
    recordBotChatMessage(guest, 'incoming', sender, source, message)
  })
  agent.on('whisper', (username, message, translate, messageObject) => {
    if (guest.agent !== agent) return
    const sender = String(username || '')
    if (sender && sender === String(agent.username || guest.playerName || '')) return
    const source = messageObject || (translate ? { translate } : message)
    recordBotChatMessage(guest, 'incoming', sender ? sender + ' (whisper)' : 'Whisper', source, message)
  })
  agent.on('message', (message, position, source) => {
    if (guest.agent !== agent || position !== 'system') return
    recordBotChatMessage(guest, 'system', String(source || 'System'), message, message?.toString?.() ?? message)
  })
  for (const packetName of ['inventory_content', 'inventory_slot', 'inventory_transaction', 'item_stack_response']) {
    agent._client.on(packetName, () => queueBotInventoryPublish(guest, agent))
  }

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
  agent.on('chat', (username, message, translate, messageObject) => {
    if (guest.agent !== agent) return
    const sender = String(username || '')
    if (sender && sender === String(agent.username || guest.playerName || '')) return
    const source = messageObject || (translate ? { translate } : message)
    recordBotChatMessage(guest, 'incoming', sender, source, message)
  })
  agent.on('whisper', (username, message, translate, messageObject) => {
    if (guest.agent !== agent) return
    const sender = String(username || '')
    if (sender && sender === String(agent.username || guest.playerName || '')) return
    const source = messageObject || (translate ? { translate } : message)
    recordBotChatMessage(guest, 'incoming', sender ? sender + ' (whisper)' : 'Whisper', source, message)
  })
  agent.on('message', (message, position, source) => {
    if (guest.agent !== agent || position !== 'system') return
    recordBotChatMessage(guest, 'system', String(source || 'System'), message, message?.toString?.() ?? message)
  })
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
  agent.on('move', () => {
    if (guest.agent !== agent) return
    const now = Date.now()
    if (now - guest.lastUiPositionUpdate >= 500) {
      guest.lastUiPositionUpdate = now
      publishBot(guest)
    }
  })
  agent.on('chunkColumnLoad', () => {
    if (guest.agent !== agent) return
    guest.worldColumnsLoaded++
    publishBot(guest)
  })
  agent.on('health', () => { if (guest.agent === agent) publishBot(guest) })
  agent.on('food', () => { if (guest.agent === agent) publishBot(guest) })
  agent.on('goal_reached', () => {
    if (guest.agent !== agent) return
    guest.movementStatus = '目的地に到着しました'
    publishBot(guest)
    pushLog(`${guest.label}: 指定座標付近に到着しました。`, 'success', guest.id)
  })
  agent.on('path_update', (result) => {
    if (guest.agent !== agent || !String(guest.movementStatus).startsWith('座標移動中')) return
    if (result?.status === 'noPath' || result?.status === 'timeout') {
      guest.movementStatus = '経路を見つけられませんでした'
      publishBot(guest)
      pushLog(`${guest.label}: 目的地までの経路を見つけられませんでした。`, 'warning', guest.id)
    }
  })
  agent.on('blockUpdateError', (_pos, runtimeId) => {
    if (guest.agent !== agent) return
    pushLog(`${guest.label}: 未知のブロックID ${runtimeId} を受信しました。地形データに影響する可能性があります。`, 'warning', guest.id)
  })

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
  publishBot(guest)
  return publicBot(guest)
}

function getConnectedAgent (botId) {
  const bot = bots.get(botId)
  if (!bot) throw new Error('Botが見つかりません。')
  if (!bot.agent || bot.status !== 'connected') throw new Error('Botがワールドに参加していません。')
  return { bot, agent: bot.agent }
}

function requirePlayerMode (bot, action = 'この操作') {
  if (!requiresPlayerInput(bot?.movementMode)) {
    throw new Error(`${action}にはプレイヤーモードが必要です。Botの動作モードを「プレイヤーモード」に変更してください。`)
  }
}

function applyBotMovementMode (bot, agent = bot?.agent) {
  if (!agent) return
  const suppress = suppressPlayerAuthInput(bot?.movementMode)
  agent._jhonDisablePlayerAuthInput = suppress
  if (!suppress) agent._jhonResetInputTick = true
}

async function setBotMovementMode (botId, inputMode) {
  const bot = bots.get(botId)
  if (!bot) throw new Error('Botが見つかりません。')
  if (bot.inventoryDropBusy || bot.inventoryMoveBusy) throw new Error('インベントリ操作中は動作モードを変更できません。')
  const next = normalizeBotMovementMode(inputMode)
  if (bot.movementMode === next) return publicBot(bot)

  bot.movementMode = next
  applyBotMovementMode(bot)
  if (next === BOT_MOVEMENT_MODES.CHUNK_HOLD) {
    bot.movementRequestId++
    try { bot.agent?.clearControlStates() } catch {}
    try { bot.agent?.pathfinder?.setGoal(null) } catch {}
    try { bot.agent?.pathfinder?.stop() } catch {}
    if (bot.itemUseRunning || bot.itemUseBusy || bot.containerSupplyRunning || bot.containerSupplyBusy || bot.autoFishingRunning || bot.autoFishingBusy) {
      stopBotModules(bot, 'チャンク保持モードへ切替')
    }
    bot.movementStatus = 'プレイヤー入力停止中'
    bot.pathfinderReady = false
  } else if (bot.agent) {
    bot.movementStatus = '停止中'
    if (bot.agent._bedrockWorldSupport?.supported) preparePathfinder(bot)
  }

  await saveSettings()
  const label = next === BOT_MOVEMENT_MODES.CHUNK_HOLD ? 'チャンク保持モード' : 'プレイヤーモード'
  pushLog(`${bot.label}: 動作モードを「${label}」に変更しました。`, 'success', bot.id)
  publishBot(bot)
  return publicBot(bot)
}

function recordBotChatMessage (bot, direction, username, message, fallback = '') {
  const entry = {
    id: randomUUID(),
    botId: bot.id,
    at: new Date().toISOString(),
    direction,
    username: String(username || ''),
    message: formatBedrockChatMessage(message, fallback)
  }
  bot.chatHistory ||= []
  bot.chatHistory.push(entry)
  if (bot.chatHistory.length > 150) bot.chatHistory.splice(0, bot.chatHistory.length - 150)
  send('bot:chat-message', entry)
  return entry
}

function sendBotChat (botId, rawMessage) {
  const { bot, agent } = getConnectedAgent(botId)
  const message = normalizeChatMessage(rawMessage)
  if (typeof agent.chat !== 'function') throw new Error('このBotではチャット送信が利用できません。')
  agent.chat(message)
  recordBotChatMessage(bot, 'outgoing', bot.playerName || agent.username, message)
  return true
}

function getBotChatHistory (botId) {
  const bot = bots.get(botId)
  if (!bot) throw new Error('Botが見つかりません。')
  return [...(bot.chatHistory || [])]
}

function inventoryGearSnapshot (agent) {
  const slots = agent?.inventory?.slots || []
  const gearSlots = [
    { slot: 5, label: '頭' },
    { slot: 6, label: '胴' },
    { slot: 7, label: '脚' },
    { slot: 8, label: '足' },
    { slot: 45, label: '副手' }
  ]
  return gearSlots.filter(entry => slots[entry.slot]).map(entry => {
    const item = slots[entry.slot]
    return {
      slot: entry.slot,
      name: String(item.name || ''),
      displayName: String(item.displayName || item.name || '装備'),
      count: Number(item.count) || 1,
      type: Number.isInteger(item.type) ? item.type : null,
      metadata: Number.isInteger(item.metadata) ? item.metadata : 0,
      enchantments: extractItemEnchantments(item, agent.registry),
      label: entry.label
    }
  })
}

function createBotInventoryPayload (bot, agent) {
  return {
    botId: bot.id,
    items: createInventorySnapshot(agent),
    gear: inventoryGearSnapshot(agent),
    quickBarSlot: Number.isInteger(agent?.quickBarSlot) ? agent.quickBarSlot : 0,
    updatedAt: new Date().toISOString()
  }
}

function getBotInventory (botId) {
  const { bot, agent } = getConnectedAgent(botId)
  return createBotInventoryPayload(bot, agent)
}

function publishBotInventory (bot) {
  const payload = bot.agent
    ? createBotInventoryPayload(bot, bot.agent)
    : { botId: bot.id, items: [], gear: [], quickBarSlot: 0, updatedAt: new Date().toISOString() }
  send('bot:inventory-updated', payload)
  return payload
}



async function moveBotInventoryItem (botId, input) {
  const { bot, agent } = getConnectedAgent(botId)
  assertInventoryDropAvailable(bot)
  bot.inventoryMoveBusy = true
  try {
    const result = await moveInventorySlotConfirmed(agent, input?.fromSlot, input?.toSlot, input?.count)
    if (bot.agent !== agent) throw new Error('アイテム移動中にBotが切断されました。')
    pushLog(`${bot.label}: インベントリのスロット ${result.fromSlot} から ${result.toSlot} へ移動しました。`, 'success', bot.id)
    return publishBotInventory(bot)
  } catch (error) {
    pushLog(`${bot.label}: インベントリ移動に失敗しました: ${safeErrorMessage(error)}`, 'warning', bot.id)
    throw error
  } finally {
    bot.inventoryMoveBusy = false
  }
}

function selectBotHotbarSlot (botId, input) {
  const { bot, agent } = getConnectedAgent(botId)
  assertInventoryDropAvailable(bot)
  bot.inventoryMoveBusy = true
  try {
    const selected = selectHotbarSlot(agent, input?.slot)
    pushLog(`${bot.label}: ホットバー ${selected + 1} を選択しました。`, 'success', bot.id)
    return publishBotInventory(bot)
  } finally {
    bot.inventoryMoveBusy = false
  }
}

async function collectSkinImportFiles (selectedPaths) {
  const accepted = new Set(['.png', '.json', '.bin', '.zip', '.mcpack'])
  const files = []
  let totalBytes = 0
  const visit = async (targetPath, basePath) => {
    const stat = await fs.lstat(targetPath)
    if (stat.isSymbolicLink()) return
    if (stat.isDirectory()) {
      const entries = await fs.readdir(targetPath, { withFileTypes: true })
      for (const entry of entries) {
        if (entry.isSymbolicLink()) continue
        await visit(path.join(targetPath, entry.name), basePath || targetPath)
      }
      return
    }
    if (!stat.isFile()) return
    if (!accepted.has(path.extname(targetPath).toLowerCase())) return
    if (stat.size > 32 * 1024 * 1024) throw new Error('個別ファイルが32MBを超えています。')
    totalBytes += stat.size
    if (totalBytes > 32 * 1024 * 1024) throw new Error('スキン素材の合計サイズは32MBまでです。')
    if (files.length >= 512) throw new Error('スキン素材のファイル数が512件を超えています。')
    files.push({
      name: path.relative(basePath || path.dirname(targetPath), targetPath).replace(/\\/g, '/'),
      data: await fs.readFile(targetPath)
    })
  }
  for (const targetPath of selectedPaths) {
    const stat = await fs.lstat(targetPath)
    await visit(targetPath, stat.isDirectory() ? targetPath : path.dirname(targetPath))
  }
  if (!files.length) throw new Error('選択したファイルまたはフォルダにPNG/JSON/BIN/ZIP/MCpackがありません。')
  return files
}


function sendPlayerSkinPacket (bot, agent, oldSkinName = '') {
  if (!bot || !agent || bot.agent !== agent || bot.status !== 'connected') {
    throw new Error('ワールド参加中のBotだけスキンを即時変更できます。')
  }
  const client = agent._client
  if (!client || typeof client.queue !== 'function') {
    throw new Error('Bedrockの送信キューを利用できません。')
  }
  const uuid = String(client.profile?.uuid || bot.playerUuid || agent.player?.uuid || '')
  if (!uuid) {
    throw new Error('Xbox認証で取得したプレイヤーUUIDを確認できません。')
  }
  const validated = validateSkinLoginData(bot.skinData)
  const serializedSkin = clientSkinToPlayerSkin({
    ...validated,
    TrustedSkinFlag: bot.skinData.TrustedSkinFlag
  })
  const packetParams = {
    uuid,
    skin: serializedSkin,
    skin_name: String(bot.skinMeta?.name || 'Jhonbot Custom Skin').slice(0, 128),
    old_skin_name: String(oldSkinName || '').slice(0, 128)
  }
  const queueLengthBefore = Array.isArray(client.sendQ) ? client.sendQ.length : null
  client.queue('player_skin', packetParams)
  const queueLengthAfter = Array.isArray(client.sendQ) ? client.sendQ.length : null
  const queueAdded = queueLengthBefore != null && queueLengthAfter != null && queueLengthAfter > queueLengthBefore
  const queuedBuffer = queueAdded ? client.sendQ[client.sendQ.length - 1] : null
  const packetBytes = Buffer.isBuffer(queuedBuffer) ? queuedBuffer.length : 0
  const packetHash = Buffer.isBuffer(queuedBuffer)
    ? createHash('sha256').update(queuedBuffer).digest('hex')
    : 'unavailable'
  const sourceFormat = String(bot.skinMeta?.sourceFormat || 'unknown')
  const geometryBytes = Buffer.byteLength(String(serializedSkin.geometry_data || ''), 'utf8')
  const skinImageBytes = Buffer.isBuffer(serializedSkin.skin_data?.data) ? serializedSkin.skin_data.data.length : 0
  const queuedAt = Date.now()
  bot.lastServerDisconnectReason = ''
  bot.lastSkinPacketTrace = { agent, queuedAt, sourceFormat, packetBytes, packetHash }
  writeDiagnosticLog(`[skin-packet] bot=${bot.id} stage=queued source=${sourceFormat} queueBefore=${queueLengthBefore ?? 'unknown'} queueAfter=${queueLengthAfter ?? 'unknown'} queueAdded=${queueAdded} packetBytes=${packetBytes} packetSha256=${packetHash} skinImage=${serializedSkin.skin_data?.width || 0}x${serializedSkin.skin_data?.height || 0}/${skinImageBytes} geometryId=${String(bot.skinMeta?.geometryId || 'unknown')} geometryBytes=${geometryBytes} persona=${String(serializedSkin.persona)} pieces=${serializedSkin.personal_pieces?.length || 0} tints=${serializedSkin.piece_tint_colors?.length || 0} premium=${String(serializedSkin.premium)} primaryUser=${String(serializedSkin.primary_user)} overridesAppearance=${String(serializedSkin.overriding_player_appearance)} trusted=${serializedSkin.trusted} profileHashLength=${String(serializedSkin.profile_hash || '').length} geometryVersion=${serializedSkin.geometry_data_version}`)
  bot.lastAppliedSkinName = String(bot.skinMeta?.name || 'Jhonbot Custom Skin')
  bot.lastAppliedSkinAt = new Date().toISOString()
  return { uuid, skinName: bot.lastAppliedSkinName, packetBytes, packetHash, sourceFormat }
}
async function applySkinDataToBot (bot, skinData, skinMeta) {
  if (!bot) throw new Error('Botが見つかりません。')
  validateSkinLoginData(skinData)
  const previousName = bot.skinMeta?.name || bot.lastAppliedSkinName || ''
  bot.skinData = skinData
  bot.skinMeta = { ...skinMeta }
  bot.skinHistory = rememberSkin(bot.skinHistory, bot.skinData, bot.skinMeta)
  bot.skinFallbackActive = false
  bot.skinFallbackPending = false
  bot.skinFallbackUsed = false
  await saveSettings()

  let appliedLive = false
  let applyError = ''
  if (bot.status === 'connected' && bot.agent) {
    try {
      sendPlayerSkinPacket(bot, bot.agent, previousName)
      appliedLive = true
    } catch (error) {
      applyError = safeErrorMessage(error)
      writeDiagnosticLog(`[skin-apply] bot=${bot.id} ${describeFailure(error)}`)
    }
  }

  if (appliedLive) {
    pushLog(`${bot.label}: PlayerSkinPacketを送信キューに追加しました（サーバー受理・表示は未確認）。`, 'info', bot.id)
  } else if (applyError) {
    pushLog(`${bot.label}: スキン「${bot.skinMeta.name}」を保存しましたが、即時送信できませんでした: ${applyError}`, 'warning', bot.id)
  } else {
    pushLog(`${bot.label}: スキン「${bot.skinMeta.name}」を保存しました。次回ワールド参加後に自動適用します。`, 'info', bot.id)
  }
  publishBot(bot)
  return { appliedLive, applyError, bot: publicBot(bot) }
}

async function importSkinForBot (botId) {
  const bot = bots.get(botId)
  if (!bot) throw new Error('Botが見つかりません。')
  const choice = await dialog.showMessageBox(mainWindow, skinImportChoiceOptions())
  if (choice.response === 2 || (choice.response !== 0 && choice.response !== 1)) {
    return { cancelled: true, bot: publicBot(bot), appliedLive: false }
  }
  const pickerOptions = choice.response === 0
    ? skinImportFileDialogOptions()
    : skinImportFolderDialogOptions()
  const selected = await dialog.showOpenDialog(mainWindow, pickerOptions)
  if (selected.canceled || !selected.filePaths?.length) return { cancelled: true, bot: publicBot(bot), appliedLive: false }
  const files = await collectSkinImportFiles(selected.filePaths)
  const imported = importSkinEntries(files)
  validateSkinLoginData(imported.skinData)
  const applied = await applySkinDataToBot(bot, imported.skinData, {
    ...imported.meta,
    previewDataUrl: imported.previewDataUrl
  })
  return { cancelled: false, ...applied }
}

async function applySkinHistoryForBot (botId, historyIndex) {
  const bot = bots.get(String(botId || ''))
  if (!bot) throw new Error('Botが見つかりません。')
  const history = normalizeSkinHistory(bot.skinHistory)
  const index = Number(historyIndex)
  if (!Number.isInteger(index) || index < 0 || index >= history.length) {
    throw new Error('選択したスキン履歴が見つかりません。')
  }
  const selected = history[index]
  return applySkinDataToBot(bot, selected.skinData, selected.skinMeta)
}

function queueBotInventoryPublish (bot, agent) {
  if (bot.inventoryPublishTimer) return
  bot.inventoryPublishTimer = setTimeout(() => {
    bot.inventoryPublishTimer = null
    if (bot.agent !== agent) return
    publishBotInventory(bot)
  }, 80)
}

function assertInventoryDropAvailable (bot) {
  if (bot.inventoryDropBusy) throw new Error('別のアイテム投棄処理が実行中です。')
  if (bot.inventoryMoveBusy) throw new Error('別のインベントリ操作が実行中です。')
  if (bot.itemUseBusy || bot.itemUseRunning || bot.containerSupplyBusy || bot.containerSupplyRunning || bot.autoFishingBusy || bot.autoFishingRunning) {
    throw new Error('別のModがインベントリを操作中です。')
  }
}

async function tossBotItem (botId, input) {
  const { bot, agent } = getConnectedAgent(botId)
  assertInventoryDropAvailable(bot)
  const request = normalizeDropRequest(input, agent.inventory)
  bot.inventoryDropBusy = true
  try {
    const result = await tossStackConfirmed(agent, request.item, request.count)
    if (bot.agent !== agent) throw new Error('投棄処理中にBotが切断されました。')
    pushLog(`${bot.label}: ${request.item.displayName || request.item.name} x ${result.droppedCount} を投げました。`, 'success', bot.id)
    return publishBotInventory(bot)
  } finally {
    bot.inventoryDropBusy = false
  }
}

async function tossAllBotItems (botId) {
  const { bot, agent } = getConnectedAgent(botId)
  assertInventoryDropAvailable(bot)
  const plan = createInventoryDropPlan(agent.inventory)
  if (!plan.length) throw new Error('投げるアイテムがありません。')

  bot.inventoryDropBusy = true
  let droppedStacks = 0
  let droppedItems = 0
  try {
    for (const entry of plan) {
      if (bot.agent !== agent) throw new Error('一括投棄中にBotが切断されました。')
      const item = agent.inventory?.slots?.[entry.slot]
      if (!item || !Number.isInteger(item.count) || item.count < 1) continue
      const result = await tossStackConfirmed(agent, item, item.count)
      droppedStacks++
      droppedItems += result.droppedCount
    }
    if (bot.agent !== agent) throw new Error('一括投棄中にBotが切断されました。')
    pushLog(`${bot.label}: インベントリの ${droppedStacks} スタック・${droppedItems} 個を投げました。`, 'success', bot.id)
    return { ...publishBotInventory(bot), droppedStacks, droppedItems }
  } catch (error) {
    if (droppedStacks > 0) {
      pushLog(`${bot.label}: 一括投棄を中断しました（${droppedStacks}スタック・${droppedItems}個は投棄済み）: ${safeErrorMessage(error)}`, 'warning', bot.id)
      throw new Error(`一括投棄を中断しました。${droppedStacks}スタック・${droppedItems}個は投棄済みです。残りのアイテムは保持されています。原因：${safeErrorMessage(error)}`)
    }
    throw error
  } finally {
    bot.inventoryDropBusy = false
    if (bot.agent === agent) publishBotInventory(bot)
  }
}

function publishModuleStatus (bot) {
  publishBot(bot)
}

function stopBotItemUse (bot, status = '停止中') {
  clearTimeout(bot.itemUseTimer)
  bot.itemUseTimer = null
  const wasUsing = bot.itemUseRunning || bot.itemUseBusy
  bot.itemUseRunning = false
  bot.itemUseGeneration++
  if (wasUsing) {
    try { bot.agent?.deactivateItem?.() } catch {}
  }
  bot.itemUseStatus = status
  publishModuleStatus(bot)
}

function stopContainerSupply (bot, status = '停止中') {
  clearTimeout(bot.containerSupplyTimer)
  bot.containerSupplyTimer = null
  bot.containerSupplyRunning = false
  bot.containerSupplyGeneration++
  if (bot.containerSupplyNavigating) {
    try { bot.agent?.pathfinder?.setGoal(null) } catch {}
  }
  bot.containerSupplyNavigating = false
  bot.containerSupplyStatus = status
  publishModuleStatus(bot)
}

function stopAutoFishing (bot, status = '停止中') {
  clearTimeout(bot.autoFishingTimer)
  bot.autoFishingTimer = null
  bot.autoFishingRunning = false
  bot.autoFishingGeneration++
  bot.autoFishingHookId = null
  const cancel = bot.autoFishingCancelWait
  bot.autoFishingCancelWait = null
  try { cancel?.() } catch {}
  bot.autoFishingStatus = status
  publishModuleStatus(bot)
}

function stopBotModules (bot, status = '接続終了') {
  stopBotItemUse(bot, status)
  stopContainerSupply(bot, status)
  stopAutoFishing(bot, status)
}

function getModState () {
  return { installedMods: [...(settings.installedMods || [])], modCatalog: MOD_CATALOG }
}

async function setModInstallation (modId, installed, botId = null) {
  const mod = MOD_CATALOG.find(item => item.id === String(modId || ''))
  if (!mod) throw new Error('指定されたModはカタログにありません。')
  if (mod.builtIn && !installed) throw new Error('このModは標準搭載のためアンインストールできません。')
  const bot = botId ? bots.get(botId) : null
  if (botId && !bot) throw new Error('Modを追加するBotが見つかりません。')

  const current = settings.installedMods || []
  const next = installed ? addInstalledMod(current, mod.id) : removeInstalledMod(current, mod.id)
  if (!installed) {
    for (const target of bots.values()) {
      if (mod.id === 'itemUse') {
        stopBotItemUse(target, 'Modアンインストール')
        target.modules.itemUse.assigned = false
      } else if (mod.id === 'containerSupply') {
        stopContainerSupply(target, 'Modアンインストール')
        target.modules.containerSupply.assigned = false
      } else if (mod.id === 'autoFishing') {
        stopAutoFishing(target, 'Modアンインストール')
        target.modules.autoFishing.assigned = false
      } else if (mod.id === 'lookDirection') {
        target.modules.lookDirection.assigned = false
        target.lookDirectionStatus = 'Modアンインストール'
      } else if (mod.id === 'skin') {
        target.modules.skin.assigned = false
      }
      publishBot(target)
    }
  } else if (bot) {
    bot.modules[mod.id] = { ...(bot.modules[mod.id] || {}), assigned: true }
    publishBot(bot)
  }

  settings.installedMods = next
  await saveSettings()
  send('mods:updated', getModState())
  pushLog('Mod「' + mod.name + '」を' + (installed ? '導入' : 'アンインストール') + 'しました。', 'success')
  return { ...getModState(), ...(bot ? { bot: publicBot(bot) } : {}) }
}

async function setBotModAssignment (botId, modId, assigned) {
  const bot = bots.get(botId)
  if (!bot) throw new Error('Botが見つかりません。')
  const mod = MOD_CATALOG.find(item => item.id === String(modId || ''))
  if (!mod) throw new Error('指定されたModはカタログにありません。')
  if (!(settings.installedMods || []).includes(mod.id)) throw new Error('先にこのModを導入してください。')
  if (!assigned && mod.builtIn) throw new Error('このModは標準搭載のためBotから外せません。')

  if (mod.id === 'itemUse' && !assigned) stopBotItemUse(bot, 'BotからModを解除')
  if (mod.id === 'containerSupply' && !assigned) stopContainerSupply(bot, 'BotからModを解除')
  if (mod.id === 'autoFishing' && !assigned) stopAutoFishing(bot, 'BotからModを解除')
  bot.modules[mod.id] = { ...(bot.modules[mod.id] || {}), assigned: Boolean(assigned) }
  await saveSettings()
  publishBot(bot)
  pushLog(`${bot.label}: Mod「${mod.name}」を${assigned ? '追加' : '解除'}しました。`, 'success', bot.id)
  return publicBot(bot)
}

async function updateBotModules (botId, input) {
  const bot = bots.get(botId)
  if (!bot) throw new Error('Botが見つかりません。')
  const next = normalizeBotModules(input)
  if (next.itemUse.assigned && !(settings.installedMods || []).includes('itemUse')) throw new Error('先にMod管理から アイテム使用 を導入してください。')
  if (next.containerSupply.assigned && !(settings.installedMods || []).includes('containerSupply')) throw new Error('先にMod管理から コンテナ補充 を導入してください。')
  if (next.autoFishing.assigned && !(settings.installedMods || []).includes('autoFishing')) throw new Error('先にMod管理から 自動釣り を導入してください。')
  if (next.lookDirection.assigned && !(settings.installedMods || []).includes('lookDirection')) throw new Error('先にMod管理から 視点変更 を導入してください。')
  if (next.skin.assigned && !(settings.installedMods || []).includes('skin')) throw new Error('先にMod管理から スキン変更 を導入してください。')
  if (JSON.stringify(bot.modules.itemUse) !== JSON.stringify(next.itemUse)) stopBotItemUse(bot, next.itemUse.assigned ? '設定変更・停止' : 'Mod未割り当て')
  if (JSON.stringify(bot.modules.containerSupply) !== JSON.stringify(next.containerSupply)) stopContainerSupply(bot, next.containerSupply.assigned ? '設定変更・停止' : 'Mod未割り当て')
  if (JSON.stringify(bot.modules.autoFishing) !== JSON.stringify(next.autoFishing)) stopAutoFishing(bot, next.autoFishing.assigned ? '設定変更・停止' : 'Mod未割り当て')
  bot.modules = next
  await saveSettings()
  publishBot(bot)
  pushLog(bot.label + ': BotMod設定を保存しました。', 'success', bot.id)
  return publicBot(bot)
}

async function setBotLookDirection (botId, input) {
  const { bot, agent } = getConnectedAgent(botId)
  requirePlayerMode(bot, '視点変更')
  if (!(settings.installedMods || []).includes('lookDirection')) throw new Error('視点変更 が導入されていません。')
  if (!isModuleAssigned(bot.modules, 'lookDirection')) throw new Error('このBotに視点変更Modが割り当てられていません。')
  const direction = normalizeLookDirection(input)
  await applyLookDirection(agent, direction)
  if (bot.agent !== agent) throw new Error('視点変更中にBotが切断されました。')
  bot.modules.lookDirection = { ...bot.modules.lookDirection, ...direction }
  bot.lookDirectionStatus = `適用済み · Yaw ${direction.yawDeg}° / Pitch ${direction.pitchDeg}°`
  await saveSettings()
  pushLog(`${bot.label}: 視点を Yaw ${direction.yawDeg}° / Pitch ${direction.pitchDeg}° に変更しました。`, 'success', bot.id)
  publishBot(bot)
  return publicBot(bot)
}

async function useBotItemOnce (botId, slot, options = {}) {
  const { bot, agent } = getConnectedAgent(botId)
  requirePlayerMode(bot, 'アイテム使用')
  if (!(settings.installedMods || []).includes('itemUse')) throw new Error('アイテム使用 が導入されていません。')
  if (!isModuleAssigned(bot.modules, 'itemUse')) throw new Error('このBotにアイテム使用Modが割り当てられていません。')
  if (bot.inventoryDropBusy || bot.inventoryMoveBusy || bot.containerSupplyRunning || bot.containerSupplyBusy || bot.autoFishingRunning || bot.autoFishingBusy) throw new Error('投棄・インベントリ移動・コンテナ補充・自動釣りの実行中はアイテム操作できません。')
  if ((bot.itemUseBusy || bot.itemUseRunning) && !options.fromCycle) throw new Error('このBotはすでにアイテム操作を実行中です。')
  if (!options.fromCycle) bot.itemUseBusy = true
  const generation = bot.itemUseGeneration
  let activated = false
  try {
    const index = Number(slot)
    if (!Number.isInteger(index) || index < 9 || index > 44) throw new Error('使用するアイテムのスロットが不正です。')
    const item = agent.inventory?.slots?.[index]
    if (!item || !Number.isInteger(item.count) || item.count < 1) throw new Error('選択したスロットにアイテムがありません。')
    if (typeof agent.equip !== 'function' || typeof agent.activateItem !== 'function' || typeof agent.deactivateItem !== 'function') {
      throw new Error('このBedrockクライアントではアイテム使用APIが利用できません。')
    }
    bot.itemUseStatus = 'アイテムを装備中'
    publishModuleStatus(bot)
    await agent.equip(item, 'hand')
    if (generation !== bot.itemUseGeneration) throw new Error('アイテム使用は停止されました。')
    if (bot.agent !== agent) throw new Error('アイテムを装備中にBotが切断されました。')
    if (bot.modules.itemUse.useMode === 'consume') {
      if (typeof agent.consume !== 'function') throw new Error('このアイテムは食べる・飲むAPIに対応していません。')
      await agent.consume()
      if (generation !== bot.itemUseGeneration) throw new Error('アイテム使用は停止されました。')
    } else {
      agent.activateItem()
      activated = true
      bot.itemUseStatus = '使用中: ' + (item.displayName || item.name)
      publishModuleStatus(bot)
      await new Promise(resolve => setTimeout(resolve, 350))
      if (generation !== bot.itemUseGeneration) throw new Error('アイテム使用は停止されました。')
    }
    if (bot.agent !== agent) throw new Error('アイテム使用中にBotが切断されました。')
    bot.itemUseStatus = '使用完了: ' + (item.displayName || item.name)
    pushLog(bot.label + ': ' + (item.displayName || item.name) + ' を使用しました。', 'success', bot.id)
    publishBotInventory(bot)
    publishModuleStatus(bot)
    return true
  } finally {
    if (activated && bot.agent === agent) {
      try { agent.deactivateItem() } catch {}
    }
    if (!options.fromCycle) bot.itemUseBusy = false
  }
}

async function runItemUseCycle (bot) {
  if (!bot.itemUseRunning || bot.status !== 'connected' || bot.itemUseBusy) return
  bot.itemUseBusy = true
  try {
    await useBotItemOnce(bot.id, bot.itemUseSlot, { fromCycle: true })
    if (bot.itemUseRunning) {
      bot.itemUseStatus = '連続使用中'
      publishModuleStatus(bot)
    }
  } catch (error) {
    if (bot.itemUseRunning) {
      stopBotItemUse(bot, 'エラーで停止')
      pushLog(bot.label + ': アイテム使用を停止しました: ' + safeErrorMessage(error), 'warning', bot.id)
    }
  } finally {
    bot.itemUseBusy = false
  }
  if (bot.itemUseRunning && bot.status === 'connected') {
    bot.itemUseTimer = setTimeout(() => runItemUseCycle(bot), bot.modules.itemUse.intervalMs)
  }
}

function startBotItemUse (botId, slot) {
  const bot = bots.get(botId)
  if (!bot) throw new Error('Botが見つかりません。')
  requirePlayerMode(bot, '連続アイテム使用')
  if (!(settings.installedMods || []).includes('itemUse')) throw new Error('アイテム使用 が導入されていません。')
  if (!isModuleAssigned(bot.modules, 'itemUse')) throw new Error('先にアイテム使用Modを割り当ててください。')
  const { agent } = getConnectedAgent(botId)
  if (bot.inventoryDropBusy || bot.inventoryMoveBusy) throw new Error('投棄またはインベントリ移動が終わるまで待ってください。')
  if (bot.containerSupplyRunning || bot.containerSupplyBusy || bot.autoFishingRunning || bot.autoFishingBusy) throw new Error('コンテナ補充または自動釣りの実行中はアイテムを使用できません。')
  if (bot.itemUseBusy || bot.itemUseRunning) throw new Error('このBotはすでにアイテム操作を実行中です。')
  const index = Number(slot)
  if (!Number.isInteger(index) || index < 9 || index > 44 || !agent.inventory?.slots?.[index]) {
    throw new Error('連続使用するアイテムを選択してください。')
  }
  stopBotItemUse(bot, '再設定')
  bot.itemUseSlot = index
  bot.itemUseRunning = true
  bot.itemUseStatus = '連続使用中'
  pushLog(bot.label + ': アイテム使用の連続動作を開始しました。', 'info', bot.id)
  runItemUseCycle(bot)
  publishModuleStatus(bot)
  return publicBot(bot)
}

function openContainerWindow (agent, block, timeoutMs = 8000) {
  if (agent.currentWindow) throw new Error('別のコンテナ画面がすでに開いています。先に閉じてください。')
  if (typeof agent.openContainer !== 'function') throw new Error('このBedrockクライアントではコンテナ操作APIが利用できません。')
  return new Promise((resolve, reject) => {
    let settled = false
    const cleanup = () => {
      clearTimeout(timer)
      agent.removeListener('windowOpen', onOpen)
      agent.removeListener('end', onEnd)
    }
    const finish = (error, window) => {
      if (settled) return
      settled = true
      cleanup()
      if (error) reject(error)
      else resolve(window)
    }
    const onOpen = window => finish(null, window)
    const onEnd = reason => finish(new Error('コンテナを開く前にBotが切断されました: ' + String(reason || 'disconnected')))
    const timer = setTimeout(() => finish(new Error('コンテナを開く応答がタイムアウトしました。')), timeoutMs)
    agent.once('windowOpen', onOpen)
    agent.once('end', onEnd)
    try {
      Promise.resolve(agent.openContainer(block)).catch(error => finish(error))
    } catch (error) {
      finish(error)
    }
  })
}

async function supplyContainerOnce (bot) {
  requirePlayerMode(bot, 'コンテナ補充')
  const config = bot.modules.containerSupply
  if (!moduleConfigComplete(config)) throw new Error('コンテナ補充の座標・アイテム・目標数を設定してください。')
  const { agent } = getConnectedAgent(bot.id)
  if (bot.itemUseBusy || bot.itemUseRunning || bot.autoFishingBusy || bot.autoFishingRunning) throw new Error('アイテム使用または自動釣りの実行中はコンテナ補充を開始できません。')
  if (!bot.pathfinderReady || typeof agent.pathfinder?.goto !== 'function') throw new Error('経路探索が利用できません。')
  if (bot.movementStatus.startsWith('手動操作中')) throw new Error('手動移動を停止してからコンテナ補充を開始してください。')
  const coordinates = new Vec3(config.x, config.y, config.z)
  const generation = bot.containerSupplyGeneration
  bot.containerSupplyStatus = '補充先へ移動中'
  bot.containerSupplyNavigating = true
  publishModuleStatus(bot)
  try {
    await agent.pathfinder.goto(new goals.GoalNear(config.x, config.y, config.z, 2))
  } finally {
    bot.containerSupplyNavigating = false
  }
  if (!bot.containerSupplyRunning || generation !== bot.containerSupplyGeneration || bot.agent !== agent) return '停止済み'
  const block = agent.blockAt(coordinates)
  if (!block || !block.name || block.name === 'air') throw new Error('指定座標にコンテナが見つかりません。')
  if (typeof agent.openContainer !== 'function') throw new Error('このBedrockクライアントではコンテナ操作APIが利用できません。')
  const window = await openContainerWindow(agent, block)
  try {
    if (window?.position && (Math.floor(window.position.x) !== config.x || Math.floor(window.position.y) !== config.y || Math.floor(window.position.z) !== config.z)) {
      throw new Error('指定した座標とは異なるコンテナが開かれました。')
    }
    if (typeof window.containerItems !== 'function' || typeof agent.deposit !== 'function') throw new Error('開いた画面はアイテム投入に対応していないコンテナです。')
    if (!bot.containerSupplyRunning || generation !== bot.containerSupplyGeneration || bot.agent !== agent) return '停止済み'
    if (typeof window.containerItems !== 'function' || typeof agent.deposit !== 'function') throw new Error('開いた画面はアイテム投入に対応していないコンテナです。')
    const results = []
    for (const configuredItem of config.items) {
      if (!bot.containerSupplyRunning || generation !== bot.containerSupplyGeneration || bot.agent !== agent) return '停止済み'
      const currentCount = window.containerItems()
        .filter(item => item && item.name === configuredItem.itemName)
        .reduce((total, item) => total + (Number(item.count) || 0), 0)
      let remaining = Math.max(0, configuredItem.targetCount - currentCount)
      let depositCount = 0
      while (remaining > 0) {
        if (!bot.containerSupplyRunning || generation !== bot.containerSupplyGeneration || bot.agent !== agent) return '停止済み'
        const sourceItem = (agent.inventory?.items?.() || []).find(item =>
          item && item.name === configuredItem.itemName && Number(item.count) > 0
        )
        if (!sourceItem) break
        const count = Math.min(remaining, Number(sourceItem.count) || 0)
        if (count <= 0) break
        const response = await agent.deposit(sourceItem, null, count)
        const movedCount = Number(response?.movedCount)
        const moved = Number.isInteger(movedCount) && movedCount > 0 ? Math.min(count, movedCount) : count
        if (moved <= 0) throw new Error('コンテナへの投入数が0でした。')
        depositCount += moved
        remaining -= moved
      }
      results.push(configuredItem.itemName + ' ' + (currentCount + depositCount) + '/' + configuredItem.targetCount + (remaining > 0 ? '（在庫不足）' : ''))
    }
    if (bot.agent !== agent) throw new Error('補充処理中にBotが切断されました。')
    const result = results.join(' / ')
    pushLog(bot.label + ': ' + block.name + ' [' + config.x + ', ' + config.y + ', ' + config.z + '] 複数アイテム補充: ' + result, 'success', bot.id)
    publishBotInventory(bot)
    return result
  } finally {
    try { await agent.closeWindow?.(window) } catch {}
  }
}

async function runContainerSupplyCycle (bot) {
  if (!bot.containerSupplyRunning || bot.status !== 'connected' || bot.containerSupplyBusy) return
  bot.containerSupplyBusy = true
  try {
    bot.containerSupplyStatus = await supplyContainerOnce(bot)
    publishModuleStatus(bot)
  } catch (error) {
    if (bot.containerSupplyRunning) {
      bot.containerSupplyStatus = /destination full|container is full|コンテナ.*満杯/i.test(safeErrorMessage(error)) ? 'コンテナ満杯・収納不可' : 'エラー: ' + safeErrorMessage(error)
      pushLog(bot.label + ': コンテナ補充: ' + safeErrorMessage(error), 'warning', bot.id)
      if (/destination full|container is full|コンテナ.*満杯/i.test(safeErrorMessage(error))) bot.containerSupplyRunning = false
      publishModuleStatus(bot)
    }
  } finally {
    bot.containerSupplyBusy = false
  }
  if (bot.containerSupplyRunning && bot.status === 'connected') {
    bot.containerSupplyTimer = setTimeout(() => runContainerSupplyCycle(bot), bot.modules.containerSupply.intervalMs)
  }
}

function startContainerSupply (botId) {
  const bot = bots.get(botId)
  if (!bot) throw new Error('Botが見つかりません。')
  requirePlayerMode(bot, 'コンテナ補充')
  if (!(settings.installedMods || []).includes('containerSupply')) throw new Error('コンテナ補充 が導入されていません。')
  if (!isModuleAssigned(bot.modules, 'containerSupply')) throw new Error('先にコンテナ補充Modを割り当ててください。')
  if (!moduleConfigComplete(bot.modules.containerSupply)) throw new Error('補充先のX/Y/Z、アイテム名、目標個数を設定してください。')
  getConnectedAgent(botId)
  if (bot.inventoryDropBusy || bot.inventoryMoveBusy) throw new Error('投棄またはインベントリ移動が終わるまで待ってください。')
  if (bot.containerSupplyBusy) throw new Error('現在のコンテナ処理が終わるまで待ってください。')
  if (bot.itemUseBusy || bot.itemUseRunning || bot.autoFishingBusy || bot.autoFishingRunning) throw new Error('アイテム使用または自動釣りの実行中はコンテナ補充を開始できません。')
  if (bot.movementStatus.startsWith('手動操作中')) throw new Error('手動移動を停止してからコンテナ補充を開始してください。')
  stopContainerSupply(bot, '再設定')
  bot.containerSupplyRunning = true
  bot.containerSupplyStatus = '開始準備中'
  pushLog(bot.label + ': コンテナ補充を開始しました。', 'info', bot.id)
  runContainerSupplyCycle(bot)
  publishModuleStatus(bot)
  return publicBot(bot)
}

function waitForAutoFishingBite (bot, agent) {
  const client = agent._client
  if (!client || typeof client.on !== 'function' || typeof client.removeListener !== 'function') {
    throw new Error('Bedrockパケットを監視できないため自動釣りを利用できません。')
  }
  const timeoutMs = bot.modules.autoFishing.biteTimeoutMs
  return new Promise((resolve, reject) => {
    let hookRuntimeId = null
    let hookDistance = Number.POSITIVE_INFINITY
    let settled = false
    const origin = agent.entity?.position
    const finish = (error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      client.removeListener('add_entity', onEntitySpawn)
      client.removeListener('entity_event', onEntityEvent)
      agent.removeListener('end', onEnd)
      if (bot.autoFishingCancelWait === cancel) bot.autoFishingCancelWait = null
      if (error) reject(error)
      else resolve(hookRuntimeId)
    }
    const cancel = () => {
      const error = new Error('自動釣りは停止されました。')
      error.code = 'AUTO_FISH_STOPPED'
      finish(error)
    }
    const onEntitySpawn = (packet) => {
      if (!isFishingHookSpawn(packet)) return
      const id = runtimeEntityId(packet.runtime_id)
      if (id === null) return
      const position = packet.position
      let distance = 0
      if (origin && position && [position.x, position.y, position.z].every(Number.isFinite)) {
        const dx = position.x - origin.x
        const dy = position.y - origin.y
        const dz = position.z - origin.z
        distance = Math.sqrt(dx * dx + dy * dy + dz * dz)
        if (distance > 16) return
      }
      if (hookRuntimeId === null || distance < hookDistance) {
        hookRuntimeId = id
        hookDistance = distance
        bot.autoFishingHookId = id
      }
    }
    const onEntityEvent = (packet) => {
      if (hookRuntimeId !== null && isFishingHookBite(packet, hookRuntimeId)) finish()
    }
    const onEnd = (reason) => finish(new Error('釣り中にBotが切断されました: ' + String(reason || 'disconnected')))
    const timer = setTimeout(() => {
      const error = new Error('釣りのアタリ待ちがタイムアウトしました。')
      error.code = 'AUTO_FISH_TIMEOUT'
      finish(error)
    }, timeoutMs)
    bot.autoFishingCancelWait = cancel
    bot.autoFishingHookId = null
    client.on('add_entity', onEntitySpawn)
    client.on('entity_event', onEntityEvent)
    agent.once('end', onEnd)
    try {
      agent.activateItem()
      setTimeout(() => { if (bot.agent === agent) { try { agent.deactivateItem() } catch {} } }, 150)
    } catch (error) { finish(error) }
  })
}

async function runAutoFishingCycle (bot) {
  if (!bot.autoFishingRunning || bot.status !== 'connected' || bot.autoFishingBusy || !requiresPlayerInput(bot.movementMode)) return
  bot.autoFishingBusy = true
  const generation = bot.autoFishingGeneration
  try {
    const { agent } = getConnectedAgent(bot.id)
    if (bot.itemUseBusy || bot.itemUseRunning || bot.containerSupplyBusy || bot.containerSupplyRunning) {
      throw new Error('アイテム使用またはコンテナ補充の実行中は自動釣りを開始できません。')
    }
    const rod = findFishingRod(agent.inventory)
    if (!rod) throw new Error('インベントリに釣竿（fishing_rod）がありません。')
    bot.autoFishingStatus = '釣竿を装備中'
    publishModuleStatus(bot)
    await agent.equip(rod, 'hand')
    if (!bot.autoFishingRunning || generation !== bot.autoFishingGeneration || bot.agent !== agent) return
    bot.autoFishingStatus = 'キャスト・アタリ待ち'
    publishModuleStatus(bot)
    try {
      await waitForAutoFishingBite(bot, agent)
    } catch (error) {
      if (error.code !== 'AUTO_FISH_TIMEOUT') throw error
      pushLog(bot.label + ': 自動釣りでアタリを検出できませんでした。再キャストします。', 'warning', bot.id)
    }
    if (!bot.autoFishingRunning || generation !== bot.autoFishingGeneration || bot.agent !== agent) return
    bot.autoFishingStatus = '魚を回収中'
    publishModuleStatus(bot)
    agent.activateItem()
    await new Promise(resolve => setTimeout(resolve, 150))
    try { agent.deactivateItem() } catch {}
    await new Promise(resolve => setTimeout(resolve, 350))
    if (!bot.autoFishingRunning || generation !== bot.autoFishingGeneration || bot.agent !== agent) return
    publishBotInventory(bot)
    bot.autoFishingStatus = '回収完了・次のキャスト待ち'
    publishModuleStatus(bot)
  } catch (error) {
    if (bot.autoFishingRunning && generation === bot.autoFishingGeneration && error.code !== 'AUTO_FISH_STOPPED') {
      stopAutoFishing(bot, 'エラーで停止')
      pushLog(bot.label + ': 自動釣りを停止しました: ' + safeErrorMessage(error), 'warning', bot.id)
    }
  } finally {
    bot.autoFishingBusy = false
  }
  if (bot.autoFishingRunning && bot.status === 'connected' && generation === bot.autoFishingGeneration) {
    bot.autoFishingTimer = setTimeout(() => runAutoFishingCycle(bot), bot.modules.autoFishing.recastDelayMs)
  }
}

function startAutoFishing (botId) {
  const bot = bots.get(botId)
  if (!bot) throw new Error('Botが見つかりません。')
  requirePlayerMode(bot, '自動釣り')
  if (!(settings.installedMods || []).includes('autoFishing')) throw new Error('自動釣りが導入されていません。')
  if (!isModuleAssigned(bot.modules, 'autoFishing')) throw new Error('先に自動釣りModを割り当ててください。')
  const { agent } = getConnectedAgent(botId)
  if (bot.inventoryDropBusy || bot.inventoryMoveBusy) throw new Error('投棄またはインベントリ移動が終わるまで待ってください。')
  if (bot.itemUseBusy || bot.itemUseRunning || bot.containerSupplyBusy || bot.containerSupplyRunning) {
    throw new Error('アイテム使用またはコンテナ補充の実行中は自動釣りを開始できません。')
  }
  if (bot.autoFishingBusy) throw new Error('現在の釣り処理が終わるまで待ってください。')
  if (!findFishingRod(agent.inventory)) throw new Error('インベントリに釣竿（fishing_rod）がありません。')
  stopAutoFishing(bot, '再設定')
  bot.autoFishingRunning = true
  bot.autoFishingStatus = '開始準備中'
  pushLog(bot.label + ': 自動釣りを開始しました。', 'info', bot.id)
  publishModuleStatus(bot)
  void runAutoFishingCycle(bot)
  return publicBot(bot)
}

function scheduleBotModuleResume (bot, agent, isAutomaticReconnect) {
  clearTimeout(bot.moduleResumeTimer)
  bot.moduleResumeTimer = null
  const snapshot = bot.resumeModulesAfterReconnect
  if (!isAutomaticReconnect) {
    bot.resumeModulesAfterReconnect = null
    return false
  }
  if (!hasModuleResumeState(snapshot)) return false

  let attempts = 0
  const tryResume = async () => {
    bot.moduleResumeTimer = null
    if (bot.agent !== agent || bot.status !== 'connected' || bot.manualDisconnect) return
    attempts++
    try {
      if (snapshot.lookDirection) await setBotLookDirection(bot.id, snapshot.lookDirection)
      if (snapshot.itemUse) startBotItemUse(bot.id, snapshot.itemUseSlot)
      else if (snapshot.containerSupply) startContainerSupply(bot.id)
      else if (snapshot.autoFishing) startAutoFishing(bot.id)
      bot.resumeModulesAfterReconnect = null
      pushLog(`${bot.label}: 自動再接続前に動作していたModを再開しました。`, 'success', bot.id)
      publishBot(bot)
    } catch (error) {
      if (attempts < 4) {
        bot.moduleResumeTimer = setTimeout(tryResume, 1000)
        return
      }
      bot.resumeModulesAfterReconnect = null
      pushLog(`${bot.label}: 自動再接続後のMod再開に失敗しました: ${safeErrorMessage(error)}`, 'warning', bot.id)
      publishBot(bot)
    }
  }
  bot.moduleResumeTimer = setTimeout(tryResume, 1200)
  return true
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

function stopBotMovement (botId, statusText = '停止中') {
  const { bot, agent } = getConnectedAgent(botId)
  if (bot.containerSupplyRunning) stopContainerSupply(bot, '手動停止')
  bot.movementRequestId++
  try { agent.pathfinder?.setGoal(null) } catch {}
  try { agent.pathfinder?.stop() } catch {}
  try { agent.clearControlStates() } catch {}
  bot.movementStatus = statusText
  publishBot(bot)
  return publicBot(bot)
}

function setBotControl (botId, control, active) {
  const { bot, agent } = getConnectedAgent(botId)
  if (active) requirePlayerMode(bot, '手動移動')
  validateControl(control)
  if (active && bot.containerSupplyRunning) throw new Error('コンテナ補充実行中は手動移動できません。先にコンテナ補充を停止してください。')
  if (active) {
    bot.movementRequestId++
    if (bot.movementStatus.startsWith('座標移動中') || bot.movementStatus === '周囲のチャンクを確認中') {
      try { agent.pathfinder?.setGoal(null) } catch {}
    }
  }
  agent.setControlState(control, Boolean(active))
  bot.movementStatus = active ? `手動操作中: ${control}` : '手動操作中'
  publishBot(bot)
  return publicBot(bot)
}

async function gotoBot (botId, input) {
  const { bot, agent } = getConnectedAgent(botId)
  requirePlayerMode(bot, '座標移動')
  if (bot.containerSupplyRunning) throw new Error('コンテナ補充実行中は別の座標移動を開始できません。先にコンテナ補充を停止してください。')
  if (!bot.pathfinderReady || !agent.pathfinder) throw new Error(bot.pathfinderError || '経路探索の準備ができていません。周囲の地形データを確認してください。')
  if (agent._bedrockWorldSupport && !agent._bedrockWorldSupport.supported) {
    throw new Error(`地形データを読み取れないため座標移動できません: ${agent._bedrockWorldSupport.reason || '未対応の形式'}`)
  }
  const { x, y, z } = normalizeCoordinates(input)
  const requestId = ++bot.movementRequestId
  try { agent.clearControlStates() } catch {}
  bot.movementStatus = '周囲のチャンクを確認中'
  publishBot(bot)
  if (typeof agent.waitForChunksToLoad === 'function') {
    try {
      await agent.waitForChunksToLoad()
      if (bot.movementRequestId !== requestId || bot.agent !== agent) return publicBot(bot)
    } catch (error) {
      if (bot.movementRequestId !== requestId || bot.agent !== agent) return publicBot(bot)
      bot.movementStatus = '周囲の地形データを読み込めませんでした'
      publishBot(bot)
      throw new Error(`Bot周囲のチャンクを読み込めませんでした: ${error.message}`)
    }
  }
  // GoalNear allows a one-block tolerance, so the bot can arrive on a valid standing block
  // instead of being forced into an occupied target block.
  const goal = new goals.GoalNear(x, y, z, 1)
  if (bot.movementRequestId !== requestId || bot.agent !== agent) return publicBot(bot)
  agent.pathfinder.setGoal(goal)
  bot.movementStatus = `座標移動中: ${x}, ${y}, ${z}`
  pushLog(`${bot.label}: 座標 ${x}, ${y}, ${z} への移動を開始しました。`, 'info', bot.id)
  publishBot(bot)
  return publicBot(bot)
}

function addBot (input) {
  const label = cleanLabel(input?.label)
  if (!label) throw new Error('Bot名は1〜32文字で入力してください。')
  const bot = createBotRecord({ id: randomUUID(), label, targetType: 'none', targetId: '', networkId: '', worldName: '' })
  bots.set(bot.id, bot)
  saveSettings().catch(error => pushLog(`設定保存に失敗しました: ${error.message}`, 'warning'))
  pushLog(`${label}を追加しました。参加先はBot一覧から後で選択できます。`, 'success', bot.id)
  publishBot(bot)
  return publicBot(bot)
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

function createWindow () {
  mainWindow = new BrowserWindow({
    width: 1180,
    height: 900,
    minWidth: 900,
    minHeight: 700,
    title: 'Bedrock Bot Console',
    backgroundColor: '#10131c',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    const message = `画面プロセスが終了しました: reason=${details?.reason || 'unknown'} exitCode=${details?.exitCode ?? 'unknown'}`
    writeDiagnosticLog(`[render-process-gone] ${message}`)
    pushLog(message, 'error')
  })
  mainWindow.webContents.on('unresponsive', () => {
    writeDiagnosticLog('[renderer] ウィンドウが応答しなくなりました')
    pushLog('画面が応答しなくなりました。', 'error')
  })
  mainWindow.webContents.on('preload-error', (_event, preloadPath, error) => {
    const message = `Preload読み込み失敗: ${preloadPath || 'unknown'} / ${safeErrorMessage(error)}`
    writeDiagnosticLog(`[preload-error] ${message}`)
    pushLog(message, 'error')
  })
  mainWindow.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    const message = `画面読み込み失敗: code=${errorCode} description=${errorDescription} mainFrame=${Boolean(isMainFrame)} url=${validatedURL}`
    writeDiagnosticLog(`[did-fail-load] ${message}`)
  })
  mainWindow.webContents.on('console-message', (_event, details) => {
    if (!details || typeof details !== 'object') return
    const message = String(details.message || '')
    if (details.level === 'error' || details.level === 2 || details.level === 3) writeDiagnosticLog(`[renderer.console] level=${details.level} ${message}`)
  })
  mainWindow.webContents.on('did-finish-load', () => {
    writeDiagnosticLog('[renderer] index.html loaded.')
  })
  mainWindow.loadFile(path.join(__dirname, 'index.html')).catch((error) => {
    pushLog(`画面の読み込みに失敗しました: ${error.message}`, 'error')
    dialog.showErrorBox('Bedrock Bot Console', `画面を読み込めませんでした。\n${error.message}`)
  })
  mainWindow.on('closed', () => { mainWindow = null })
}

ipcMain.handle('app:get-state', () => {
  writeDiagnosticLog(`[app:get-state] Renderer requested initial state: bots=${bots.size} servers=${settings.servers.length}`)
  return {
    version: MC_VERSION,
    appVersion: APP_VERSION,
    installedMods: [...(settings.installedMods || [])],
    modCatalog: MOD_CATALOG,
    servers: publicServerProfiles(),
    bots: Array.from(bots.values()).map(publicBot),
    pendingAuthCodes: Array.from(bots.values()).map(bot => bot.pendingAuthCode).filter(Boolean),
    logs: logBuffer
  }
})
ipcMain.handle('bot:add', (_event, input) => publicBot(bots.get(addBot(input).id)))
ipcMain.handle('bot:add-guest', async (_event, args) => addGuestBot(args?.parentBotId, args))
ipcMain.handle('server:update', (_event, args) => updateServerProfile(args?.serverId, args))
ipcMain.handle('server:add', (_event, input) => {
  const profile = addServerProfile(input)
  return { ...profile }
})
ipcMain.handle('server:add-hive-preset', () => ({ ...addHiveAsiaPreset() }))
ipcMain.handle('server:remove', (_event, serverId) => removeServerProfile(serverId))
ipcMain.handle('server:reset-key', (_event, serverId) => resetServerKey(serverId))
ipcMain.handle('bot:set-target', (_event, args) => setBotTarget(args?.botId, args?.target))
ipcMain.handle('bot:discover-lan', (_event, botId) => discoverLanWorld(botId))
ipcMain.handle('bot:discover-lans', (_event, botId) => discoverLanWorldsForBot(botId))
ipcMain.handle('bot:get-realms', (_event, botId) => getBotRealms(botId))
ipcMain.handle('bot:get-realm-invite', (_event, args) => getBotRealmFromInvite(args?.botId, args?.inviteCode))
ipcMain.handle('bot:update-modules', (_event, args) => updateBotModules(args?.botId, args?.modules))
ipcMain.handle('bot:set-mode', (_event, args) => setBotMovementMode(args?.botId, args?.movementMode))
ipcMain.handle('bot:set-mod-assignment', (_event, args) => setBotModAssignment(args?.botId, args?.modId, args?.assigned))
ipcMain.handle('mods:install', (_event, args) => setModInstallation(args?.modId, true, args?.botId))
ipcMain.handle('mods:uninstall', (_event, modId) => setModInstallation(modId, false))
ipcMain.handle('bot:use-item', (_event, args) => useBotItemOnce(args?.botId, args?.slot))
ipcMain.handle('bot:start-item-use', (_event, args) => startBotItemUse(args?.botId, args?.slot))
ipcMain.handle('bot:stop-item-use', (_event, botId) => { const bot = bots.get(botId); if (!bot) throw new Error('Botが見つかりません。'); stopBotItemUse(bot, '手動停止'); return publicBot(bot) })
ipcMain.handle('bot:start-container-supply', (_event, botId) => startContainerSupply(botId))
ipcMain.handle('bot:stop-container-supply', (_event, botId) => { const bot = bots.get(botId); if (!bot) throw new Error('Botが見つかりません。'); stopContainerSupply(bot, '手動停止'); return publicBot(bot) })
ipcMain.handle('bot:start-auto-fishing', (_event, botId) => startAutoFishing(botId))
ipcMain.handle('bot:look-direction', (_event, args) => setBotLookDirection(args?.botId, args))
ipcMain.handle('bot:stop-auto-fishing', (_event, botId) => { const bot = bots.get(botId); if (!bot) throw new Error('Botが見つかりません。'); stopAutoFishing(bot, '手動停止'); return publicBot(bot) })
ipcMain.handle('world:select-session', async (_event, args) => {
  const requestId = String(args?.requestId || '')
  const pending = pendingWorldSelections.get(requestId)
  const index = Number(args?.sessionIndex)
  if (!pending) throw new Error('ワールド選択要求が見つからないか、期限切れです。')
  if (!Number.isInteger(index) || index < 0 || index >= pending.sessions.length) throw new Error('選択したワールドが不正です。')
  pendingWorldSelections.delete(requestId)
  await pending.resolve(index)
  return true
})
ipcMain.handle('world:cancel-selection', (_event, requestId) => {
  const pending = pendingWorldSelections.get(String(requestId || ''))
  if (!pending) return false
  pendingWorldSelections.delete(String(requestId))
  pending.reject(new Error('ワールド選択がキャンセルされました。'))
  return true
})
ipcMain.handle('security:resolve-server-key', (_event, args) => resolveServerKeyApproval(args?.requestId, args?.approved))
ipcMain.handle('bot:authenticate', async (_event, botId) => {
  try { return await authenticateBot(botId) } catch (error) {
    const bot = bots.get(botId)
    if (bot) publishAccountStatus(bot, 'error', safeErrorMessage(error))
    throw error
  }
})
ipcMain.handle('bot:connect', async (_event, botId) => {
  try { await connectBot(botId) } catch (error) {
    const bot = bots.get(botId)
    if (bot) {
      setBotStatus(bot, 'error', { lastError: safeErrorMessage(error) })
      bot.hadError = true
      scheduleBotReconnect(bot, safeErrorMessage(error))
    }
    throw error
  }
  return publicBot(bots.get(botId))
})
ipcMain.handle('bot:disconnect', (_event, botId) => {
  disconnectBot(botId)
  return publicBot(bots.get(botId))
})
ipcMain.handle('bot:remove', (_event, botId) => removeBot(botId))
ipcMain.handle('bot:control', (_event, args) => setBotControl(args?.botId, args?.control, args?.active))
ipcMain.handle('bot:goto', (_event, args) => gotoBot(args?.botId, args?.coordinates))
ipcMain.handle('bot:stop', (_event, botId) => stopBotMovement(botId))
ipcMain.handle('bot:send-chat', (_event, args) => sendBotChat(args?.botId, args?.message))
ipcMain.handle('bot:get-chat-history', (_event, botId) => getBotChatHistory(botId))
ipcMain.handle('bot:get-inventory', (_event, botId) => getBotInventory(botId))
ipcMain.handle('bot:move-inventory-item', (_event, args) => moveBotInventoryItem(args?.botId, args))
ipcMain.handle('bot:select-hotbar-slot', (_event, args) => selectBotHotbarSlot(args?.botId, args))
ipcMain.handle('bot:import-skin', (_event, botId) => importSkinForBot(botId))
ipcMain.handle('bot:apply-skin-history', (_event, args) => applySkinHistoryForBot(args?.botId, args?.index))
ipcMain.handle('bot:toss-item', (_event, args) => tossBotItem(args?.botId, args))
ipcMain.handle('bot:toss-all-items', (_event, args) => tossAllBotItems(args?.botId))
ipcMain.handle('auth:open-url', async (_event, rawUrl) => {
  const url = isAllowedAuthUrl(rawUrl)
  if (!url) throw new Error('許可されていない認証URLです。')
  await shell.openExternal(url)
})

app.on('child-process-gone', (_event, details) => {
  const message = `子プロセス終了: type=${details?.type || 'unknown'} reason=${details?.reason || 'unknown'} exitCode=${details?.exitCode ?? 'unknown'}`
  writeDiagnosticLog(`[child-process-gone] ${message}`)
  pushLog(message, 'error')
})
app.on('quit', (_event, code) => { writeDiagnosticLog(`[electron] quit code=${code}`) })

app.whenReady().then(async () => {
  initializeDiagnosticLog()
  await loadSettings()
  createWindow()
  restoreSavedAuthentications()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
}).catch((error) => {
  writeDiagnosticLog(`[startup-failure] ${describeFailure(error)}`)
  pushLog(`アプリの起動処理に失敗しました: ${describeFailure(error)}`, 'error')
  dialog.showErrorBox('Bedrock Bot Console の起動エラー', error?.stack || error?.message || String(error))
  app.quit()
})

app.on('before-quit', () => {
  writeDiagnosticLog('[electron] before-quit')
  for (const bot of bots.values()) {
    stopBotModules(bot, 'アプリ終了')
    clearTimeout(bot.moduleResumeTimer)
    bot.moduleResumeTimer = null
    bot.resumeModulesAfterReconnect = null
    clearTimeout(bot.reconnectTimer)
    bot.reconnectTimer = null
    if (bot.client) {
      try { bot.agent?.clearControlStates() } catch {}
      try { bot.client.disconnect('Application closing') } catch { try { bot.client.close() } catch {} }
    }
  }
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
