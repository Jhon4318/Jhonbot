'use strict'

const { MAX_LOGS } = require('./constants')
const state = require('./state')
const { logBuffer } = state
const { writeDiagnosticLog } = require('./diagnostics')

function send (channel, payload) {
  if (state.mainWindow && !state.mainWindow.isDestroyed() && !state.mainWindow.webContents.isDestroyed()) {
    try { state.mainWindow.webContents.send(channel, payload) } catch {}
  }
}

function pushLog (message, level = 'info', botId = null) {
  const entry = { at: new Date().toISOString(), message: String(message), level, botId }
  logBuffer.push(entry)
  if (logBuffer.length > MAX_LOGS) logBuffer.shift()
  writeDiagnosticLog(`[${entry.level}]${botId ? ` [bot:${botId}]` : ''} ${entry.message}`)
  send('app:log', entry)
}

module.exports = {
  pushLog,
  send
}
