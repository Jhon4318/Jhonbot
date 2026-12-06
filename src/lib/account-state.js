'use strict'

function assertCanAuthenticate (bot) {
  if (!bot) throw new Error('Botが見つかりません。')
  if (bot.client || bot.connectionStarting) throw new Error('ワールド接続中はアカウント認証を変更できません。先にBotを切断してください。')
  if (bot.authStarting) throw new Error('このBotはすでにアカウント認証中です。')
  return true
}

function assertCanJoinWorld (bot) {
  if (!bot) throw new Error('Botが見つかりません。')
  if (bot.client || bot.connectionStarting) throw new Error('このBotはすでに接続処理中、または接続済みです。')
  if (bot.accountStatus !== 'authenticated' || !bot.authflow) {
    throw new Error('先に「アカウント認証」を完了してください。')
  }
  if (!['server', 'friend-world', 'lan-world', 'realm'].includes(bot.targetType)) {
    throw new Error('Botの参加先が選択されていません。Bot一覧からサーバー・Realms・ワールドを選択してください。')
  }
  if (bot.targetType === 'lan-world' && !/^\d{1,20}$/.test(String(bot.networkId || ''))) {
    throw new Error('LANワールドが選択されていません。先にLANワールドを検索してください。')
  }
  return true
}

module.exports = { assertCanAuthenticate, assertCanJoinWorld }
