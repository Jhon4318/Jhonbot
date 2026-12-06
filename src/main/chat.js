'use strict'

const { randomUUID } = require('node:crypto')
const { formatBedrockChatMessage } = require('../lib/chat-format')
const { normalizeChatMessage } = require('../lib/bot-actions')
const state = require('./state')
const { bots } = state
const { getConnectedAgent } = require('./agent')
const { send } = require('./messaging')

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

module.exports = {
  getBotChatHistory,
  recordBotChatMessage,
  sendBotChat
}
