'use strict'

function renderBotModulesPanel (refreshConfig = false) {
  const bot = selectedBot()
  const connected = bot?.status === 'connected'
  const playerMode = bot?.movementMode === 'player'
  const modules = bot?.modules || {}
  const items = bot ? (state.inventoryByBot.get(bot.id) || []) : []
  const moduleSelectedBot = document.getElementById('moduleSelectedBot')
  const supplyX = document.getElementById('supplyX')
  const supplyY = document.getElementById('supplyY')
  const supplyZ = document.getElementById('supplyZ')
  const supplyItemsList = document.getElementById('supplyItemsList')
  const supplyInterval = document.getElementById('supplyInterval')
  const moduleItemUseSelect = document.getElementById('moduleItemUseSelect')
  const installed = new Set(state.installedMods)
  const assigned = (id) => id === 'inventory'
    ? !!bot
    : installed.has(id) && modules[id]?.assigned === true

  if (!bot) moduleSelectedBot.textContent = 'Botを追加して選択してください。'
  else moduleSelectedBot.textContent = bot.label + ' · ' + (connected ? 'ワールド参加中' : (statusLabels[bot.status] || bot.status))

  const previousUseSlot = moduleItemUseSelect.value
  const selectedUseSlot = refreshConfig ? '' : previousUseSlot
  moduleItemUseSelect.replaceChildren()
  moduleItemUseSelect.append(new Option(items.length ? '使用するアイテムを選択…' : 'アイテムなし', ''))
  for (const item of items) {
    moduleItemUseSelect.append(new Option(chatSlotLabel(item.slot) + ' · ' + (item.displayName || item.name) + ' × ' + item.count, String(item.slot)))
  }
  moduleItemUseSelect.value = items.some(item => String(item.slot) === selectedUseSlot)
    ? selectedUseSlot
    : (items[0] ? String(items[0].slot) : '')

  const uniqueItems = new Map()
  for (const item of items) {
    if (!uniqueItems.has(item.name)) uniqueItems.set(item.name, item.displayName || item.name)
  }
  const supplyItemOptions = document.getElementById('supplyItemOptions')
  supplyItemOptions.replaceChildren()
  for (const [name, label] of uniqueItems) supplyItemOptions.append(new Option(label, name))
  if (refreshConfig) {
    const configured = modules.containerSupply?.items || (modules.containerSupply?.itemName ? [{ itemName: modules.containerSupply.itemName, targetCount: modules.containerSupply.targetCount || 64 }] : [])
    supplyItemsList.replaceChildren()
    for (const entry of configured.length ? configured : [{ itemName: '', targetCount: 64 }]) addSupplyItemRow(entry.itemName, entry.targetCount)
    document.getElementById('itemUseMode').value = modules.itemUse?.useMode === 'consume' ? 'consume' : 'activate'
    document.getElementById('itemUseInterval').value = String(modules.itemUse?.intervalMs || 1500)
    supplyX.value = modules.containerSupply?.x ?? ''
    supplyY.value = modules.containerSupply?.y ?? ''
    supplyZ.value = modules.containerSupply?.z ?? ''
    supplyInterval.value = String(modules.containerSupply?.intervalMs || 5000)
    document.getElementById('autoFishingBiteTimeout').value = String(modules.autoFishing?.biteTimeoutMs || 120000)
    document.getElementById('autoFishingRecastDelay').value = String(modules.autoFishing?.recastDelayMs || 1000)
    document.getElementById('lookDirectionYaw').value = String(modules.lookDirection?.yawDeg ?? 0)
    document.getElementById('lookDirectionPitch').value = String(modules.lookDirection?.pitchDeg ?? 0)
  }

  const status = bot?.moduleStatus || {}
  const descriptors = [
    { id: 'inventory', name: 'インベントリ管理', state: '所持品の確認・投棄', cardId: 'inventoryModuleCard' },
    { id: 'itemUse', name: 'アイテム使用', state: status.itemUse || '未実行', cardId: 'itemUseModuleCard', running: status.itemUseRunning === true },
    { id: 'containerSupply', name: 'コンテナ補充', state: status.containerSupply || '未実行', cardId: 'containerSupplyModuleCard', running: status.containerSupplyRunning === true },
    { id: 'autoFishing', name: '自動釣り', state: status.autoFishing || '未実行', cardId: 'autoFishingModuleCard', running: status.autoFishingRunning === true },
    { id: 'lookDirection', name: '視点変更', state: status.lookDirection || '未実行', cardId: 'lookDirectionModuleCard', running: false },
    { id: 'skin', name: 'スキン変更', state: bot?.skin?.name ? '適用素材：' + bot.skin.name : 'スキン素材未設定', cardId: 'skinModuleCard', running: false }
  ]
  const entries = descriptors.filter(entry => assigned(entry.id))
  if (!entries.some(entry => entry.id === state.selectedModId)) state.selectedModId = 'inventory'
  if (!entries.some(entry => entry.id === state.selectedModId)) state.selectedModId = entries[0]?.id || 'inventory'

  const summary = document.getElementById('selectedBotModSummary')
  const summaryCount = document.getElementById('selectedModCount')
  if (summary) {
    summary.replaceChildren()
    if (!bot) summary.append(createElement('div', 'server-empty', 'Botを選択してください。'))
    else if (!entries.length) summary.append(createElement('div', 'server-empty', '割り当て済みModはありません。Modを追加してください。'))
    else {
      for (const entry of entries) {
        const button = createElement('button', 'selected-mod-row' + (state.selectedModId === entry.id ? ' selected' : ''))
        button.type = 'button'
        button.setAttribute('aria-pressed', String(state.selectedModId === entry.id))
        const info = createElement('span', 'selected-mod-info')
        info.append(createElement('strong', '', entry.name), createElement('span', '', entry.state))
        const stateChip = createElement('span', entry.running ? 'mod-state running' : 'mod-state assigned', entry.running ? '実行中' : (entry.id === 'inventory' ? '標準搭載' : '割り当て済み'))
        button.title = entry.name + ' · ' + entry.state
        button.setAttribute('aria-label', entry.name + ' · ' + entry.state)
        button.append(info, stateChip)
        button.addEventListener('click', () => {
          if (state.selectedModId === entry.id) return
          state.selectedModId = entry.id
          renderBotModulesPanel(false)
        })
        summary.append(button)
      }
    }
    if (summaryCount) summaryCount.textContent = entries.length + '件'
  }

  const selectedId = state.selectedModId
  document.getElementById('modulePanel').hidden = !bot
  document.getElementById('inventoryModuleCard').hidden = selectedId !== 'inventory'
  document.getElementById('itemUseModuleCard').hidden = selectedId !== 'itemUse' || !assigned('itemUse')
  document.getElementById('containerSupplyModuleCard').hidden = selectedId !== 'containerSupply' || !assigned('containerSupply')
  document.getElementById('autoFishingModuleCard').hidden = selectedId !== 'autoFishing' || !assigned('autoFishing')
  document.getElementById('lookDirectionModuleCard').hidden = selectedId !== 'lookDirection' || !assigned('lookDirection')
  document.getElementById('skinModuleCard').hidden = selectedId !== 'skin' || !assigned('skin')
  document.getElementById('moduleSaveButton').hidden = selectedId === 'inventory' || selectedId === 'skin' || !bot

  const selectedName = descriptors.find(entry => entry.id === selectedId)?.name || 'インベントリ管理'
  moduleSelectedBot.textContent = bot ? bot.label + ' · ' + selectedName : 'Botを選択してください。'
  const inventoryActionNote = document.getElementById('inventoryActionNote')
  if (inventoryActionNote) inventoryActionNote.hidden = !connected || playerMode

  const itemUseAssigned = assigned('itemUse')
  const containerSupplyAssigned = assigned('containerSupply')
  const autoFishingAssigned = assigned('autoFishing')
  const lookDirectionAssigned = assigned('lookDirection')
  importSkinButton.disabled = !bot || !assigned('skin')
  document.getElementById('itemUseStatus').textContent = status.itemUse || '未実行'
  document.getElementById('containerSupplyStatus').textContent = status.containerSupply || '未実行'
  document.getElementById('autoFishingStatus').textContent = status.autoFishing || '未実行'
  document.getElementById('lookDirectionStatus').textContent = status.lookDirection || '未実行'

  document.getElementById('itemUseMode').disabled = !bot || !itemUseAssigned
  document.getElementById('itemUseInterval').disabled = !bot || !itemUseAssigned
  moduleItemUseSelect.disabled = !connected || !items.length || !itemUseAssigned || !playerMode
  document.getElementById('itemUseOnceButton').disabled = !connected || !itemUseAssigned || !moduleItemUseSelect.value || !playerMode
  document.getElementById('itemUseStartButton').disabled = !connected || !itemUseAssigned || !moduleItemUseSelect.value || !playerMode
  document.getElementById('itemUseStopButton').disabled = !bot || status.itemUseRunning !== true

  document.getElementById('addSupplyItemButton').disabled = !bot || !containerSupplyAssigned
  for (const input of [supplyX, supplyY, supplyZ, supplyInterval, ...supplyItemsList.querySelectorAll('input,button')]) {
    input.disabled = !bot || !containerSupplyAssigned
  }
  document.getElementById('supplySaveButton').disabled = !bot || !containerSupplyAssigned
  document.getElementById('supplyStartButton').disabled = !connected || !containerSupplyAssigned || !playerMode
  document.getElementById('supplyStopButton').disabled = !bot || status.containerSupplyRunning !== true

  document.getElementById('autoFishingBiteTimeout').disabled = !bot || !autoFishingAssigned
  document.getElementById('autoFishingRecastDelay').disabled = !bot || !autoFishingAssigned
  document.getElementById('autoFishingStartButton').disabled = !connected || !autoFishingAssigned || !playerMode
  document.getElementById('autoFishingStopButton').disabled = !bot || status.autoFishingRunning !== true

  document.getElementById('lookDirectionYaw').disabled = !bot || !lookDirectionAssigned
  document.getElementById('lookDirectionPitch').disabled = !bot || !lookDirectionAssigned
  document.getElementById('lookDirectionApplyButton').disabled = !connected || !lookDirectionAssigned || !playerMode
}

