'use strict'

const { ipcMain, shell } = require('electron')
const { MOD_CATALOG } = require('../lib/mod-registry')
const { safeErrorMessage, isAllowedAuthUrl } = require('../lib/runtime-guards')
const { APP_VERSION, MC_VERSION } = require('./constants')
const state = require('./state')
const { bots, pendingWorldSelections, logBuffer } = state
const { authenticateBot } = require('./auth')
const { publicBot, publishAccountStatus, setBotStatus } = require('./bot-records')
const { addBot, setBotTarget } = require('./bots')
const { getBotChatHistory, sendBotChat } = require('./chat')
const { connectBot, disconnectBot, removeBot, scheduleBotReconnect } = require('./connection')
const { gotoBot, setBotControl, setBotMovementMode, stopBotMovement } = require('./controls')
const { writeDiagnosticLog } = require('./diagnostics')
const { discoverLanWorld, discoverLanWorldsForBot, getBotRealmFromInvite, getBotRealms } = require('./discovery')
const { addGuestBot } = require('./guests')
const { getBotInventory, moveBotInventoryItem, selectBotHotbarSlot, tossAllBotItems, tossBotItem } = require('./inventory')
const { setBotLookDirection, setBotModAssignment, setModInstallation, startAutoFishing, startBotItemUse, startContainerSupply, stopAutoFishing, stopBotItemUse, stopContainerSupply, updateBotModules, useBotItemOnce } = require('./mods')
const { addHiveAsiaPreset, addServerProfile, removeServerProfile, resetServerKey, resolveServerKeyApproval, updateServerProfile } = require('./server-profiles')
const { publicServerProfiles } = require('./settings-store')
const { applySkinHistoryForBot, importSkinForBot } = require('./skins')

ipcMain.handle('app:get-state', () => {
  writeDiagnosticLog(`[app:get-state] Renderer requested initial state: bots=${bots.size} servers=${state.settings.servers.length}`)
  return {
    version: MC_VERSION,
    appVersion: APP_VERSION,
    installedMods: [...(state.settings.installedMods || [])],
    modCatalog: MOD_CATALOG,
    servers: publicServerProfiles(),
    bots: Array.from(bots.values()).map(publicBot),
    pendingAuthCodes: Array.from(bots.values()).map(bot => bot.pendingAuthCode).filter(Boolean),
    logs: logBuffer
  }
})

ipcMain.handle('bot:add', (_event, input) => publicBot(bots.get(addBot(input).id)))

ipcMain.handle('bot:add-guest', async (_event, args) => addGuestBot(args?.parentBotId, args))

ipcMain.handle('server:update', (_event, args) => updateServerProfile(args?.serverId, args))

ipcMain.handle('server:add', (_event, input) => {
  const profile = addServerProfile(input)
  return { ...profile }
})

ipcMain.handle('server:add-hive-preset', () => ({ ...addHiveAsiaPreset() }))

ipcMain.handle('server:remove', (_event, serverId) => removeServerProfile(serverId))

ipcMain.handle('server:reset-key', (_event, serverId) => resetServerKey(serverId))

ipcMain.handle('bot:set-target', (_event, args) => setBotTarget(args?.botId, args?.target))

ipcMain.handle('bot:discover-lan', (_event, botId) => discoverLanWorld(botId))

ipcMain.handle('bot:discover-lans', (_event, botId) => discoverLanWorldsForBot(botId))

ipcMain.handle('bot:get-realms', (_event, botId) => getBotRealms(botId))

ipcMain.handle('bot:get-realm-invite', (_event, args) => getBotRealmFromInvite(args?.botId, args?.inviteCode))

ipcMain.handle('bot:update-modules', (_event, args) => updateBotModules(args?.botId, args?.modules))

ipcMain.handle('bot:set-mode', (_event, args) => setBotMovementMode(args?.botId, args?.movementMode))

ipcMain.handle('bot:set-mod-assignment', (_event, args) => setBotModAssignment(args?.botId, args?.modId, args?.assigned))

ipcMain.handle('mods:install', (_event, args) => setModInstallation(args?.modId, true, args?.botId))

ipcMain.handle('mods:uninstall', (_event, modId) => setModInstallation(modId, false))

ipcMain.handle('bot:use-item', (_event, args) => useBotItemOnce(args?.botId, args?.slot))

ipcMain.handle('bot:start-item-use', (_event, args) => startBotItemUse(args?.botId, args?.slot))

