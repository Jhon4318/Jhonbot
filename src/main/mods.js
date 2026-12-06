'use strict'

const { Vec3 } = require('vec3')
const { goals } = require('mineflayer-pathfinder')
const { MOD_CATALOG, addInstalledMod, removeInstalledMod } = require('../lib/mod-registry')
const { normalizeBotModules, isModuleAssigned, moduleConfigComplete } = require('../lib/modules')
const { normalizeLookDirection, applyLookDirection } = require('../lib/look-direction')
const { safeErrorMessage } = require('../lib/runtime-guards')
const { isFishingHookSpawn, runtimeEntityId, isFishingHookBite, findFishingRod } = require('../lib/auto-fishing')
const { requiresPlayerInput } = require('../lib/bot-modes')
const { hasModuleResumeState } = require('../lib/reconnect-policy')
const state = require('./state')
const { bots } = state
const { getConnectedAgent, requirePlayerMode } = require('./agent')
const { publicBot, publishBot } = require('./bot-records')
const { publishBotInventory } = require('./inventory')
const { pushLog, send } = require('./messaging')
const { saveSettings } = require('./settings-store')

function publishModuleStatus (bot) {
  publishBot(bot)
}

function stopBotItemUse (bot, status = '停止中') {
  clearTimeout(bot.itemUseTimer)
  bot.itemUseTimer = null
  const wasUsing = bot.itemUseRunning || bot.itemUseBusy
  bot.itemUseRunning = false
  bot.itemUseGeneration++
  if (wasUsing) {
    try { bot.agent?.deactivateItem?.() } catch {}
  }
  bot.itemUseStatus = status
  publishModuleStatus(bot)
}

function stopContainerSupply (bot, status = '停止中') {
  clearTimeout(bot.containerSupplyTimer)
  bot.containerSupplyTimer = null
  bot.containerSupplyRunning = false
  bot.containerSupplyGeneration++
  if (bot.containerSupplyNavigating) {
    try { bot.agent?.pathfinder?.setGoal(null) } catch {}
  }
  bot.containerSupplyNavigating = false
  bot.containerSupplyStatus = status
  publishModuleStatus(bot)
}

function stopAutoFishing (bot, status = '停止中') {
  clearTimeout(bot.autoFishingTimer)
  bot.autoFishingTimer = null
  bot.autoFishingRunning = false
  bot.autoFishingGeneration++
  bot.autoFishingHookId = null
  const cancel = bot.autoFishingCancelWait
  bot.autoFishingCancelWait = null
  try { cancel?.() } catch {}
  bot.autoFishingStatus = status
  publishModuleStatus(bot)
}

function stopBotModules (bot, status = '接続終了') {
  stopBotItemUse(bot, status)
  stopContainerSupply(bot, status)
  stopAutoFishing(bot, status)
}

function getModState () {
  return { installedMods: [...(state.settings.installedMods || [])], modCatalog: MOD_CATALOG }
}

async function setModInstallation (modId, installed, botId = null) {
  const mod = MOD_CATALOG.find(item => item.id === String(modId || ''))
  if (!mod) throw new Error('指定されたModはカタログにありません。')
  if (mod.builtIn && !installed) throw new Error('このModは標準搭載のためアンインストールできません。')
  const bot = botId ? bots.get(botId) : null
  if (botId && !bot) throw new Error('Modを追加するBotが見つかりません。')

  const current = state.settings.installedMods || []
  const next = installed ? addInstalledMod(current, mod.id) : removeInstalledMod(current, mod.id)
  if (!installed) {
    for (const target of bots.values()) {
      if (mod.id === 'itemUse') {
        stopBotItemUse(target, 'Modアンインストール')
        target.modules.itemUse.assigned = false
      } else if (mod.id === 'containerSupply') {
        stopContainerSupply(target, 'Modアンインストール')
        target.modules.containerSupply.assigned = false
      } else if (mod.id === 'autoFishing') {
        stopAutoFishing(target, 'Modアンインストール')
        target.modules.autoFishing.assigned = false
      } else if (mod.id === 'lookDirection') {
        target.modules.lookDirection.assigned = false
        target.lookDirectionStatus = 'Modアンインストール'
      } else if (mod.id === 'skin') {
        target.modules.skin.assigned = false
      }
      publishBot(target)
    }
  } else if (bot) {
    bot.modules[mod.id] = { ...(bot.modules[mod.id] || {}), assigned: true }
    publishBot(bot)
  }

  state.settings.installedMods = next
  await saveSettings()
  send('mods:updated', getModState())
  pushLog('Mod「' + mod.name + '」を' + (installed ? '導入' : 'アンインストール') + 'しました。', 'success')
  return { ...getModState(), ...(bot ? { bot: publicBot(bot) } : {}) }
}

