'use strict'

const { app } = require('electron')
const path = require('node:path')
const fsSync = require('node:fs')
const { findExistingUserDataPath } = require('../lib/user-data-path')
const { PACKAGE } = require('./constants')
const state = require('./state')

// Keep the same Electron userData directory used by the ZIP builds.
app.setName(PACKAGE.name)

if (process.platform === 'win32') app.setAppUserModelId('com.jhonbot.bedrockbotconsole')

try {
  const currentUserData = path.resolve(app.getPath('userData'))
  const appData = app.getPath('appData')
  const candidateNames = [...new Set([
    PACKAGE.name,
    PACKAGE.build?.productName,
    PACKAGE.build?.appId,
    'Bedrock Bot Console',
    'bedrock-bot-console'
  ].filter(name => typeof name === 'string' && name.trim()))]
  // A prior broken startup could have created a syntactically valid but empty
  // settings.json in the new directory. Prefer a legacy directory containing
  // actual saved Bots/servers instead of treating that empty file as the user profile.
  const legacyUserData = findExistingUserDataPath({
    currentUserData,
    appData,
    candidateNames,
    fs: fsSync,
    path
  })
  if (legacyUserData) {
    app.setPath('userData', legacyUserData.path)
    state.userDataPathMigration = { from: currentUserData, ...legacyUserData }
  }
} catch (error) {
  // Keep Electron's default path and record the diagnostic after logging starts.
  state.userDataPathMigration = { error: error.message }
}