function addSupplyItemRow (itemName = '', targetCount = 64) {
  const list = document.getElementById('supplyItemsList')
  if (list.querySelectorAll('.supply-item-row').length >= 32) return showToast('補充アイテムは最大32種類まで登録できます。')
  const row = createElement('div', 'module-inline-fields supply-item-row')
  const nameLabel = createElement('label', 'field')
  nameLabel.append(createElement('span', '', 'アイテム名'))
  const name = document.createElement('input')
  name.type = 'text'; name.className = 'inventory-select'; name.placeholder = 'minecraft:stone'; name.setAttribute('list', 'supplyItemOptions'); name.value = itemName
  nameLabel.append(name)
  const countLabel = createElement('label', 'field')
  countLabel.append(createElement('span', '', '目標数'))
  const count = document.createElement('input')
  count.type = 'number'; count.min = '1'; count.max = '100000'; count.step = '1'; count.value = String(targetCount)
  countLabel.append(count)
  const remove = createElement('button', 'icon-button danger', '削除')
  remove.type = 'button'; remove.addEventListener('click', () => { row.remove(); if (!document.querySelector('#supplyItemsList .supply-item-row')) addSupplyItemRow() })
  row.append(nameLabel, countLabel, remove)
  list.append(row)
}

function renderModStore () {
  const target = document.getElementById('modCatalogList')
  target.replaceChildren()
  const bot = selectedBot()
  for (const mod of state.modCatalog) {
    const installed = state.installedMods.includes(mod.id)
    const assigned = !!bot && (mod.builtIn || bot.modules?.[mod.id]?.assigned === true)
    const card = createElement('article', 'mod-catalog-card')
    const top = createElement('div', 'mod-catalog-top')
    const title = createElement('div', 'mod-catalog-title')
    title.append(createElement('strong', '', mod.name), createElement('span', '', 'v' + mod.version + ' · ' + mod.category))
    const statusText = mod.builtIn ? '標準搭載' : (assigned ? 'このBotに割り当て済み' : (installed ? '導入済み' : '未導入'))
    const status = createElement('span', installed ? 'mod-installed' : 'mod-not-installed', statusText)
    top.append(title, status)
    const description = createElement('p', 'muted tiny', mod.description)
    const assignButton = createElement('button', assigned ? 'secondary-button' : 'primary-button',
      !bot ? 'Botを選択してください' : (mod.builtIn ? '標準搭載' : (assigned ? 'Botから外す' : (installed ? 'Botに追加' : '導入してBotに追加'))))
    assignButton.type = 'button'
    assignButton.disabled = !bot || !!mod.builtIn
    assignButton.addEventListener('click', async () => {
      const currentBot = selectedBot()
      if (!currentBot || mod.builtIn) return
      assignButton.disabled = true
      try {
        let updated
        if (installed) {
          updated = await api.setModAssignment({ botId: currentBot.id, modId: mod.id, assigned: !assigned })
          state.bots.set(updated.id, updated)
        } else {
          const result = await api.installMod({ botId: currentBot.id, modId: mod.id })
          state.installedMods = result.installedMods || []
          if (result.bot) state.bots.set(result.bot.id, result.bot)
        }
        renderModStore()
        renderBotModulesPanel(true)
        showToast(`Mod「${mod.name}」を${assigned ? 'Botから外しました' : 'Botに追加しました'}。`)
      } catch (error) {
        showToast(error.message || 'Modを変更できませんでした。')
      } finally {
        assignButton.disabled = false
      }
    })
    card.append(top, description, assignButton)
    if (installed && !mod.builtIn) {
      const uninstall = createElement('button', 'text-button mod-uninstall-button', 'このPCからアンインストール')
      uninstall.type = 'button'
      uninstall.addEventListener('click', async () => {
        if (!window.confirm(`Mod「${mod.name}」をこのPCからアンインストールしますか？\n\nすべてのBotから割り当てが解除されます。`)) return
        uninstall.disabled = true
        try {
          const result = await api.uninstallMod(mod.id)
          state.installedMods = result.installedMods || []
          renderModStore()
          renderBotModulesPanel(true)
          showToast(`Mod「${mod.name}」をアンインストールしました。`)
        } catch (error) {
          showToast(error.message || 'Modをアンインストールできませんでした。')
          uninstall.disabled = false
        }
      })
      card.append(uninstall)
    }
    target.append(card)
  }
  if (!state.modCatalog.length) target.append(createElement('p', 'server-empty', '利用可能なModはありません。'))
}

