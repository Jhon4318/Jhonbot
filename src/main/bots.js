'use strict'

const { randomUUID } = require('node:crypto')
const { normalizeTarget } = require('../lib/destinations')
const state = require('./state')
const { bots } = state
const { cleanLabel, createBotRecord, describeBotTarget, publicBot, publishBot } = require('./bot-records')
const { pushLog } = require('./messaging')
const { saveSettings } = require('./settings-store')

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
  const target = normalizeTarget(input, state.settings.servers)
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

module.exports = {
  addBot,
  setBotTarget
}
