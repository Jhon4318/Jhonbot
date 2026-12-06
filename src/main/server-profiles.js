'use strict'

const { randomUUID } = require('node:crypto')
const { serverOriginKey, getTrustedServerKeyFingerprints, addTrustedServerKey, normalizeServerProfile, DEFAULT_PORT, serverHttpSignallingOrigin, resetTrustedServerKey } = require('../lib/destinations')
const state = require('./state')
const { bots, pendingServerKeyApprovals } = state
const { pushLog, send } = require('./messaging')
const { publicServerProfiles, saveSettings } = require('./settings-store')

function requestServerKeyApproval (bot, fingerprint, origin, attemptId) {
  const key = serverOriginKey(origin)
  const trustedFingerprints = getTrustedServerKeyFingerprints(state.settings.trustedServerKeys, origin)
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
    addTrustedServerKey(state.settings.trustedServerKeys, pending.origin, pending.fingerprint)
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
  const existing = state.settings.servers.find(item => item.host.toLowerCase() === profile.host.toLowerCase() && item.port === profile.port && item.mode === profile.mode && (item.signallingUrl || '') === profile.signallingUrl)
  if (existing) return existing
  state.settings.servers.push(profile)
  saveSettings().catch(error => pushLog(`サーバー設定の保存に失敗しました: ${error.message}`, 'warning'))
  send('servers:updated', publicServerProfiles())
  pushLog(`接続先「${profile.label}」を登録しました。`, 'success')
  return profile
}

async function updateServerProfile (serverId, input) {
  const index = state.settings.servers.findIndex(item => item.id === String(serverId || ''))
  if (index < 0) throw new Error('編集する接続先が見つかりません。')
  const previous = state.settings.servers[index]
  const profile = normalizeServerProfile(input)
  const duplicate = state.settings.servers.find(item =>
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

  state.settings.servers[index] = profile
  try {
    await saveSettings()
  } catch (error) {
    state.settings.servers[index] = previous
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
  const profile = state.settings.servers.find(item => item.id === serverId)
  if (!profile) return
  if (Array.from(bots.values()).some(bot => bot.targetType === 'server' && bot.targetId === serverId)) {
    throw new Error('この接続先を使用しているBotがあります。先にBotの参加先を変更してください。')
  }
  state.settings.servers = state.settings.servers.filter(item => item.id !== serverId)
  saveSettings().catch(error => pushLog(`サーバー設定の保存に失敗しました: ${error.message}`, 'warning'))
  send('servers:updated', publicServerProfiles())
  pushLog(`接続先「${profile.label}」を削除しました。`, 'info')
}

async function resetServerKey (serverId) {
  const profile = state.settings.servers.find(item => item.id === String(serverId || ''))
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
  const previous = state.settings.trustedServerKeys[key]
  if (!resetTrustedServerKey(state.settings.trustedServerKeys, origin)) {
    pushLog(`接続先「${profile.label}」にはリセット対象の保存済み鍵がありません。`, 'info')
    return { reset: false, origin }
  }

  try {
    await saveSettings()
  } catch (error) {
    state.settings.trustedServerKeys[key] = previous
    throw error
  }

  pushLog(`接続先「${profile.label}」のサーバー鍵の信頼情報をリセットしました。次回接続時に新しい鍵を確認します。`, 'success')
  return { reset: true, origin }
}

module.exports = {
  addHiveAsiaPreset,
  addServerProfile,
  removeServerProfile,
  requestServerKeyApproval,
  resetServerKey,
  resolveServerKeyApproval,
  updateServerProfile
}
