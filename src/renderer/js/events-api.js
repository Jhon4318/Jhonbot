'use strict'

api.onBotUpdated((bot) => {
  const previous = state.bots.get(bot.id)
  state.bots.set(bot.id, bot)
  if (previous?.status === 'connected' && bot.status !== 'connected') clearToggledControls(bot.id, false)
  renderBots()
  if (bot.id === state.selectedBotId) {
    renderBotModulesPanel(false)
    renderControlPanel()
    if (previous?.status !== bot.status) loadSelectedBotData()
  }
})
api.onBotRemoved((botId) => {
  const removedBot = state.bots.get(botId)
  state.bots.delete(botId)
  state.chatMessagesByBot.delete(botId)
  state.toggledControlsByBot.delete(botId)
  state.inventoryByBot.delete(botId)
  state.inventoryUpdatedAtByBot.delete(botId)
  state.inventoryGearByBot.delete(botId)
  state.inventoryQuickBarByBot.delete(botId)
  if (state.selectedBotId === botId) {
    state.selectedBotId = removedBot?.parentBotId && state.bots.has(removedBot.parentBotId)
      ? removedBot.parentBotId
      : ''
  }
  renderBots()
  renderBotModulesPanel(true)
  loadSelectedBotData()
})
api.onLog(appendLog)
api.onChatMessage((entry) => {
  const list = state.chatMessagesByBot.get(entry.botId) || []
  list.push(entry)
  if (list.length > 150) list.splice(0, list.length - 150)
  state.chatMessagesByBot.set(entry.botId, list)
  if (entry.botId === state.selectedBotId) renderChatPanel()
})
api.onInventoryUpdated((snapshot) => {
  storeInventorySnapshot(snapshot.botId, snapshot)
  if (snapshot.botId === state.selectedBotId) renderInventoryPanel()
})
api.onServersUpdated((servers) => {
  state.servers = Array.isArray(servers) ? servers : []
  renderServerProfiles()
  renderBots()
})
api.onModsUpdated((info) => {
  state.installedMods = Array.isArray(info?.installedMods) ? info.installedMods : []
  state.modCatalog = Array.isArray(info?.modCatalog) ? info.modCatalog : state.modCatalog
  renderModStore()
  renderBotModulesPanel(true)
})
api.onWorldSessions((info) => {
  state.pendingWorldRequestId = info.requestId
  document.getElementById('worldDialogTitle').textContent = `${info.botLabel}：参加するワールドを選択`
  document.getElementById('worldDialogDescription').textContent = 'Xboxアカウントから取得した参加可能なワールドです。'
  worldChoices.replaceChildren()
  for (const session of info.sessions || []) {
    const button = createElement('button', 'world-choice-button')
    button.type = 'button'
    button.append(createElement('strong', '', session.label), createElement('span', '', session.details || ''))
    button.addEventListener('click', () => finishWorldSelection(info.requestId, Number(session.id)))
    worldChoices.append(button)
  }
  if (!info.sessions?.length) worldChoices.append(createElement('div', 'server-empty', '参加可能なワールドが見つかりませんでした。'))
  if (!worldDialog.open) worldDialog.showModal()
})
api.onServerKeyApproval((info) => {
  state.pendingServerKeyRequestId = info.requestId
  document.getElementById('serverKeyOrigin').textContent = info.origin
  document.getElementById('serverKeyFingerprint').textContent = info.fingerprint
  document.getElementById('serverKeyDescription').textContent = info.previouslyTrusted
    ? 'この接続元では以前に信頼した鍵とは異なる公開鍵が提示されました。サーバー側の構成変更やアカウントごとの接続先振り分けなどで起こる場合があります。接続先を確認し、心当たりがある場合のみ追加で信頼してください。承認しても、以前の鍵は削除されません。'
    : 'この接続先が提示した公開鍵です。初めて接続するサーバーなので、信頼する場合のみ承認してください。承認すると、このPCに鍵の指紋を保存し、次回以降は同じ鍵であることを確認します。'
  document.getElementById('approveServerKeyButton').textContent = info.previouslyTrusted ? 'この鍵を追加で信頼する' : 'この鍵を信頼する'
  if (!serverKeyDialog.open) serverKeyDialog.showModal()
})
api.onAuthCode((info) => {
  state.authUrl = info.verificationUri
  authCode.textContent = info.userCode || 'コードを確認してください'
  authBotLabel.textContent = `${info.botLabel} の認証`
  document.getElementById('authDescription').textContent = info.message || '表示されたコードをMicrosoftの認証ページに入力してください。認証中はワールドへ参加しません。'
  if (!authDialog.open) authDialog.showModal()
})