ipcMain.handle('bot:stop-item-use', (_event, botId) => { const bot = bots.get(botId); if (!bot) throw new Error('Botが見つかりません。'); stopBotItemUse(bot, '手動停止'); return publicBot(bot) })

ipcMain.handle('bot:start-container-supply', (_event, botId) => startContainerSupply(botId))

ipcMain.handle('bot:stop-container-supply', (_event, botId) => { const bot = bots.get(botId); if (!bot) throw new Error('Botが見つかりません。'); stopContainerSupply(bot, '手動停止'); return publicBot(bot) })

ipcMain.handle('bot:start-auto-fishing', (_event, botId) => startAutoFishing(botId))

ipcMain.handle('bot:look-direction', (_event, args) => setBotLookDirection(args?.botId, args))

ipcMain.handle('bot:stop-auto-fishing', (_event, botId) => { const bot = bots.get(botId); if (!bot) throw new Error('Botが見つかりません。'); stopAutoFishing(bot, '手動停止'); return publicBot(bot) })

ipcMain.handle('world:select-session', async (_event, args) => {
  const requestId = String(args?.requestId || '')
  const pending = pendingWorldSelections.get(requestId)
  const index = Number(args?.sessionIndex)
  if (!pending) throw new Error('ワールド選択要求が見つからないか、期限切れです。')
  if (!Number.isInteger(index) || index < 0 || index >= pending.sessions.length) throw new Error('選択したワールドが不正です。')
  pendingWorldSelections.delete(requestId)
  await pending.resolve(index)
  return true
})

ipcMain.handle('world:cancel-selection', (_event, requestId) => {
  const pending = pendingWorldSelections.get(String(requestId || ''))
  if (!pending) return false
  pendingWorldSelections.delete(String(requestId))
  pending.reject(new Error('ワールド選択がキャンセルされました。'))
  return true
})

ipcMain.handle('security:resolve-server-key', (_event, args) => resolveServerKeyApproval(args?.requestId, args?.approved))

ipcMain.handle('bot:authenticate', async (_event, botId) => {
  try { return await authenticateBot(botId) } catch (error) {
    const bot = bots.get(botId)
    if (bot) publishAccountStatus(bot, 'error', safeErrorMessage(error))
    throw error
  }
})

ipcMain.handle('bot:connect', async (_event, botId) => {
  try { await connectBot(botId) } catch (error) {
    const bot = bots.get(botId)
    if (bot) {
      setBotStatus(bot, 'error', { lastError: safeErrorMessage(error) })
      bot.hadError = true
      scheduleBotReconnect(bot, safeErrorMessage(error))
    }
    throw error
  }
  return publicBot(bots.get(botId))
})

ipcMain.handle('bot:disconnect', (_event, botId) => {
  disconnectBot(botId)
  return publicBot(bots.get(botId))
})

ipcMain.handle('bot:remove', (_event, botId) => removeBot(botId))

ipcMain.handle('bot:control', (_event, args) => setBotControl(args?.botId, args?.control, args?.active))

ipcMain.handle('bot:goto', (_event, args) => gotoBot(args?.botId, args?.coordinates))

ipcMain.handle('bot:stop', (_event, botId) => stopBotMovement(botId))

ipcMain.handle('bot:send-chat', (_event, args) => sendBotChat(args?.botId, args?.message))

ipcMain.handle('bot:get-chat-history', (_event, botId) => getBotChatHistory(botId))

ipcMain.handle('bot:get-inventory', (_event, botId) => getBotInventory(botId))

ipcMain.handle('bot:move-inventory-item', (_event, args) => moveBotInventoryItem(args?.botId, args))

ipcMain.handle('bot:select-hotbar-slot', (_event, args) => selectBotHotbarSlot(args?.botId, args))

ipcMain.handle('bot:import-skin', (_event, botId) => importSkinForBot(botId))

ipcMain.handle('bot:apply-skin-history', (_event, args) => applySkinHistoryForBot(args?.botId, args?.index))

ipcMain.handle('bot:toss-item', (_event, args) => tossBotItem(args?.botId, args))

ipcMain.handle('bot:toss-all-items', (_event, args) => tossAllBotItems(args?.botId))

ipcMain.handle('auth:open-url', async (_event, rawUrl) => {
  const url = isAllowedAuthUrl(rawUrl)
  if (!url) throw new Error('許可されていない認証URLです。')
  await shell.openExternal(url)
})