async function setBotModAssignment (botId, modId, assigned) {
  const bot = bots.get(botId)
  if (!bot) throw new Error('Botが見つかりません。')
  const mod = MOD_CATALOG.find(item => item.id === String(modId || ''))
  if (!mod) throw new Error('指定されたModはカタログにありません。')
  if (!(state.settings.installedMods || []).includes(mod.id)) throw new Error('先にこのModを導入してください。')
  if (!assigned && mod.builtIn) throw new Error('このModは標準搭載のためBotから外せません。')

  if (mod.id === 'itemUse' && !assigned) stopBotItemUse(bot, 'BotからModを解除')
  if (mod.id === 'containerSupply' && !assigned) stopContainerSupply(bot, 'BotからModを解除')
  if (mod.id === 'autoFishing' && !assigned) stopAutoFishing(bot, 'BotからModを解除')
  bot.modules[mod.id] = { ...(bot.modules[mod.id] || {}), assigned: Boolean(assigned) }
  await saveSettings()
  publishBot(bot)
  pushLog(`${bot.label}: Mod「${mod.name}」を${assigned ? '追加' : '解除'}しました。`, 'success', bot.id)
  return publicBot(bot)
}

async function updateBotModules (botId, input) {
  const bot = bots.get(botId)
  if (!bot) throw new Error('Botが見つかりません。')
  const next = normalizeBotModules(input)
  if (next.itemUse.assigned && !(state.settings.installedMods || []).includes('itemUse')) throw new Error('先にMod管理から アイテム使用 を導入してください。')
  if (next.containerSupply.assigned && !(state.settings.installedMods || []).includes('containerSupply')) throw new Error('先にMod管理から コンテナ補充 を導入してください。')
  if (next.autoFishing.assigned && !(state.settings.installedMods || []).includes('autoFishing')) throw new Error('先にMod管理から 自動釣り を導入してください。')
  if (next.lookDirection.assigned && !(state.settings.installedMods || []).includes('lookDirection')) throw new Error('先にMod管理から 視点変更 を導入してください。')
  if (next.skin.assigned && !(state.settings.installedMods || []).includes('skin')) throw new Error('先にMod管理から スキン変更 を導入してください。')
  if (JSON.stringify(bot.modules.itemUse) !== JSON.stringify(next.itemUse)) stopBotItemUse(bot, next.itemUse.assigned ? '設定変更・停止' : 'Mod未割り当て')
  if (JSON.stringify(bot.modules.containerSupply) !== JSON.stringify(next.containerSupply)) stopContainerSupply(bot, next.containerSupply.assigned ? '設定変更・停止' : 'Mod未割り当て')
  if (JSON.stringify(bot.modules.autoFishing) !== JSON.stringify(next.autoFishing)) stopAutoFishing(bot, next.autoFishing.assigned ? '設定変更・停止' : 'Mod未割り当て')
  bot.modules = next
  await saveSettings()
  publishBot(bot)
  pushLog(bot.label + ': BotMod設定を保存しました。', 'success', bot.id)
  return publicBot(bot)
}

