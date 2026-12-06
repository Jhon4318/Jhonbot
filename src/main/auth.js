'use strict'

const { app, safeStorage } = require('electron')
const { Authflow, Titles } = require('prismarine-auth')
const { createEncryptedAuthCacheFactory, hasEncryptedAuthCache } = require('../lib/auth-cache')
const { restoreSavedAuthflow } = require('../lib/auth-restore')
const { safeErrorMessage } = require('../lib/runtime-guards')
const { assertCanAuthenticate } = require('../lib/account-state')
const state = require('./state')
const { bots } = state
const { publicBot, publishAccountStatus, publishBot } = require('./bot-records')
const { describeFailure } = require('./diagnostics')
const { pushLog, send } = require('./messaging')

// prismarine-auth supports a CacheFactory. Electron's async decrypt API
// returns { shouldReEncrypt, result }; auth-cache.js unwraps `result` before
// JSON parsing and keeps the encrypted cache compatible with the sync API.
function encryptedAuthCacheFactory (botId) {
  return createEncryptedAuthCacheFactory({
    userDataPath: app.getPath('userData'),
    safeStorage
  })(botId)
}

function createAuthflowForBot (bot) {
  return new Authflow(
    bot.id,
    encryptedAuthCacheFactory(bot.id),
    { flow: 'live', authTitle: Titles.MinecraftNintendoSwitch, deviceType: 'Nintendo' },
    (data) => onMicrosoftDeviceCode(bot, data)
  )
}

function restoreSavedAuthentications () {
  for (const bot of bots.values()) {
    if (bot.parentBotId || bot.accountStatus !== 'saved' || bot.authStarting) continue
    bot.authStarting = true
    publishAccountStatus(bot, 'authenticating')
    pushLog(`${bot.label}: 保存済みのMicrosoft / Xbox認証情報を復元しています。`, 'info', bot.id)
    void restoreSavedAuthflow(bot, {
      hasCache: (botId) => hasEncryptedAuthCache(app.getPath('userData'), botId),
      createAuthflow: createAuthflowForBot
    }).then((result) => {
      if (!bots.has(bot.id)) return
      bot.authflow = result.authflow
      bot.pendingAuthCode = null
      publishAccountStatus(bot, 'authenticated')
      pushLog(`${bot.label}: 保存済みのMicrosoft / Xbox認証を復元しました。ワールド参加できます。`, 'success', bot.id)
    }).catch((error) => {
      if (!bots.has(bot.id)) return
      bot.authflow = null
      if (!bot.pendingAuthCode) {
        publishAccountStatus(bot, 'saved', safeErrorMessage(error))
        pushLog(`${bot.label}: 保存済み認証を復元できませんでした。再認証が必要です: ${safeErrorMessage(error)}`, 'warning', bot.id)
      }
    }).finally(() => {
      if (!bots.has(bot.id)) return
      bot.authStarting = false
      publishBot(bot)
    })
  }
}

function onMicrosoftDeviceCode (bot, data) {
  publishAccountStatus(bot, 'authenticating')
  const authInfo = {
    botId: bot.id,
    botLabel: bot.label,
    userCode: data?.user_code || data?.userCode || '',
    verificationUri: data?.verification_uri || data?.verificationUri || 'https://www.microsoft.com/link',
    message: data?.message || '表示されたコードをMicrosoftの認証ページに入力してください。'
  }
  bot.pendingAuthCode = authInfo
  send('auth:device-code', authInfo)
  pushLog(`${bot.label}: Microsoftのデバイスコード認証が必要です。`, 'info', bot.id)
}

async function authenticateBot (botId) {
  const bot = bots.get(botId)
  if (bot?.parentBotId) throw new Error('ゲストBotは親アカウントの認証を共有するため、個別認証は不要です。')
  assertCanAuthenticate(bot)
  bot.authStarting = true
  publishAccountStatus(bot, 'authenticating')
  pushLog(`${bot.label}: Microsoft / Xboxアカウント認証を開始します。ワールドにはまだ参加しません。`, 'info', bot.id)

  try {
    const encryptionAvailable = typeof safeStorage.isAsyncEncryptionAvailable === 'function'
      ? await safeStorage.isAsyncEncryptionAvailable()
      : safeStorage.isEncryptionAvailable()
    if (!encryptionAvailable) throw new Error('Windowsの安全な認証情報保存機能を利用できません。')

    // Match bedrock-protocol 3.60.1's online Bedrock defaults. The Authflow is
    // retained and later passed to Mineflayer so world joining reuses this login.
    const authflow = createAuthflowForBot(bot)
    bot.authflow = authflow
    const xbox = await authflow.getXboxToken()
    if (!xbox?.XSTSToken || !xbox?.userXUID) {
      throw new Error('Microsoft / Xboxから有効な認証トークンを取得できませんでした。')
    }

    publishAccountStatus(bot, 'authenticated')
    pushLog(`${bot.label}: Microsoft / Xboxアカウント認証が完了しました。次に「ワールド参加」を押してください。`, 'success', bot.id)
    return publicBot(bot)
  } catch (error) {
    bot.authflow = null
    publishAccountStatus(bot, 'error', safeErrorMessage(error))
    pushLog(`${bot.label}: アカウント認証に失敗しました: ${describeFailure(error)}`, 'error', bot.id)
    throw error
  } finally {
    bot.authStarting = false
    publishBot(bot)
  }
}

module.exports = {
  authenticateBot,
  encryptedAuthCacheFactory,
  onMicrosoftDeviceCode,
  restoreSavedAuthentications
}
