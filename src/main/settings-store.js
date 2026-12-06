'use strict'

const { app } = require('electron')
const path = require('node:path')
const fs = require('node:fs/promises')
const fsSync = require('node:fs')
const { randomUUID } = require('node:crypto')
const { readSettingsFile } = require('../lib/settings-file')
const { migrateSettings } = require('../lib/destinations')
const { normalizeInstalledMods } = require('../lib/mod-registry')
const { hasEncryptedAuthCache } = require('../lib/auth-cache')
const { normalizeBotMovementMode } = require('../lib/bot-modes')
const { normalizeBotModules } = require('../lib/modules')
const { normalizeSkinHistory } = require('../lib/skin-history')
const state = require('./state')
const { bots } = state
const { createBotRecord } = require('./bot-records')
const { writeDiagnosticLog } = require('./diagnostics')
const { pushLog } = require('./messaging')

function publicServerProfiles () {
  return state.settings.servers.map(({ id, label, host, port, mode, signallingUrl, lastSuccessfulMode, lastSuccessfulAt }) => ({
    id, label, host, port, mode, signallingUrl, lastSuccessfulMode: lastSuccessfulMode || '', lastSuccessfulAt: lastSuccessfulAt || ''
  }))
}

async function loadSettings () {
  const userDataPath = app.getPath('userData')
  const file = path.join(userDataPath, 'settings.json')
  writeDiagnosticLog(`[settings] Loading settings from ${file}`)
  const loaded = await readSettingsFile(file)
  if (!loaded.exists) {
    state.settings = { servers: [], bots: [], trustedServerKeys: {}, installedMods: [] }
    writeDiagnosticLog('[settings] No settings file exists; starting a new profile.')
    await saveSettings()
    return
  }

  const parsed = loaded.parsed
  state.settings = migrateSettings(parsed)
  state.settings.installedMods = normalizeInstalledMods(parsed.installedMods, parsed.bots)

  // Keep the pre-migration file so a future schema problem cannot destroy the
  // user's last readable settings snapshot.
  const backupFile = `${file}.pre-migration.bak`
  try {
    await fs.copyFile(file, backupFile, fsSync.constants.COPYFILE_EXCL)
    writeDiagnosticLog(`[settings] Preserved original settings at ${backupFile}`)
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
  }

  for (const saved of state.settings.bots) {
    const bot = createBotRecord(saved)
    if (!bot.parentBotId) {
      try {
        if (await hasEncryptedAuthCache(userDataPath, bot.id)) bot.accountStatus = 'saved'
      } catch (error) {
        pushLog(`${bot.label}: 保存済み認証情報の確認に失敗しました: ${error.message}`, 'warning', bot.id)
      }
    } else {
      bot.accountStatus = 'shared'
    }
    bots.set(saved.id, bot)
  }
  writeDiagnosticLog(`[settings] Loaded ${state.settings.bots.length} Bots, ${state.settings.servers.length} servers and ${state.settings.installedMods.length} installed Mods.`)
  await saveSettings()
}

function saveSettings () {
  const snapshot = {
    installedMods: [...(state.settings.installedMods || [])],
    servers: state.settings.servers.map(({ id, label, host, port, mode, signallingUrl, lastSuccessfulMode, lastSuccessfulAt }) => ({
      id, label, host, port, mode, signallingUrl, lastSuccessfulMode: lastSuccessfulMode || '', lastSuccessfulAt: lastSuccessfulAt || ''
    })),
    trustedServerKeys: { ...state.settings.trustedServerKeys },
    bots: Array.from(bots.values()).map(({ id, label, targetType, targetId, networkId, worldName, movementMode, modules, parentBotId, subClientId, friendWorldSelection, skinData, skinMeta, skinHistory }) => ({
      id, label, targetType, targetId, networkId, worldName, movementMode: normalizeBotMovementMode(movementMode), modules: normalizeBotModules(modules),
      friendWorldSelection: friendWorldSelection || null, skinData: skinData || null, skinMeta: skinMeta || null,
      skinHistory: normalizeSkinHistory(skinHistory),
      ...(parentBotId ? { parentBotId, subClientId } : {})
    }))
  }
  state.settingsSaveQueue = state.settingsSaveQueue.catch(() => {}).then(async () => {
    const file = path.join(app.getPath('userData'), 'settings.json')
    await fs.mkdir(path.dirname(file), { recursive: true })
    const temp = `${file}.${randomUUID()}.tmp`
    try {
      await fs.writeFile(temp, JSON.stringify(snapshot, null, 2), 'utf8')
      await fs.rename(temp, file)
    } catch (error) {
      try { await fs.rm(temp, { force: true }) } catch {}
      throw error
    }
  })
  return state.settingsSaveQueue
}

module.exports = {
  loadSettings,
  publicServerProfiles,
  saveSettings
}