async function setBotLookDirection (botId, input) {
  const { bot, agent } = getConnectedAgent(botId)
  requirePlayerMode(bot, '視点変更')
  if (!(state.settings.installedMods || []).includes('lookDirection')) throw new Error('視点変更 が導入されていません。')
  if (!isModuleAssigned(bot.modules, 'lookDirection')) throw new Error('このBotに視点変更Modが割り当てられていません。')
  const direction = normalizeLookDirection(input)
  await applyLookDirection(agent, direction)
  if (bot.agent !== agent) throw new Error('視点変更中にBotが切断されました。')
  bot.modules.lookDirection = { ...bot.modules.lookDirection, ...direction }
  bot.lookDirectionStatus = `適用済み · Yaw ${direction.yawDeg}° / Pitch ${direction.pitchDeg}°`
  await saveSettings()
  pushLog(`${bot.label}: 視点を Yaw ${direction.yawDeg}° / Pitch ${direction.pitchDeg}° に変更しました。`, 'success', bot.id)
  publishBot(bot)
  return publicBot(bot)
}

async function useBotItemOnce (botId, slot, options = {}) {
  const { bot, agent } = getConnectedAgent(botId)
  requirePlayerMode(bot, 'アイテム使用')
  if (!(state.settings.installedMods || []).includes('itemUse')) throw new Error('アイテム使用 が導入されていません。')
  if (!isModuleAssigned(bot.modules, 'itemUse')) throw new Error('このBotにアイテム使用Modが割り当てられていません。')
  if (bot.inventoryDropBusy || bot.inventoryMoveBusy || bot.containerSupplyRunning || bot.containerSupplyBusy || bot.autoFishingRunning || bot.autoFishingBusy) throw new Error('投棄・インベントリ移動・コンテナ補充・自動釣りの実行中はアイテム操作できません。')
  if ((bot.itemUseBusy || bot.itemUseRunning) && !options.fromCycle) throw new Error('このBotはすでにアイテム操作を実行中です。')
  if (!options.fromCycle) bot.itemUseBusy = true
  const generation = bot.itemUseGeneration
  let activated = false
  try {
    const index = Number(slot)
    if (!Number.isInteger(index) || index < 9 || index > 44) throw new Error('使用するアイテムのスロットが不正です。')
    const item = agent.inventory?.slots?.[index]
    if (!item || !Number.isInteger(item.count) || item.count < 1) throw new Error('選択したスロットにアイテムがありません。')
    if (typeof agent.equip !== 'function' || typeof agent.activateItem !== 'function' || typeof agent.deactivateItem !== 'function') {
      throw new Error('このBedrockクライアントではアイテム使用APIが利用できません。')
    }
    bot.itemUseStatus = 'アイテムを装備中'
    publishModuleStatus(bot)
    await agent.equip(item, 'hand')
    if (generation !== bot.itemUseGeneration) throw new Error('アイテム使用は停止されました。')
    if (bot.agent !== agent) throw new Error('アイテムを装備中にBotが切断されました。')
    if (bot.modules.itemUse.useMode === 'consume') {
      if (typeof agent.consume !== 'function') throw new Error('このアイテムは食べる・飲むAPIに対応していません。')
      await agent.consume()
      if (generation !== bot.itemUseGeneration) throw new Error('アイテム使用は停止されました。')
    } else {
      agent.activateItem()
      activated = true
      bot.itemUseStatus = '使用中: ' + (item.displayName || item.name)
      publishModuleStatus(bot)
      await new Promise(resolve => setTimeout(resolve, 350))
      if (generation !== bot.itemUseGeneration) throw new Error('アイテム使用は停止されました。')
    }
    if (bot.agent !== agent) throw new Error('アイテム使用中にBotが切断されました。')
    bot.itemUseStatus = '使用完了: ' + (item.displayName || item.name)
    pushLog(bot.label + ': ' + (item.displayName || item.name) + ' を使用しました。', 'success', bot.id)
    publishBotInventory(bot)
    publishModuleStatus(bot)
    return true
  } finally {
    if (activated && bot.agent === agent) {
      try { agent.deactivateItem() } catch {}
    }
    if (!options.fromCycle) bot.itemUseBusy = false
  }
}

