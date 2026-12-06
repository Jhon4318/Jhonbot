'use strict'

const { requiresPlayerInput } = require('../lib/bot-modes')
const state = require('./state')
const { bots } = state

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

module.exports = {
  getConnectedAgent,
  requirePlayerMode
}
