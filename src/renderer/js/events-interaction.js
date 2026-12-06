'use strict'

chatInput.addEventListener('input', () => {
  sendChatButton.disabled = !selectedBot() || selectedBot().status !== 'connected' || !chatInput.value.trim()
})
chatInput.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault()
    chatForm.requestSubmit()
  }
})
chatForm.addEventListener('submit', async (event) => {
  event.preventDefault()
  const bot = selectedBot()
  const message = chatInput.value
  if (!bot) return showToast('チャットを送信するBotを選択してください。')
  if (!message.trim()) return
  sendChatButton.disabled = true
  try {
    await api.sendChat({ botId: bot.id, message })
    chatInput.value = ''
    renderChatPanel()
  } catch (error) {
    showToast(error.message || 'チャットを送信できませんでした。')
    renderChatPanel()
  }
})

inventorySelect.addEventListener('change', () => {
  const bot = selectedBot()
  const items = bot ? (state.inventoryByBot.get(bot.id) || []) : []
  const item = items.find(value => String(value.slot) === inventorySelect.value)
  if (item) {
    dropItemCount.max = String(item.count)
    dropItemCount.value = String(Math.min(Math.max(1, Number(dropItemCount.value) || 1), item.count))
  }
})
openInventoryDialogButton.addEventListener('click', () => {
  const bot = selectedBot()
  if (!bot || bot.status !== 'connected') return
  state.inventoryCursor = null
  renderInventoryDialog()
  if (!inventoryDialog.open) inventoryDialog.showModal()
})
document.getElementById('closeInventoryDialogButton').addEventListener('click', () => {
  state.inventoryCursor = null
  inventoryDialog.close()
})
inventoryDialog.addEventListener('cancel', event => {
  if (state.inventoryCursor) {
    event.preventDefault()
    state.inventoryCursor = null
    renderInventoryDialog()
  }
})
document.addEventListener('keydown', event => {
  if (!inventoryDialog.open || event.ctrlKey || event.altKey || event.metaKey) return
  if (/^[1-9]$/.test(event.key) && !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) {
    event.preventDefault()
    chooseHotbarSlot(Number(event.key) - 1)
  } else if (event.key === 'Escape' && state.inventoryCursor) {
    event.preventDefault()
    state.inventoryCursor = null
    renderInventoryDialog()
  }
})
importSkinButton.addEventListener('click', async () => {
  const bot = selectedBot()
  if (!bot) return
  importSkinButton.disabled = true
  try {
    const result = await api.importSkin(bot.id)
    if (result?.cancelled) return
    if (result?.bot) {
      state.bots.set(result.bot.id, result.bot)
      renderBots()
      renderBotModulesPanel(false)
      renderSkinPanel(result.bot)
    }
    if (result?.appliedLive) {
      showToast('PlayerSkinPacketを送信キューに追加しました（サーバー受理・表示は未確認）。')
    } else if (result?.applyError) {
      showToast('スキンは保存されましたが即時送信できませんでした: ' + result.applyError)
    } else {
      showToast('スキンを保存しました。次回ワールド参加後に自動適用します。')
    }
  } catch (error) {
    showToast(error.message || 'スキン素材を読み込めませんでした。')
  } finally {
    importSkinButton.disabled = !selectedBot() || selectedBot()?.modules?.skin?.assigned !== true
  }
})

skinHistoryButtons.addEventListener('click', async (event) => {
  const button = event.target.closest('button[data-skin-history-index]')
  const bot = selectedBot()
  if (!button || !bot || state.skinHistoryBusy) return
  const index = Number(button.dataset.skinHistoryIndex)
  state.skinHistoryBusy = true
  renderSkinPanel(bot)
  try {
    const result = await api.applySkinHistory({ botId: bot.id, index })
    if (result?.bot) {
      state.bots.set(result.bot.id, result.bot)
      renderBots()
      renderBotModulesPanel(false)
      renderSkinPanel(result.bot)
    }
    if (result?.appliedLive) showToast('最近使ったスキンのPlayerSkinPacketを送信キューに追加しました（サーバー受理は未確認）。')
    else if (result?.applyError) showToast('スキンは保存されましたが即時送信できませんでした: ' + result.applyError)
    else showToast('スキンを切り替えました。次回ワールド参加後に自動適用します。')
  } catch (error) {
    showToast(error.message || 'スキン履歴を適用できませんでした。')
  } finally {
    state.skinHistoryBusy = false
    renderSkinPanel(selectedBot())
  }
})

refreshInventoryButton.addEventListener('click', async () => {
  const bot = selectedBot()
  if (!bot) return
  refreshInventoryButton.disabled = true
  try {
    const snapshot = await api.getInventory(bot.id)
    storeInventorySnapshot(bot.id, snapshot)
    renderInventoryPanel()
  } catch (error) {
    showToast(error.message || 'インベントリを更新できませんでした。')
  } finally {
    refreshInventoryButton.disabled = false
  }
})
dropItemForm.addEventListener('submit', async (event) => {
  event.preventDefault()
  const bot = selectedBot()
  if (!bot) return showToast('操作するBotを選択してください。')
  const slot = Number(inventorySelect.value)
  const count = Number(dropItemCount.value)
  const item = (state.inventoryByBot.get(bot.id) || []).find(value => value.slot === slot)
  if (!item) return showToast('投げるアイテムを選択してください。')
  if (!Number.isInteger(count) || count < 1 || count > item.count) return showToast('投げる個数を確認してください。')
  const button = document.getElementById('dropItemButton')
  button.disabled = true
  dropAllItemsButton.disabled = true
  try {
    const snapshot = await api.tossItem({ botId: bot.id, slot, count })
    storeInventorySnapshot(bot.id, snapshot)
    renderInventoryPanel()
    showToast(`${item.displayName || item.name} を ${count} 個投げました。`)
  } catch (error) {
    showToast(error.message || 'アイテムを投げられませんでした。')
  } finally {
    renderInventoryPanel()
  }
})

dropAllItemsButton.addEventListener('click', async () => {
  const bot = selectedBot()
  if (!bot) return showToast('操作するBotを選択してください。')
  if (bot.status !== 'connected') return showToast('ワールド参加中のBotを選択してください。')
  const items = state.inventoryByBot.get(bot.id) || []
  const totalCount = items.reduce((sum, item) => sum + (Number.isInteger(item.count) ? item.count : 0), 0)
  if (!items.length || totalCount < 1) return showToast('投げるアイテムがありません。')
  const confirmed = window.confirm(
    `「${bot.label}」のメインインベントリとホットバーにあるすべてのアイテムを地面に投げます。\n\n対象：${items.length}スタック / ${totalCount}個\n防具・オフハンドは対象外です。\nこの操作は取り消せません。実行しますか？`
  )
  if (!confirmed) return

  dropAllItemsButton.disabled = true
  document.getElementById('dropItemButton').disabled = true
  try {
    const snapshot = await api.tossAllItems({ botId: bot.id })
    storeInventorySnapshot(bot.id, snapshot)
    renderInventoryPanel()
    showToast(`${snapshot.droppedStacks}スタック・${snapshot.droppedItems}個を投げました。`)
  } catch (error) {
    try {
      const snapshot = await api.getInventory(bot.id)
      storeInventorySnapshot(bot.id, snapshot)
    } catch {}
    showToast(error.message || 'すべて投げる操作に失敗しました。')
  } finally {
    renderInventoryPanel()
  }
})