async function runItemUseCycle (bot) {
  if (!bot.itemUseRunning || bot.status !== 'connected' || bot.itemUseBusy) return
  bot.itemUseBusy = true
  try {
    await useBotItemOnce(bot.id, bot.itemUseSlot, { fromCycle: true })
    if (bot.itemUseRunning) {
      bot.itemUseStatus = '連続使用中'
      publishModuleStatus(bot)
    }
  } catch (error) {
    if (bot.itemUseRunning) {
      stopBotItemUse(bot, 'エラーで停止')
      pushLog(bot.label + ': アイテム使用を停止しました: ' + safeErrorMessage(error), 'warning', bot.id)
    }
  } finally {
    bot.itemUseBusy = false
  }
  if (bot.itemUseRunning && bot.status === 'connected') {
    bot.itemUseTimer = setTimeout(() => runItemUseCycle(bot), bot.modules.itemUse.intervalMs)
  }
}

function startBotItemUse (botId, slot) {
  const bot = bots.get(botId)
  if (!bot) throw new Error('Botが見つかりません。')
  requirePlayerMode(bot, '連続アイテム使用')
  if (!(state.settings.installedMods || []).includes('itemUse')) throw new Error('アイテム使用 が導入されていません。')
  if (!isModuleAssigned(bot.modules, 'itemUse')) throw new Error('先にアイテム使用Modを割り当ててください。')
  const { agent } = getConnectedAgent(botId)
  if (bot.inventoryDropBusy || bot.inventoryMoveBusy) throw new Error('投棄またはインベントリ移動が終わるまで待ってください。')
  if (bot.containerSupplyRunning || bot.containerSupplyBusy || bot.autoFishingRunning || bot.autoFishingBusy) throw new Error('コンテナ補充または自動釣りの実行中はアイテムを使用できません。')
  if (bot.itemUseBusy || bot.itemUseRunning) throw new Error('このBotはすでにアイテム操作を実行中です。')
  const index = Number(slot)
  if (!Number.isInteger(index) || index < 9 || index > 44 || !agent.inventory?.slots?.[index]) {
    throw new Error('連続使用するアイテムを選択してください。')
  }
  stopBotItemUse(bot, '再設定')
  bot.itemUseSlot = index
  bot.itemUseRunning = true
  bot.itemUseStatus = '連続使用中'
  pushLog(bot.label + ': アイテム使用の連続動作を開始しました。', 'info', bot.id)
  runItemUseCycle(bot)
  publishModuleStatus(bot)
  return publicBot(bot)
}

function openContainerWindow (agent, block, timeoutMs = 8000) {
  if (agent.currentWindow) throw new Error('別のコンテナ画面がすでに開いています。先に閉じてください。')
  if (typeof agent.openContainer !== 'function') throw new Error('このBedrockクライアントではコンテナ操作APIが利用できません。')
  return new Promise((resolve, reject) => {
    let settled = false
    const cleanup = () => {
      clearTimeout(timer)
      agent.removeListener('windowOpen', onOpen)
      agent.removeListener('end', onEnd)
    }
    const finish = (error, window) => {
      if (settled) return
      settled = true
      cleanup()
      if (error) reject(error)
      else resolve(window)
    }
    const onOpen = window => finish(null, window)
    const onEnd = reason => finish(new Error('コンテナを開く前にBotが切断されました: ' + String(reason || 'disconnected')))
    const timer = setTimeout(() => finish(new Error('コンテナを開く応答がタイムアウトしました。')), timeoutMs)
    agent.once('windowOpen', onOpen)
    agent.once('end', onEnd)
    try {
      Promise.resolve(agent.openContainer(block)).catch(error => finish(error))
    } catch (error) {
      finish(error)
    }
  })
}

