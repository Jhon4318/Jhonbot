'use strict'

function chatSlotLabel (slot) {
  return slot >= 36 ? `ホットバー ${slot - 35}` : `インベントリ ${slot - 8}`
}

function renderChatPanel () {
  const wasAtBottom = chatMessages.scrollHeight - chatMessages.scrollTop - chatMessages.clientHeight < 42
  const bot = selectedBot()
  chatMessages.replaceChildren()
  const entries = bot ? (state.chatMessagesByBot.get(bot.id) || []) : []
  if (!entries.length) {
    chatMessages.append(createElement('div', 'chat-empty', bot ? 'チャット履歴はありません。' : 'Botを選択してください。'))
  } else {
    for (const entry of entries.slice(-150)) {
      const direction = entry.direction === 'outgoing' ? 'outgoing' : entry.direction === 'system' ? 'system' : 'incoming'
      const row = createElement('div', `chat-message ${direction}`)
      const meta = createElement('div', 'chat-message-meta')
      const time = new Date(entry.at).toLocaleTimeString('ja-JP', { hour12: false })
      const label = entry.direction === 'outgoing' ? '送信' : entry.direction === 'system' ? 'システム' : (entry.username || 'ワールド')
      meta.textContent = `${label} · ${time}`
      row.append(meta, createElement('div', 'chat-message-text', entry.message))
      chatMessages.append(row)
    }
  }
  if (wasAtBottom) chatMessages.scrollTop = chatMessages.scrollHeight
  const connected = bot?.status === 'connected'
  chatInput.disabled = !connected
  sendChatButton.disabled = !connected || !chatInput.value.trim()
}

function storeInventorySnapshot (botId, snapshot) {
  state.inventoryByBot.set(botId, Array.isArray(snapshot?.items) ? snapshot.items : [])
  state.inventoryGearByBot.set(botId, Array.isArray(snapshot?.gear) ? snapshot.gear : [])
  state.inventoryQuickBarByBot.set(botId, Number.isInteger(snapshot?.quickBarSlot) ? snapshot.quickBarSlot : 0)
  state.inventoryUpdatedAtByBot.set(botId, snapshot?.updatedAt || '')
}

function itemIconUrls (item) {
  return window.bedrockItemTextures?.getTextureUrls(item) || []
}

function makeInventorySlot (slot, item, options = {}) {
  const button = createElement('button', 'inventory-grid-slot')
  button.type = 'button'
  button.dataset.slot = String(slot)
  const gear = options.gear === true
  const hotbar = slot >= 36 && slot <= 44
  if (gear) button.classList.add('is-gear')
  if (!item) button.classList.add('is-empty')
  if (hotbar && state.inventoryQuickBarByBot.get(selectedBot()?.id) === slot - 36) button.classList.add('is-selected')
  const cursor = state.inventoryCursor
  const shownCount = item && cursor?.fromSlot === slot ? Math.max(0, item.count - cursor.count) : item?.count
  if (cursor?.fromSlot === slot) button.classList.add('is-cursor-source')
  const enchantmentLabels = Array.isArray(item?.enchantments) ? item.enchantments.map(enchantment => enchantment.label).filter(Boolean) : []
  button.title = item ? `${item.displayName || item.name} × ${shownCount} (slot ${slot})${enchantmentLabels.length ? '\n' + enchantmentLabels.join('\n') : ''}` : (options.label || `空きスロット ${slot}`)
  if (hotbar) button.append(createElement('span', 'inventory-slot-number', String(slot - 35)))
  if (item && shownCount > 0) {
    const icons = itemIconUrls(item)
    if (icons.length) {
      const image = document.createElement('img')
      const fallback = createElement('span', 'inventory-empty-label', String(item.displayName || item.name).slice(0, 7))
      image.alt = String(item.displayName || item.name)
      image.loading = 'lazy'
      let candidate = 0
      image.src = icons[candidate]
      image.addEventListener('error', () => {
        candidate++
        if (candidate < icons.length) image.src = icons[candidate]
        else { image.remove(); fallback.hidden = false }
      })
      fallback.hidden = true
      button.append(image, fallback)
    } else {
      button.append(createElement('span', 'inventory-empty-label', String(item.displayName || item.name).slice(0, 7)))
    }
    button.append(createElement('span', 'inventory-stack-count', shownCount > 1 ? String(shownCount) : ''))
    if (enchantmentLabels.length) button.append(createElement('span', 'inventory-enchantment-mark', '✦'))
  } else if (options.label) {
    button.append(createElement('span', 'inventory-empty-label', options.label))
  } else {
    button.append(createElement('span', 'inventory-empty-label', ''))
  }
  button.disabled = !selectedBot() || selectedBot().status !== 'connected' || gear || state.inventoryMovePending
  button.addEventListener('click', () => handleInventorySlotClick(slot, false))
  button.addEventListener('contextmenu', event => {
    event.preventDefault()
    handleInventorySlotClick(slot, true)
  })
  button.draggable = !!item && !gear && selectedBot()?.status === 'connected'
  button.addEventListener('dragstart', event => {
    if (!item || gear) { event.preventDefault(); return }
    event.dataTransfer.setData('text/plain', String(slot))
    event.dataTransfer.effectAllowed = 'move'
  })
  button.addEventListener('dragover', event => { if (!gear) event.preventDefault() })
  button.addEventListener('drop', event => {
    event.preventDefault()
    if (gear) return
    const fromSlot = Number(event.dataTransfer.getData('text/plain'))
    if (Number.isInteger(fromSlot)) commitInventoryMove(fromSlot, slot, null)
  })
  return button
}

