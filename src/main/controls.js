'use strict'

const { Movements, goals } = require('mineflayer-pathfinder')
const { requiresPlayerInput, suppressPlayerAuthInput, normalizeBotMovementMode, BOT_MOVEMENT_MODES } = require('../lib/bot-modes')
const { installBedrockDimensionSync } = require('../lib/bedrock-dimension-sync')
const { safeErrorMessage } = require('../lib/runtime-guards')
const { validateControl, normalizeCoordinates } = require('../lib/control-validation')
const state = require('./state')
const { bots } = state
const { getConnectedAgent, requirePlayerMode } = require('./agent')
const { publicBot, publishBot } = require('./bot-records')
const { pushLog } = require('./messaging')
const { stopBotModules, stopContainerSupply } = require('./mods')
const { saveSettings } = require('./settings-store')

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

module.exports = {
  applyBotMovementMode,
  gotoBot,
  installBotDimensionSync,
  preparePathfinder,
  setBotControl,
  setBotMovementMode,
  stopBotMovement
}