async function supplyContainerOnce (bot) {
  requirePlayerMode(bot, 'コンテナ補充')
  const config = bot.modules.containerSupply
  if (!moduleConfigComplete(config)) throw new Error('コンテナ補充の座標・アイテム・目標数を設定してください。')
  const { agent } = getConnectedAgent(bot.id)
  if (bot.itemUseBusy || bot.itemUseRunning || bot.autoFishingBusy || bot.autoFishingRunning) throw new Error('アイテム使用または自動釣りの実行中はコンテナ補充を開始できません。')
  if (!bot.pathfinderReady || typeof agent.pathfinder?.goto !== 'function') throw new Error('経路探索が利用できません。')
  if (bot.movementStatus.startsWith('手動操作中')) throw new Error('手動移動を停止してからコンテナ補充を開始してください。')
  const coordinates = new Vec3(config.x, config.y, config.z)
  const generation = bot.containerSupplyGeneration
  bot.containerSupplyStatus = '補充先へ移動中'
  bot.containerSupplyNavigating = true
  publishModuleStatus(bot)
  try {
    await agent.pathfinder.goto(new goals.GoalNear(config.x, config.y, config.z, 2))
  } finally {
    bot.containerSupplyNavigating = false
  }
  if (!bot.containerSupplyRunning || generation !== bot.containerSupplyGeneration || bot.agent !== agent) return '停止済み'
  const block = agent.blockAt(coordinates)
  if (!block || !block.name || block.name === 'air') throw new Error('指定座標にコンテナが見つかりません。')
  if (typeof agent.openContainer !== 'function') throw new Error('このBedrockクライアントではコンテナ操作APIが利用できません。')
  const window = await openContainerWindow(agent, block)
  try {
    if (window?.position && (Math.floor(window.position.x) !== config.x || Math.floor(window.position.y) !== config.y || Math.floor(window.position.z) !== config.z)) {
      throw new Error('指定した座標とは異なるコンテナが開かれました。')
    }
    if (typeof window.containerItems !== 'function' || typeof agent.deposit !== 'function') throw new Error('開いた画面はアイテム投入に対応していないコンテナです。')
    if (!bot.containerSupplyRunning || generation !== bot.containerSupplyGeneration || bot.agent !== agent) return '停止済み'
    if (typeof window.containerItems !== 'function' || typeof agent.deposit !== 'function') throw new Error('開いた画面はアイテム投入に対応していないコンテナです。')
    const results = []
    for (const configuredItem of config.items) {
      if (!bot.containerSupplyRunning || generation !== bot.containerSupplyGeneration || bot.agent !== agent) return '停止済み'
      const currentCount = window.containerItems()
        .filter(item => item && item.name === configuredItem.itemName)
        .reduce((total, item) => total + (Number(item.count) || 0), 0)
      let remaining = Math.max(0, configuredItem.targetCount - currentCount)
      let depositCount = 0
      while (remaining > 0) {
        if (!bot.containerSupplyRunning || generation !== bot.containerSupplyGeneration || bot.agent !== agent) return '停止済み'
        const sourceItem = (agent.inventory?.items?.() || []).find(item =>
          item && item.name === configuredItem.itemName && Number(item.count) > 0
        )
        if (!sourceItem) break
        const count = Math.min(remaining, Number(sourceItem.count) || 0)
        if (count <= 0) break
        const response = await agent.deposit(sourceItem, null, count)
        const movedCount = Number(response?.movedCount)
        const moved = Number.isInteger(movedCount) && movedCount > 0 ? Math.min(count, movedCount) : count
        if (moved <= 0) throw new Error('コンテナへの投入数が0でした。')
        depositCount += moved
        remaining -= moved
      }
      results.push(configuredItem.itemName + ' ' + (currentCount + depositCount) + '/' + configuredItem.targetCount + (remaining > 0 ? '（在庫不足）' : ''))
    }
    if (bot.agent !== agent) throw new Error('補充処理中にBotが切断されました。')
    const result = results.join(' / ')
    pushLog(bot.label + ': ' + block.name + ' [' + config.x + ', ' + config.y + ', ' + config.z + '] 複数アイテム補充: ' + result, 'success', bot.id)
    publishBotInventory(bot)
    return result
  } finally {
    try { await agent.closeWindow?.(window) } catch {}
  }
}