function renderInventoryDialog () {
  if (!inventoryDialog) return
  const bot = selectedBot()
  const items = bot ? (state.inventoryByBot.get(bot.id) || []) : []
  const gear = bot ? (state.inventoryGearByBot.get(bot.id) || []) : []
  const connected = bot?.status === 'connected'
  const selected = bot ? (state.inventoryQuickBarByBot.get(bot.id) || 0) : 0
  const itemAt = slot => items.find(item => item.slot === slot) || null
  const gearAt = slot => gear.find(item => item.slot === slot) || null
  inventoryDialogTitle.textContent = bot ? `${bot.label}：インベントリ` : 'インベントリ'
  inventoryDialogStatus.textContent = !bot ? 'Botを選択してください。' : !connected ? 'Botがワールドに参加していません。' : 'スロットをクリックまたはドラッグして操作できます。'
  inventoryGearSlots.replaceChildren()
  const armorGroup = createElement('div', 'inventory-equipment-group')
  for (const [slot, label] of [[5, '頭'], [6, '胴'], [7, '脚'], [8, '足']]) armorGroup.append(makeInventorySlot(slot, gearAt(slot), { gear: true, label }))
  const offhandGroup = createElement('div', 'inventory-equipment-group')
  offhandGroup.append(makeInventorySlot(45, gearAt(45), { gear: true, label: '副手' }))
  inventoryGearSlots.append(armorGroup, offhandGroup)
  inventoryMainGrid.replaceChildren()
  for (let slot = 9; slot <= 35; slot++) inventoryMainGrid.append(makeInventorySlot(slot, itemAt(slot)))
  inventoryHotbarGrid.replaceChildren()
  for (let slot = 36; slot <= 44; slot++) inventoryHotbarGrid.append(makeInventorySlot(slot, itemAt(slot)))
  inventoryHotbarSelect.replaceChildren()
  for (let index = 0; index < 9; index++) {
    const select = createElement('button', 'hotbar-select-button' + (selected === index ? ' selected' : ''), String(index + 1))
    select.type = 'button'
    select.disabled = !connected
    select.title = `ホットバー ${index + 1} を選択`
    select.addEventListener('click', () => chooseHotbarSlot(index))
    inventoryHotbarSelect.append(select)
  }
  if (state.inventoryCursor?.botId === bot?.id && connected) {
    const source = itemAt(state.inventoryCursor.fromSlot)
    const name = source?.displayName || source?.name || 'アイテム'
    inventoryCursorStatus.textContent = `持っているアイテム：${name} × ${state.inventoryCursor.count} · 置くスロットをクリック（Escでキャンセル）`
  } else {
    inventoryCursorStatus.textContent = 'アイテムを選択してください。'
  }
}

