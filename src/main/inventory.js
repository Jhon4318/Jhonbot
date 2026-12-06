'use strict'

const { extractItemEnchantments, createInventorySnapshot, normalizeDropRequest } = require('../lib/bot-actions')
const { moveInventorySlotConfirmed, selectHotbarSlot } = require('../lib/inventory-ops')
const { safeErrorMessage } = require('../lib/runtime-guards')
const { tossStackConfirmed, createInventoryDropPlan } = require('../lib/inventory-drop')
const { getConnectedAgent } = require('./agent')
const { pushLog, send } = require('./messaging')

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

module.exports = {
  getBotInventory,
  moveBotInventoryItem,
  publishBotInventory,
  queueBotInventoryPublish,
  selectBotHotbarSlot,
  tossAllBotItems,
  tossBotItem
}
