'use strict'

// Mutable state shared by the Electron main-process modules.
// Objects that are never reassigned (bots, pendingWorldSelections, ...) can be
// destructured from here; values that are reassigned (settings, mainWindow, ...)
// must always be read and written as `state.<name>`.
const state = {
  userDataPathMigration: null,
  mainWindow: null,
  settings: { servers: [], bots: [], trustedServerKeys: {}, installedMods: [] },
  settingsSaveQueue: Promise.resolve(),
  diagnosticLogPath: null,
  bots: new Map(),
  pendingWorldSelections: new Map(),
  pendingServerKeyApprovals: new Map(),
  logBuffer: []
}

module.exports = state
