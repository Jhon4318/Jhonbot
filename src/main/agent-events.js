'use strict'

const { publishBot } = require('./bot-records')
const { recordBotChatMessage } = require('./chat')
const { diagnosticValue } = require('./diagnostics')
const { queueBotInventoryPublish } = require('./inventory')
const { pushLog } = require('./messaging')

function registerPacketCounters (bot, agent) {
  agent._client.on('correct_player_move_prediction', (packet) => {
    if (bot.agent !== agent) return
    bot.correctionPackets++
    if (packet?.tick != null) bot.lastServerTick = diagnosticValue(packet.tick)
  })
  agent._client.on('level_chunk', () => { if (bot.agent === agent) bot.levelChunkPackets++ })
  agent._client.on('subchunk', () => { if (bot.agent === agent) bot.subchunkPackets++ })
}

function registerInventoryPacketListeners (bot, agent) {
  for (const packetName of ['inventory_content', 'inventory_slot', 'inventory_transaction', 'item_stack_response']) {
    agent._client.on(packetName, () => queueBotInventoryPublish(bot, agent))
  }
}

function registerChatListeners (bot, agent) {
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
}

function registerWorldListeners (bot, agent) {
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
}

module.exports = {
  registerChatListeners,
  registerInventoryPacketListeners,
  registerPacketCounters,
  registerWorldListeners
}
