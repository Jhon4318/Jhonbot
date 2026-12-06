'use strict'

const { dialog } = require('electron')
const fs = require('node:fs/promises')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { validateSkinLoginData } = require('../lib/skin-login')
const { clientSkinToPlayerSkin, importSkinEntries } = require('../lib/skin-import')
const { rememberSkin, normalizeSkinHistory } = require('../lib/skin-history')
const { safeErrorMessage } = require('../lib/runtime-guards')
const { skinImportChoiceOptions, skinImportFileDialogOptions, skinImportFolderDialogOptions } = require('../lib/skin-import-dialog')
const state = require('./state')
const { bots } = state
const { publicBot, publishBot } = require('./bot-records')
const { describeFailure, writeDiagnosticLog } = require('./diagnostics')
const { pushLog } = require('./messaging')
const { saveSettings } = require('./settings-store')

async function collectSkinImportFiles (selectedPaths) {
  const accepted = new Set(['.png', '.json', '.bin', '.zip', '.mcpack'])
  const files = []
  let totalBytes = 0
  const visit = async (targetPath, basePath) => {
    const stat = await fs.lstat(targetPath)
    if (stat.isSymbolicLink()) return
    if (stat.isDirectory()) {
      const entries = await fs.readdir(targetPath, { withFileTypes: true })
      for (const entry of entries) {
        if (entry.isSymbolicLink()) continue
        await visit(path.join(targetPath, entry.name), basePath || targetPath)
      }
      return
    }
    if (!stat.isFile()) return
    if (!accepted.has(path.extname(targetPath).toLowerCase())) return
    if (stat.size > 32 * 1024 * 1024) throw new Error('個別ファイルが32MBを超えています。')
    totalBytes += stat.size
    if (totalBytes > 32 * 1024 * 1024) throw new Error('スキン素材の合計サイズは32MBまでです。')
    if (files.length >= 512) throw new Error('スキン素材のファイル数が512件を超えています。')
    files.push({
      name: path.relative(basePath || path.dirname(targetPath), targetPath).replace(/\\/g, '/'),
      data: await fs.readFile(targetPath)
    })
  }
  for (const targetPath of selectedPaths) {
    const stat = await fs.lstat(targetPath)
    await visit(targetPath, stat.isDirectory() ? targetPath : path.dirname(targetPath))
  }
  if (!files.length) throw new Error('選択したファイルまたはフォルダにPNG/JSON/BIN/ZIP/MCpackがありません。')
  return files
}

function sendPlayerSkinPacket (bot, agent, oldSkinName = '') {
  if (!bot || !agent || bot.agent !== agent || bot.status !== 'connected') {
    throw new Error('ワールド参加中のBotだけスキンを即時変更できます。')
  }
  const client = agent._client
  if (!client || typeof client.queue !== 'function') {
    throw new Error('Bedrockの送信キューを利用できません。')
  }
  const uuid = String(client.profile?.uuid || bot.playerUuid || agent.player?.uuid || '')
  if (!uuid) {
    throw new Error('Xbox認証で取得したプレイヤーUUIDを確認できません。')
  }
  const validated = validateSkinLoginData(bot.skinData)
  const serializedSkin = clientSkinToPlayerSkin({
    ...validated,
    TrustedSkinFlag: bot.skinData.TrustedSkinFlag
  })
  const packetParams = {
    uuid,
    skin: serializedSkin,
    skin_name: String(bot.skinMeta?.name || 'Jhonbot Custom Skin').slice(0, 128),
    old_skin_name: String(oldSkinName || '').slice(0, 128)
  }
  const queueLengthBefore = Array.isArray(client.sendQ) ? client.sendQ.length : null
  client.queue('player_skin', packetParams)
  const queueLengthAfter = Array.isArray(client.sendQ) ? client.sendQ.length : null
  const queueAdded = queueLengthBefore != null && queueLengthAfter != null && queueLengthAfter > queueLengthBefore
  const queuedBuffer = queueAdded ? client.sendQ[client.sendQ.length - 1] : null
  const packetBytes = Buffer.isBuffer(queuedBuffer) ? queuedBuffer.length : 0
  const packetHash = Buffer.isBuffer(queuedBuffer)
    ? createHash('sha256').update(queuedBuffer).digest('hex')
    : 'unavailable'
  const sourceFormat = String(bot.skinMeta?.sourceFormat || 'unknown')
  const geometryBytes = Buffer.byteLength(String(serializedSkin.geometry_data || ''), 'utf8')
  const skinImageBytes = Buffer.isBuffer(serializedSkin.skin_data?.data) ? serializedSkin.skin_data.data.length : 0
  const queuedAt = Date.now()
  bot.lastServerDisconnectReason = ''
  bot.lastSkinPacketTrace = { agent, queuedAt, sourceFormat, packetBytes, packetHash }
  writeDiagnosticLog(`[skin-packet] bot=${bot.id} stage=queued source=${sourceFormat} queueBefore=${queueLengthBefore ?? 'unknown'} queueAfter=${queueLengthAfter ?? 'unknown'} queueAdded=${queueAdded} packetBytes=${packetBytes} packetSha256=${packetHash} skinImage=${serializedSkin.skin_data?.width || 0}x${serializedSkin.skin_data?.height || 0}/${skinImageBytes} geometryId=${String(bot.skinMeta?.geometryId || 'unknown')} geometryBytes=${geometryBytes} persona=${String(serializedSkin.persona)} pieces=${serializedSkin.personal_pieces?.length || 0} tints=${serializedSkin.piece_tint_colors?.length || 0} premium=${String(serializedSkin.premium)} primaryUser=${String(serializedSkin.primary_user)} overridesAppearance=${String(serializedSkin.overriding_player_appearance)} trusted=${serializedSkin.trusted} profileHashLength=${String(serializedSkin.profile_hash || '').length} geometryVersion=${serializedSkin.geometry_data_version}`)
  bot.lastAppliedSkinName = String(bot.skinMeta?.name || 'Jhonbot Custom Skin')
  bot.lastAppliedSkinAt = new Date().toISOString()
  return { uuid, skinName: bot.lastAppliedSkinName, packetBytes, packetHash, sourceFormat }
}