async function runContainerSupplyCycle (bot) {
  if (!bot.containerSupplyRunning || bot.status !== 'connected' || bot.containerSupplyBusy) return
  bot.containerSupplyBusy = true
  try {
    bot.containerSupplyStatus = await supplyContainerOnce(bot)
    publishModuleStatus(bot)
  } catch (error) {
    if (bot.containerSupplyRunning) {
      bot.containerSupplyStatus = /destination full|container is full|コンテナ.*満杯/i.test(safeErrorMessage(error)) ? 'コンテナ満杯・収納不可' : 'エラー: ' + safeErrorMessage(error)
      pushLog(bot.label + ': コンテナ補充: ' + safeErrorMessage(error), 'warning', bot.id)
      if (/destination full|container is full|コンテナ.*満杯/i.test(safeErrorMessage(error))) bot.containerSupplyRunning = false
      publishModuleStatus(bot)
    }
  } finally {
    bot.containerSupplyBusy = false
  }
  if (bot.containerSupplyRunning && bot.status === 'connected') {
    bot.containerSupplyTimer = setTimeout(() => runContainerSupplyCycle(bot), bot.modules.containerSupply.intervalMs)
  }
}

function startContainerSupply (botId) {
  const bot = bots.get(botId)
  if (!bot) throw new Error('Botが見つかりません。')
  requirePlayerMode(bot, 'コンテナ補充')
  if (!(state.settings.installedMods || []).includes('containerSupply')) throw new Error('コンテナ補充 が導入されていません。')
  if (!isModuleAssigned(bot.modules, 'containerSupply')) throw new Error('先にコンテナ補充Modを割り当ててください。')
  if (!moduleConfigComplete(bot.modules.containerSupply)) throw new Error('補充先のX/Y/Z、アイテム名、目標個数を設定してください。')
  getConnectedAgent(botId)
  if (bot.inventoryDropBusy || bot.inventoryMoveBusy) throw new Error('投棄またはインベントリ移動が終わるまで待ってください。')
  if (bot.containerSupplyBusy) throw new Error('現在のコンテナ処理が終わるまで待ってください。')
  if (bot.itemUseBusy || bot.itemUseRunning || bot.autoFishingBusy || bot.autoFishingRunning) throw new Error('アイテム使用または自動釣りの実行中はコンテナ補充を開始できません。')
  if (bot.movementStatus.startsWith('手動操作中')) throw new Error('手動移動を停止してからコンテナ補充を開始してください。')
  stopContainerSupply(bot, '再設定')
  bot.containerSupplyRunning = true
  bot.containerSupplyStatus = '開始準備中'
  pushLog(bot.label + ': コンテナ補充を開始しました。', 'info', bot.id)
  runContainerSupplyCycle(bot)
  publishModuleStatus(bot)
  return publicBot(bot)
}

