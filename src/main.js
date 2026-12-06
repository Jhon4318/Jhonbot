'use strict'

// Electron main-process entry point. The implementation lives in src/main/.
// Load order matters: bootstrap pins the userData directory before anything else
// touches it, diagnostics and process guards come next, then IPC handlers and
// the app lifecycle handlers are registered.
require('./main/bootstrap')
require('./main/diagnostics')
require('./main/process-guards')
require('./main/ipc')
require('./main/lifecycle')