async function saveModulesFromForm () {
  const bot = selectedBot()
  if (!bot) throw new Error('設定するBotを選択してください。')
  const savedModules = bot.modules || {}
  const modules = {
    inventory: { assigned: true },
    itemUse: {
      assigned: savedModules.itemUse?.assigned === true,
      useMode: document.getElementById('itemUseMode').value,
      intervalMs: document.getElementById('itemUseInterval').value
    },
    containerSupply: {
      assigned: savedModules.containerSupply?.assigned === true,
      x: document.getElementById('supplyX').value,
      y: document.getElementById('supplyY').value,
      z: document.getElementById('supplyZ').value,
      items: Array.from(document.querySelectorAll('#supplyItemsList .supply-item-row')).map(row => ({
        itemName: row.querySelector('input[type=text]').value,
        targetCount: row.querySelector('input[type=number]').value
      })).filter(entry => entry.itemName.trim()),
      intervalMs: document.getElementById('supplyInterval').value
    },
    autoFishing: {
      assigned: savedModules.autoFishing?.assigned === true,
      biteTimeoutMs: document.getElementById('autoFishingBiteTimeout').value,
      recastDelayMs: document.getElementById('autoFishingRecastDelay').value
    },
    lookDirection: {
      assigned: savedModules.lookDirection?.assigned === true,
      yawDeg: document.getElementById('lookDirectionYaw').value,
      pitchDeg: document.getElementById('lookDirectionPitch').value
    },
    skin: { assigned: savedModules.skin?.assigned === true }
  }
  const updated = await api.updateModules({ botId: bot.id, modules })
  state.bots.set(updated.id, updated)
  renderBotModulesPanel(false)
  return updated
}