function waitForAutoFishingBite (bot, agent) {
  const client = agent._client
  if (!client || typeof client.on !== 'function' || typeof client.removeListener !== 'function') {
    throw new Error('Bedrockパケットを監視できないため自動釣りを利用できません。')
  }
  const timeoutMs = bot.modules.autoFishing.biteTimeoutMs
  return new Promise((resolve, reject) => {
    let hookRuntimeId = null
    let hookDistance = Number.POSITIVE_INFINITY
    let settled = false
    const origin = agent.entity?.position
    const finish = (error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      client.removeListener('add_entity', onEntitySpawn)
      client.removeListener('entity_event', onEntityEvent)
      agent.removeListener('end', onEnd)
      if (bot.autoFishingCancelWait === cancel) bot.autoFishingCancelWait = null
      if (error) reject(error)
      else resolve(hookRuntimeId)
    }
    const cancel = () => {
      const error = new Error('自動釣りは停止されました。')
      error.code = 'AUTO_FISH_STOPPED'
      finish(error)
    }
    const onEntitySpawn = (packet) => {
      if (!isFishingHookSpawn(packet)) return
      const id = runtimeEntityId(packet.runtime_id)
      if (id === null) return
      const position = packet.position
      let distance = 0
      if (origin && position && [position.x, position.y, position.z].every(Number.isFinite)) {
        const dx = position.x - origin.x
        const dy = position.y - origin.y
        const dz = position.z - origin.z
        distance = Math.sqrt(dx * dx + dy * dy + dz * dz)
        if (distance > 16) return
      }
      if (hookRuntimeId === null || distance < hookDistance) {
        hookRuntimeId = id
        hookDistance = distance
        bot.autoFishingHookId = id
      }
    }
    const onEntityEvent = (packet) => {
      if (hookRuntimeId !== null && isFishingHookBite(packet, hookRuntimeId)) finish()
    }
    const onEnd = (reason) => finish(new Error('釣り中にBotが切断されました: ' + String(reason || 'disconnected')))
    const timer = setTimeout(() => {
      const error = new Error('釣りのアタリ待ちがタイムアウトしました。')
      error.code = 'AUTO_FISH_TIMEOUT'
      finish(error)
    }, timeoutMs)
    bot.autoFishingCancelWait = cancel
    bot.autoFishingHookId = null
    client.on('add_entity', onEntitySpawn)
    client.on('entity_event', onEntityEvent)
    agent.once('end', onEnd)
    try {
      agent.activateItem()
      setTimeout(() => { if (bot.agent === agent) { try { agent.deactivateItem() } catch {} } }, 150)
    } catch (error) { finish(error) }
  })
}

async function runAutoFishingCycle (bot) {
  if (!bot.autoFishingRunning || bot.status !== 'connected' || bot.autoFishingBusy || !requiresPlayerInput(bot.movementMode)) return
  bot.autoFishingBusy = true
  const generation = bot.autoFishingGeneration
  try {
    const { agent } = getConnectedAgent(bot.id)
    if (bot.itemUseBusy || bot.itemUseRunning || bot.containerSupplyBusy || bot.containerSupplyRunning) {
      throw new Error('アイテム使用またはコンテナ補充の実行中は自動釣りを開始できません。')
    }
    const rod = findFishingRod(agent.inventory)
    if (!rod) throw new Error('インベントリに釣竿（fishing_rod）がありません。')
    bot.autoFishingStatus = '釣竿を装備中'
    publishModuleStatus(bot)
    await agent.equip(rod, 'hand')
    if (!bot.autoFishingRunning || generation !== bot.autoFishingGeneration || bot.agent !== agent) return
    bot.autoFishingStatus = 'キャスト・アタリ待ち'
    publishModuleStatus(bot)
    try {
      await waitForAutoFishingBite(bot, agent)
    } catch (error) {
      if (error.code !== 'AUTO_FISH_TIMEOUT') throw error
      pushLog(bot.label + ': 自動釣りでアタリを検出できませんでした。再キャストします。', 'warning', bot.id)
    }
    if (!bot.autoFishingRunning || generation !== bot.autoFishingGeneration || bot.agent !== agent) return
    bot.autoFishingStatus = '魚を回収中'
    publishModuleStatus(bot)
    agent.activateItem()
    await new Promise(resolve => setTimeout(resolve, 150))
    try { agent.deactivateItem() } catch {}
    await new Promise(resolve => setTimeout(resolve, 350))
    if (!bot.autoFishingRunning || generation !== bot.autoFishingGeneration || bot.agent !== agent) return
    publishBotInventory(bot)
    bot.autoFishingStatus = '回収完了・次のキャスト待ち'
    publishModuleStatus(bot)
  } catch (error) {
    if (bot.autoFishingRunning && generation === bot.autoFishingGeneration && error.code !== 'AUTO_FISH_STOPPED') {
      stopAutoFishing(bot, 'エラーで停止')
      pushLog(bot.label + ': 自動釣りを停止しました: ' + safeErrorMessage(error), 'warning', bot.id)
    }
  } finally {
    bot.autoFishingBusy = false
  }
  if (bot.autoFishingRunning && bot.status === 'connected' && generation === bot.autoFishingGeneration) {
    bot.autoFishingTimer = setTimeout(() => runAutoFishingCycle(bot), bot.modules.autoFishing.recastDelayMs)
  }
}

