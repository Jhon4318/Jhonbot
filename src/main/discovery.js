'use strict'

const { randomUUID } = require('node:crypto')
const { shouldAutoSelectPreviousFriendWorld } = require('../lib/reconnect-policy')
const { findMatchingFriendWorldSession, buildFriendWorldIdentity } = require('../lib/friend-world-selection')
const { discoverLanWorlds } = require('../lib/lan-discovery')
const { listRealms, getRealmFromInvite } = require('../lib/realms')
const { MC_VERSION } = require('./constants')
const state = require('./state')
const { bots, pendingWorldSelections } = state
const { describeFailure } = require('./diagnostics')
const { pushLog, send } = require('./messaging')
const { saveSettings } = require('./settings-store')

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

module.exports = {
  askForWorldSelection,
  discoverLanWorld,
  discoverLanWorldsForBot,
  getBotRealmFromInvite,
  getBotRealms
}
