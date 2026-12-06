'use strict'

const { app } = require('electron')
const fsSync = require('node:fs')
const path = require('node:path')
const util = require('node:util')
const { APP_VERSION } = require('./constants')
const state = require('./state')

function writeDiagnosticLog (message) {
  if (!state.diagnosticLogPath) return
  try {
    fsSync.appendFileSync(state.diagnosticLogPath, `${new Date().toISOString()} ${String(message)}\n`, 'utf8')
  } catch { /* diagnostics must never break the bot application */ }
}

function initializeDiagnosticLog () {
  try {
    const logDir = path.join(app.getPath('userData'), 'logs')
    fsSync.mkdirSync(logDir, { recursive: true })
    state.diagnosticLogPath = path.join(logDir, 'bot-console.log')
    try {
      const stat = fsSync.statSync(state.diagnosticLogPath)
      if (stat.size > 5 * 1024 * 1024) {
        const previous = `${state.diagnosticLogPath}.old`
        try { fsSync.rmSync(previous, { force: true }) } catch {}
        fsSync.renameSync(state.diagnosticLogPath, previous)
      }
    } catch {}
    writeDiagnosticLog(`\n===== Bedrock Bot Console ${APP_VERSION} 起動 =====`)
    writeDiagnosticLog(`platform=${process.platform} arch=${process.arch} node=${process.versions.node} electron=${process.versions.electron}`)
    writeDiagnosticLog(`logFile=${state.diagnosticLogPath}`)
    writeDiagnosticLog(`userDataPath=${app.getPath('userData')}`)
    if (state.userDataPathMigration?.to) {
      writeDiagnosticLog(`[user-data-migration] Found existing user data and reused data directory: ${state.userDataPathMigration.from} -> ${state.userDataPathMigration.to} (candidates=${state.userDataPathMigration.candidates}, currentWasEmpty=${Boolean(state.userDataPathMigration.currentWasEmpty)})`)
    } else if (state.userDataPathMigration?.error) {
      writeDiagnosticLog(`[user-data-migration] Could not scan legacy data directories: ${state.userDataPathMigration.error}`)
    }

    // Library warnings/errors were previously only visible in the terminal. Mirror them to a persistent file.
    for (const method of ['log', 'info', 'warn', 'error']) {
      const original = console[method].bind(console)
      console[method] = (...args) => {
        try { writeDiagnosticLog(`[console.${method}] ${util.format(...args)}`) } catch {}
        original(...args)
      }
    }
  } catch (error) {
    try { console.error('Diagnostic logger initialization failed:', error) } catch {}
  }
}

function describeFailure (reason) {
  if (reason instanceof Error) return [reason.message, reason.stack].filter(Boolean).join('\n')
  if (typeof reason === 'string') return reason
  if (reason == null) return String(reason)
  return `非Error値によるPromise拒否 (${reason.constructor?.name || typeof reason})`
}

function diagnosticValue (value) {
  if (value == null) return ''
  if (typeof value === 'bigint') return value.toString()
  if (Array.isArray(value)) return value.map(part => Number(part) >>> 0).join(':')
  return String(value)
}

function rounded (value) {
  return Number.isFinite(value) ? Math.round(value * 100) / 100 : null
}

module.exports = {
  describeFailure,
  diagnosticValue,
  initializeDiagnosticLog,
  rounded,
  writeDiagnosticLog
}