async function applySkinDataToBot (bot, skinData, skinMeta) {
  if (!bot) throw new Error('Botが見つかりません。')
  validateSkinLoginData(skinData)
  const previousName = bot.skinMeta?.name || bot.lastAppliedSkinName || ''
  bot.skinData = skinData
  bot.skinMeta = { ...skinMeta }
  bot.skinHistory = rememberSkin(bot.skinHistory, bot.skinData, bot.skinMeta)
  bot.skinFallbackActive = false
  bot.skinFallbackPending = false
  bot.skinFallbackUsed = false
  await saveSettings()

  let appliedLive = false
  let applyError = ''
  if (bot.status === 'connected' && bot.agent) {
    try {
      sendPlayerSkinPacket(bot, bot.agent, previousName)
      appliedLive = true
    } catch (error) {
      applyError = safeErrorMessage(error)
      writeDiagnosticLog(`[skin-apply] bot=${bot.id} ${describeFailure(error)}`)
    }
  }

  if (appliedLive) {
    pushLog(`${bot.label}: PlayerSkinPacketを送信キューに追加しました（サーバー受理・表示は未確認）。`, 'info', bot.id)
  } else if (applyError) {
    pushLog(`${bot.label}: スキン「${bot.skinMeta.name}」を保存しましたが、即時送信できませんでした: ${applyError}`, 'warning', bot.id)
  } else {
    pushLog(`${bot.label}: スキン「${bot.skinMeta.name}」を保存しました。次回ワールド参加後に自動適用します。`, 'info', bot.id)
  }
  publishBot(bot)
  return { appliedLive, applyError, bot: publicBot(bot) }
}

async function importSkinForBot (botId) {
  const bot = bots.get(botId)
  if (!bot) throw new Error('Botが見つかりません。')
  const choice = await dialog.showMessageBox(state.mainWindow, skinImportChoiceOptions())
  if (choice.response === 2 || (choice.response !== 0 && choice.response !== 1)) {
    return { cancelled: true, bot: publicBot(bot), appliedLive: false }
  }
  const pickerOptions = choice.response === 0
    ? skinImportFileDialogOptions()
    : skinImportFolderDialogOptions()
  const selected = await dialog.showOpenDialog(state.mainWindow, pickerOptions)
  if (selected.canceled || !selected.filePaths?.length) return { cancelled: true, bot: publicBot(bot), appliedLive: false }
  const files = await collectSkinImportFiles(selected.filePaths)
  const imported = importSkinEntries(files)
  validateSkinLoginData(imported.skinData)
  const applied = await applySkinDataToBot(bot, imported.skinData, {
    ...imported.meta,
    previewDataUrl: imported.previewDataUrl
  })
  return { cancelled: false, ...applied }
}

async function applySkinHistoryForBot (botId, historyIndex) {
  const bot = bots.get(String(botId || ''))
  if (!bot) throw new Error('Botが見つかりません。')
  const history = normalizeSkinHistory(bot.skinHistory)
  const index = Number(historyIndex)
  if (!Number.isInteger(index) || index < 0 || index >= history.length) {
    throw new Error('選択したスキン履歴が見つかりません。')
  }
  const selected = history[index]
  return applySkinDataToBot(bot, selected.skinData, selected.skinMeta)
}

module.exports = {
  applySkinHistoryForBot,
  importSkinForBot,
  sendPlayerSkinPacket
}
