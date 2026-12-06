'use strict'

const PACKAGE = require('../../package.json')
const APP_VERSION = PACKAGE.version
const MC_VERSION = '1.26.60'
const MAX_LOGS = 300

module.exports = { PACKAGE, APP_VERSION, MC_VERSION, MAX_LOGS }
