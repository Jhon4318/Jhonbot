'use strict'

const { app, BrowserWindow, dialog } = require('electron')
const state = require('./state')
const { bots } = state
const { restoreSavedAuthentications } = require('./auth')
const { describeFailure, initializeDiagnosticLog, writeDiagnosticLog } = require('./diagnostics')
const { pushLog } = require('./messaging')
const { stopBotModules } = require('./mods')
const { loadSettings } = require('./settings-store')
const { createWindow } = require('./window')

app.on('child-process-gone', (_event, details) => {
  const message = `子プロセス終了: type=${details?.type || 'unknown'} reason=${details?.reason || 'unknown'} exitCode=${details?.exitCode ?? 'unknown'}`
  writeDiagnosticLog(`[child-process-gone] ${message}`)
  pushLog(message, 'error')
})

app.on('quit', (_event, code) => { writeDiagnosticLog(`[electron] quit code=${code}`) })

app.whenReady().then(async () => {
  initializeDiagnosticLog()
  await loadSettings()
  createWindow()
  restoreSavedAuthentications()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
}).catch((error) => {
  writeDiagnosticLog(`[startup-failure] ${describeFailure(error)}`)
  pushLog(`アプリの起動処理に失敗しました: ${describeFailure(error)}`, 'error')
  dialog.showErrorBox('Bedrock Bot Console の起動エラー', error?.stack || error?.message || String(error))
  app.quit()
})

app.on('before-quit', () => {
  writeDiagnosticLog('[electron] before-quit')
  for (const bot of bots.values()) {
    stopBotModules(bot, 'アプリ終了')
    clearTimeout(bot.moduleResumeTimer)
    bot.moduleResumeTimer = null
    bot.resumeModulesAfterReconnect = null
    clearTimeout(bot.reconnectTimer)
    bot.reconnectTimer = null
    if (bot.client) {
      try { bot.agent?.clearControlStates() } catch {}
      try { bot.client.disconnect('Application closing') } catch { try { bot.client.close() } catch {} }
    }
  }
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