async function handleInventorySlotClick (slot, rightClick) {
  const bot = selectedBot()
  if (!bot || bot.status !== 'connected' || state.inventoryMovePending) return
  if (slot < 9 || slot > 44) return
  const items = state.inventoryByBot.get(bot.id) || []
  const item = items.find(entry => entry.slot === slot)
  const cursor = state.inventoryCursor
  if (!cursor) {
    if (!item) return
    const amount = rightClick ? Math.max(1, Math.ceil(item.count / 2)) : item.count
    state.inventoryCursor = { botId: bot.id, fromSlot: slot, count: amount }
    renderInventoryDialog()
    return
  }
  if (cursor.fromSlot === slot) {
    state.inventoryCursor = null
    renderInventoryDialog()
    return
  }
  const source = items.find(entry => entry.slot === cursor.fromSlot)
  if (cursor.botId !== bot.id || !source || cursor.count < 1 || cursor.count > source.count) {
    state.inventoryCursor = null
    renderInventoryDialog()
    showToast('移動元インベントリが更新されました。もう一度選択してください。')
    return
  }
  if (item && cursor.count < source.count) {
    showToast('部分スタックは空きスロットにのみ置けます。')
    return
  }
  const amount = rightClick ? 1 : cursor.count
  state.inventoryMovePending = true
  renderInventoryDialog()
  try {
    const snapshot = await api.moveInventoryItem({ botId: bot.id, fromSlot: cursor.fromSlot, toSlot: slot, count: amount })
    storeInventorySnapshot(bot.id, snapshot)
    if (item && cursor.count === source.count) {
      state.inventoryCursor = { botId: bot.id, fromSlot: cursor.fromSlot, count: item.count }
    } else if (rightClick && cursor.count > 1) {
      state.inventoryCursor = { botId: bot.id, fromSlot: cursor.fromSlot, count: cursor.count - 1 }
    } else {
      state.inventoryCursor = null
    }
    renderInventoryPanel()
    renderInventoryDialog()
  } catch (error) {
    showToast(error.message || 'インベントリを移動できませんでした。')
    try { storeInventorySnapshot(bot.id, await api.getInventory(bot.id)) } catch {}
    state.inventoryCursor = null
    renderInventoryPanel()
    renderInventoryDialog()
  } finally {
    state.inventoryMovePending = false
    renderInventoryDialog()
  }
}

async function commitInventoryMove (fromSlot, toSlot, count) {
  const bot = selectedBot()
  if (!bot || bot.status !== 'connected' || state.inventoryMovePending) return
  if (fromSlot === toSlot || fromSlot < 9 || fromSlot > 44 || toSlot < 9 || toSlot > 44) return
  state.inventoryMovePending = true
  renderInventoryDialog()
  try {
    const snapshot = await api.moveInventoryItem({ botId: bot.id, fromSlot, toSlot, count })
    storeInventorySnapshot(bot.id, snapshot)
    state.inventoryCursor = null
    renderInventoryPanel()
    renderInventoryDialog()
  } catch (error) {
    showToast(error.message || 'インベントリを移動できませんでした。')
    try { storeInventorySnapshot(bot.id, await api.getInventory(bot.id)) } catch {}
    renderInventoryPanel()
  } finally {
    state.inventoryMovePending = false
    renderInventoryDialog()
  }
}

async function chooseHotbarSlot (slot) {
  const bot = selectedBot()
  if (!bot || bot.status !== 'connected') return
  try {
    const snapshot = await api.selectHotbarSlot({ botId: bot.id, slot })
    storeInventorySnapshot(bot.id, snapshot)
    renderInventoryPanel()
    renderInventoryDialog()
  } catch (error) {
    showToast(error.message || 'ホットバーを選択できませんでした。')
  }
}

function renderSkinPanel (bot) {
  const skin = bot?.skin
  importSkinButton.disabled = !bot || bot.modules?.skin?.assigned !== true

  skinHistoryButtons.replaceChildren()
  const recentSkins = Array.isArray(bot?.skinHistory) ? bot.skinHistory.slice(0, 3) : []
  skinHistoryButtons.hidden = recentSkins.length === 0
  recentSkins.forEach((entry, index) => {
    const button = createElement('button', 'secondary-button skin-history-button' + (index === 0 ? ' active' : ''),
      entry.name || `履歴 ${index + 1}`)
    button.type = 'button'
    button.dataset.skinHistoryIndex = String(index)
    button.title = `${entry.name || 'カスタムスキン'} · ${entry.width || '?'}×${entry.height || '?'} · ${entry.geometryId || '標準モデル'}`
    button.disabled = state.skinHistoryBusy || importSkinButton.disabled || index === 0
    if (index === 0) button.setAttribute('aria-current', 'true')
    skinHistoryButtons.append(button)
  })

  if (!skin) {
    skinPreviewImage.hidden = true
    skinPreviewPlaceholder.hidden = false
    skinName.textContent = 'スキン未設定'
    skinDetails.textContent = 'PNG・Geometry JSON・Animation JSON・SkinSteal BIN・MCpackに対応'
    skinStatus.textContent = bot ? 'スキン素材を読み込むと、このBotへ適用します。' : 'Botを選択してください。'
    return
  }
  skinPreviewImage.hidden = !skin.previewDataUrl
  skinPreviewImage.src = skin.previewDataUrl || ''
  skinPreviewPlaceholder.hidden = !!skin.previewDataUrl
  skinName.textContent = skin.name || 'カスタムスキン'
  skinDetails.textContent = `${skin.width}×${skin.height} · ${skin.geometryId || '標準モデル'}${skin.hasAnimation ? ' · Animationあり' : ''}${skin.hasCape ? ' · Capeあり' : ''}${skin.sourceFormat ? ' · ' + skin.sourceFormat : ''}`
  skinStatus.textContent = bot.skinFallbackActive
    ? 'サーバーが前回のカスタムスキンを拒否したため、現在は標準スキンです。別のスキンを選ぶと再試行します。'
    : bot.status === 'connected'
      ? '接続を維持したままPlayerSkinパケットで変更します。4D表示は参加先サーバーの対応状況に依存します。'
      : 'スキンは保存済みです。次回ワールド参加後にPlayerSkinパケットで自動適用します。'
}

