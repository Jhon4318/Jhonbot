'use strict'

const { MAX_SUB_CLIENTS } = require('../lib/subclients')
const { normalizeSkinHistory } = require('../lib/skin-history')
const { normalizeBotMovementMode } = require('../lib/bot-modes')
const { normalizeBotModules } = require('../lib/modules')
const state = require('./state')
const { bots } = state
const { rounded } = require('./diagnostics')
const { send } = require('./messaging')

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
  const server = state.settings.servers.find(item => item.id === bot.targetId)
  return server ? `${server.label} · ${server.host}:${server.port}` : 'サーバー設定が見つかりません'
}

function setBotStatus (bot, status, extra = {}) {
  bot.status = status
  Object.assign(bot, extra)
  publishBot(bot)
}

function publishAccountStatus (bot, status, error = '') {
  bot.accountStatus = status
  bot.accountError = error
  publishBot(bot)
}

module.exports = {
  cleanLabel,
  createBotRecord,
  describeBotTarget,
  publicBot,
  publishAccountStatus,
  publishBot,
  setBotStatus
}
