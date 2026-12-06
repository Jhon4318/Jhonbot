'use strict'

const { BrowserWindow, dialog } = require('electron')
const path = require('node:path')
const { safeErrorMessage } = require('../lib/runtime-guards')
const state = require('./state')
const { writeDiagnosticLog } = require('./diagnostics')
const { pushLog } = require('./messaging')

function createWindow () {
  state.mainWindow = new BrowserWindow({
    width: 1180,
    height: 900,
    minWidth: 900,
    minHeight: 700,
    title: 'Bedrock Bot Console',
    backgroundColor: '#10131c',
    webPreferences: {
      preload: path.join(__dirname, '..', 'renderer', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })
  state.mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  state.mainWindow.webContents.on('render-process-gone', (_event, details) => {
    const message = `画面プロセスが終了しました: reason=${details?.reason || 'unknown'} exitCode=${details?.exitCode ?? 'unknown'}`
    writeDiagnosticLog(`[render-process-gone] ${message}`)
    pushLog(message, 'error')
  })
  state.mainWindow.webContents.on('unresponsive', () => {
    writeDiagnosticLog('[renderer] ウィンドウが応答しなくなりました')
    pushLog('画面が応答しなくなりました。', 'error')
  })
  state.mainWindow.webContents.on('preload-error', (_event, preloadPath, error) => {
    const message = `Preload読み込み失敗: ${preloadPath || 'unknown'} / ${safeErrorMessage(error)}`
    writeDiagnosticLog(`[preload-error] ${message}`)
    pushLog(message, 'error')
  })
  state.mainWindow.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    const message = `画面読み込み失敗: code=${errorCode} description=${errorDescription} mainFrame=${Boolean(isMainFrame)} url=${validatedURL}`
    writeDiagnosticLog(`[did-fail-load] ${message}`)
  })
  state.mainWindow.webContents.on('console-message', (_event, details) => {
    if (!details || typeof details !== 'object') return
    const message = String(details.message || '')
    if (details.level === 'error' || details.level === 2 || details.level === 3) writeDiagnosticLog(`[renderer.console] level=${details.level} ${message}`)
  })
  state.mainWindow.webContents.on('did-finish-load', () => {
    writeDiagnosticLog('[renderer] index.html loaded.')
  })
  state.mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html')).catch((error) => {
    pushLog(`画面の読み込みに失敗しました: ${error.message}`, 'error')
    dialog.showErrorBox('Bedrock Bot Console', `画面を読み込めませんでした。\n${error.message}`)
  })
  state.mainWindow.on('closed', () => { state.mainWindow = null })
}

module.exports = {
  createWindow
}