function renderInventoryPanel () {
  const bot = selectedBot()
  const connected = bot?.status === 'connected'
  const playerMode = bot?.movementMode === 'player'
  const items = bot ? (state.inventoryByBot.get(bot.id) || []) : []
  const updatedAt = bot ? state.inventoryUpdatedAtByBot.get(bot.id) : null
  inventoryList.replaceChildren()
  inventorySelect.replaceChildren()

  if (!bot) {
    inventoryStatus.textContent = 'Botを選択してください。'
    inventoryList.append(createElement('div', 'inventory-empty', '表示できるインベントリはありません。'))
    inventorySelect.append(new Option('アイテムなし', ''))
  } else if (!connected) {
    inventoryStatus.textContent = 'ワールド参加中のBotを選択すると取得できます。'
    inventoryList.append(createElement('div', 'inventory-empty', 'Botがワールドに参加していません。'))
    inventorySelect.append(new Option('アイテムなし', ''))
  } else {
    inventoryStatus.textContent = updatedAt
      ? `最終取得：${new Date(updatedAt).toLocaleTimeString('ja-JP', { hour12: false })}`
      : 'インベントリを取得しています…'
    if (!items.length) inventoryList.append(createElement('div', 'inventory-empty', 'アイテムがないか、サーバーからの同期を待っています。'))
    for (const item of items.slice(0, 6)) {
      const row = createElement('div', 'inventory-item-row')
      const info = createElement('div', 'inventory-item-info')
      info.append(createElement('span', 'inventory-item-name', item.displayName || item.name))
      const enchantments = Array.isArray(item.enchantments) ? item.enchantments.map(enchantment => enchantment.label).filter(Boolean) : []
      if (enchantments.length) info.append(createElement('span', 'inventory-item-enchantments', enchantments.join(' · ')))
      row.append(createElement('span', 'inventory-slot', chatSlotLabel(item.slot)), info, createElement('strong', 'inventory-item-count', `× ${item.count}`))
      inventoryList.append(row)
    }
    if (items.length > 6) inventoryList.append(createElement('div', 'inventory-empty', `ほか ${items.length - 6} 種類は画像表示で確認できます。`))
    for (const item of items) inventorySelect.append(new Option(`${chatSlotLabel(item.slot)} · ${item.displayName || item.name}${item.enchantments?.length ? ' · ' + item.enchantments.map(enchantment => enchantment.label).join(' / ') : ''} × ${item.count}`, String(item.slot)))
    if (!items.length) inventorySelect.append(new Option('アイテムなし', ''))
  }

  const previousSlot = inventorySelect.value
  const wantedSlot = items.some(item => String(item.slot) === previousSlot) ? previousSlot : (items[0] ? String(items[0].slot) : '')
  inventorySelect.value = wantedSlot
  const selectedItem = items.find(item => String(item.slot) === wantedSlot)
  if (selectedItem) {
    dropItemCount.max = String(selectedItem.count)
    const currentCount = Number(dropItemCount.value)
    if (!Number.isInteger(currentCount) || currentCount < 1 || currentCount > selectedItem.count) dropItemCount.value = '1'
  } else {
    dropItemCount.max = '1'
    dropItemCount.value = '1'
  }
  inventorySelect.disabled = !connected || !items.length
  dropItemCount.disabled = !connected || !items.length
  document.getElementById('dropItemButton').disabled = !connected || !items.length
  dropAllItemsButton.disabled = !connected || !items.length
  openInventoryDialogButton.disabled = !connected
  refreshInventoryButton.disabled = !connected
  const inventoryActionNote = document.getElementById('inventoryActionNote')
  if (inventoryActionNote) inventoryActionNote.hidden = !connected || playerMode
  renderInventoryDialog()
  renderSkinPanel(bot)
}