function startAutoFishing (botId) {
  const bot = bots.get(botId)
  if (!bot) throw new Error('Botが見つかりません。')
  requirePlayerMode(bot, '自動釣り')
  if (!(state.settings.installedMods || []).includes('autoFishing')) throw new Error('自動釣りが導入されていません。')
  if (!isModuleAssigned(bot.modules, 'autoFishing')) throw new Error('先に自動釣りModを割り当ててください。')
  const { agent } = getConnectedAgent(botId)
  if (bot.inventoryDropBusy || bot.inventoryMoveBusy) throw new Error('投棄またはインベントリ移動が終わるまで待ってください。')
  if (bot.itemUseBusy || bot.itemUseRunning || bot.containerSupplyBusy || bot.containerSupplyRunning) {
    throw new Error('アイテム使用またはコンテナ補充の実行中は自動釣りを開始できません。')
  }
  if (bot.autoFishingBusy) throw new Error('現在の釣り処理が終わるまで待ってください。')
  if (!findFishingRod(agent.inventory)) throw new Error('インベントリに釣竿（fishing_rod）がありません。')
  stopAutoFishing(bot, '再設定')
  bot.autoFishingRunning = true
  bot.autoFishingStatus = '開始準備中'
  pushLog(bot.label + ': 自動釣りを開始しました。', 'info', bot.id)
  publishModuleStatus(bot)
  void runAutoFishingCycle(bot)
  return publicBot(bot)
}

function scheduleBotModuleResume (bot, agent, isAutomaticReconnect) {
  clearTimeout(bot.moduleResumeTimer)
  bot.moduleResumeTimer = null
  const snapshot = bot.resumeModulesAfterReconnect
  if (!isAutomaticReconnect) {
    bot.resumeModulesAfterReconnect = null
    return false
  }
  if (!hasModuleResumeState(snapshot)) return false

  let attempts = 0
  const tryResume = async () => {
    bot.moduleResumeTimer = null
    if (bot.agent !== agent || bot.status !== 'connected' || bot.manualDisconnect) return
    attempts++
    try {
      if (snapshot.lookDirection) await setBotLookDirection(bot.id, snapshot.lookDirection)
      if (snapshot.itemUse) startBotItemUse(bot.id, snapshot.itemUseSlot)
      else if (snapshot.containerSupply) startContainerSupply(bot.id)
      else if (snapshot.autoFishing) startAutoFishing(bot.id)
      bot.resumeModulesAfterReconnect = null
      pushLog(`${bot.label}: 自動再接続前に動作していたModを再開しました。`, 'success', bot.id)
      publishBot(bot)
    } catch (error) {
      if (attempts < 4) {
        bot.moduleResumeTimer = setTimeout(tryResume, 1000)
        return
      }
      bot.resumeModulesAfterReconnect = null
      pushLog(`${bot.label}: 自動再接続後のMod再開に失敗しました: ${safeErrorMessage(error)}`, 'warning', bot.id)
      publishBot(bot)
    }
  }
  bot.moduleResumeTimer = setTimeout(tryResume, 1200)
  return true
}

module.exports = {
  scheduleBotModuleResume,
  setBotLookDirection,
  setBotModAssignment,
  setModInstallation,
  startAutoFishing,
  startBotItemUse,
  startContainerSupply,
  stopAutoFishing,
  stopBotItemUse,
  stopBotModules,
  stopContainerSupply,
  updateBotModules,
  useBotItemOnce
}
