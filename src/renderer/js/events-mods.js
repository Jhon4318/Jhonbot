'use strict'

async function saveAndUpdateModules () {
  try {
    await saveModulesFromForm()
    showToast('BotModの設定を保存しました。')
  } catch (error) {
    showToast(error.message || 'Mod設定を保存できませんでした。')
  }
}

document.getElementById('moduleSaveButton').addEventListener('click', saveAndUpdateModules)
document.getElementById('supplySaveButton').addEventListener('click', saveAndUpdateModules)

document.getElementById('itemUseOnceButton').addEventListener('click', async () => {
  const bot = selectedBot()
  if (!bot) return showToast('Botを選択してください。')
  const slot = Number(document.getElementById('moduleItemUseSelect').value)
  try {
    await saveModulesFromForm()
    await api.useItem({ botId: bot.id, slot })
  } catch (error) {
    showToast(error.message || 'アイテムを使用できませんでした。')
  }
})

document.getElementById('itemUseStartButton').addEventListener('click', async () => {
  const bot = selectedBot()
  if (!bot) return showToast('Botを選択してください。')
  const slot = Number(document.getElementById('moduleItemUseSelect').value)
  try {
    await saveModulesFromForm()
    const updated = await api.startItemUse({ botId: bot.id, slot })
    state.bots.set(updated.id, updated)
    renderBotModulesPanel(false)
    showToast('アイテム使用の連続使用を開始しました。')
  } catch (error) {
    showToast(error.message || '連続使用を開始できませんでした。')
  }
})

document.getElementById('itemUseStopButton').addEventListener('click', async () => {
  const bot = selectedBot()
  if (!bot) return
  try {
    const updated = await api.stopItemUse(bot.id)
    state.bots.set(updated.id, updated)
    renderBotModulesPanel(false)
    showToast('アイテム使用を停止しました。')
  } catch (error) { showToast(error.message || 'アイテム使用を停止できませんでした。') }
})

document.getElementById('supplyStartButton').addEventListener('click', async () => {
  const bot = selectedBot()
  if (!bot) return showToast('Botを選択してください。')
  try {
    await saveModulesFromForm()
    const updated = await api.startContainerSupply(bot.id)
    state.bots.set(updated.id, updated)
    renderBotModulesPanel(false)
    showToast('コンテナ補充を開始しました。')
  } catch (error) {
    showToast(error.message || 'コンテナ補充を開始できませんでした。')
  }
})

document.getElementById('addSupplyItemButton').addEventListener('click', () => addSupplyItemRow())

document.getElementById('autoFishingStartButton').addEventListener('click', async () => {
  const bot = selectedBot()
  if (!bot) return showToast('Botを選択してください。')
  try {
    await saveModulesFromForm()
    const updated = await api.startAutoFishing(bot.id)
    state.bots.set(updated.id, updated)
    renderBotModulesPanel(false)
    showToast('自動釣りを開始しました。')
  } catch (error) { showToast(error.message || '自動釣りを開始できませんでした。') }
})
document.getElementById('autoFishingStopButton').addEventListener('click', async () => {
  const bot = selectedBot()
  if (!bot) return
  try {
    const updated = await api.stopAutoFishing(bot.id)
    state.bots.set(updated.id, updated)
    renderBotModulesPanel(false)
    showToast('自動釣りを停止しました。')
  } catch (error) { showToast(error.message || '自動釣りを停止できませんでした。') }
})

document.getElementById('lookDirectionApplyButton').addEventListener('click', async () => {
  const bot = selectedBot()
  if (!bot) return showToast('Botを選択してください。')
  const yawDeg = document.getElementById('lookDirectionYaw').value
  const pitchDeg = document.getElementById('lookDirectionPitch').value
  try {
    const updated = await api.setLookDirection({ botId: bot.id, yawDeg, pitchDeg })
    state.bots.set(updated.id, updated)
    renderBotModulesPanel(false)
    showToast('指定した角度に視点を変更しました。')
  } catch (error) {
    showToast(error.message || 'Botの視点を変更できませんでした。')
  }
})

document.getElementById('supplyStopButton').addEventListener('click', async () => {
  const bot = selectedBot()
  if (!bot) return
  try {
    const updated = await api.stopContainerSupply(bot.id)
    state.bots.set(updated.id, updated)
    renderBotModulesPanel(false)
    showToast('コンテナ補充を停止しました。')
  } catch (error) { showToast(error.message || 'コンテナ補充を停止できませんでした。') }
})

gotoForm.addEventListener('submit', async (event) => {
  event.preventDefault()
  const bot = selectedBot()
  if (!bot) return showToast('操作するBotを選択してください。')
  releaseAllHeldInputs()
  const coordinates = {
    x: document.getElementById('gotoX').value,
    y: document.getElementById('gotoY').value,
    z: document.getElementById('gotoZ').value
  }
  try {
    await api.gotoBot({ botId: bot.id, coordinates })
    showToast('座標への移動を開始しました。')
  } catch (error) {
    showToast(error.message || '座標移動を開始できませんでした。')
  }
})
