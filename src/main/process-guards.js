'use strict'

const { dialog } = require('electron')
const { safeErrorMessage } = require('../lib/runtime-guards')
const state = require('./state')
const { bots } = state
const { setBotStatus } = require('./bot-records')
const { describeFailure, writeDiagnosticLog } = require('./diagnostics')
const { pushLog } = require('./messaging')

process.on('unhandledRejection', (reason) => {
  const detail = describeFailure(reason)
  writeDiagnosticLog(`[unhandledRejection] ${detail}`)
  pushLog(`未処理の非同期エラーを検出しました:\n${detail}`, 'error')
})

process.on('uncaughtExceptionMonitor', (error, origin) => {
  writeDiagnosticLog(`[uncaughtExceptionMonitor:${origin}] ${describeFailure(error)}`)
})

process.on('exit', (code) => {
  writeDiagnosticLog(`[process.exit] code=${code}`)
})

// A third-party Bedrock plugin can throw outside the Promise/event chain.
// Keep the console available, but fail closed: disconnect active bots because
// continuing after an uncaught exception could leave protocol state corrupted.
process.on('uncaughtException', (error) => {
  writeDiagnosticLog(`[uncaughtException] ${describeFailure(error)}`)
  pushLog(`致命的な内部エラーを検出しました。安全のため接続中のBotを停止します:\n${describeFailure(error)}`, 'error')
  for (const bot of bots.values()) {
    bot.hadError = true
    bot.lastError = safeErrorMessage(error)
    bot.movementRequestId++
    clearInterval(bot.movementTimer)
    bot.movementTimer = null
    try { bot.agent?.clearControlStates() } catch {}
    try { bot.client?.disconnect('Internal application error') } catch {
      try { bot.client?.close() } catch {}
    }
    bot.client = null
    bot.agent = null
    bot.connectionStarting = false
    bot.pathfinderReady = false
    setBotStatus(bot, 'error', { lastError: bot.lastError })
  }
  dialog.showErrorBox('Bedrock Bot Console - 内部エラー', `${safeErrorMessage(error)}\n\n詳細はアプリのログを確認してください。`)
})

process.on('warning', (warning) => {
  writeDiagnosticLog(`[process.warning] ${warning.name}: ${warning.message}\n${warning.stack || ''}`)
  pushLog(`Node.js警告: ${warning.name}: ${warning.message}`, 'warning')
})
