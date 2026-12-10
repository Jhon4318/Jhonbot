'use strict'

async function loadSelectedBotData () {
  const bot = selectedBot()
  renderChatPanel()
  renderInventoryPanel()
  if (!bot) return
  const botId = bot.id
  api.getChatHistory(botId).then(messages => {
    if (state.selectedBotId !== botId) return
    state.chatMessagesByBot.set(botId, Array.isArray(messages) ? messages : [])
    renderChatPanel()
  }).catch(error => {
    if (state.selectedBotId === botId) showToast(error.message || 'チャット履歴を取得できませんでした。')
  })
  if (!bot || bot.status !== 'connected') {
    storeInventorySnapshot(botId, { items: [], gear: [], quickBarSlot: 0 })
    state.inventoryUpdatedAtByBot.delete(botId)
    renderInventoryPanel()
    return
  }
  api.getInventory(botId).then(snapshot => {
    if (state.selectedBotId !== botId) return
    storeInventorySnapshot(botId, snapshot)
    renderInventoryPanel()
  }).catch(error => {
    if (state.selectedBotId !== botId) return
    storeInventorySnapshot(botId, { items: [], gear: [], quickBarSlot: 0 })
    renderInventoryPanel()
    showToast(error.message || 'インベントリを取得できませんでした。')
  })
}

function renderPanelPager (container, currentPage, pageCount, onChange) {
  container.replaceChildren()
  if (pageCount <= 1) return
  const previous = createElement('button', '', '前へ')
  previous.type = 'button'
  previous.disabled = currentPage <= 0
  previous.addEventListener('click', () => onChange(currentPage - 1))
  const next = createElement('button', '', '次へ')
  next.type = 'button'
  next.disabled = currentPage >= pageCount - 1
  next.addEventListener('click', () => onChange(currentPage + 1))
  container.append(previous, createElement('span', '', `${currentPage + 1} / ${pageCount}`), next)
}

function resetServerProfileForm () {
  state.editingServerId = ''
  document.getElementById('serverLabel').value = ''
  document.getElementById('serverHost').value = ''
  document.getElementById('serverPort').value = '19132'
  document.getElementById('serverMode').value = 'auto'
  document.getElementById('serverSignallingUrl').value = ''
  document.getElementById('serverFormLabel').textContent = '接続先を登録'
  document.getElementById('serverFormTitle').textContent = '接続先を登録'
  serverForm.querySelector('button[type="submit"]').textContent = '接続先を登録'
}

function openServerProfileForm (server = null) {
  const panel = document.getElementById('serverFormPanel')
  document.getElementById('addBotFormPanel').hidden = true
  state.editingServerId = server?.id || ''
  document.getElementById('serverLabel').value = server?.label || ''
  document.getElementById('serverHost').value = server?.host || ''
  document.getElementById('serverPort').value = String(server?.port || 19132)
  document.getElementById('serverMode').value = server?.mode || 'auto'
  document.getElementById('serverSignallingUrl').value = server?.signallingUrl || ''
  const editing = Boolean(server)
  document.getElementById('serverFormLabel').textContent = editing ? '接続先を編集' : '接続先を登録'
  document.getElementById('serverFormTitle').textContent = editing ? '接続先を編集' : '接続先を登録'
  serverForm.querySelector('button[type="submit"]').textContent = editing ? '変更を保存' : '接続先を登録'
  panel.hidden = false
  document.getElementById('serverLabel').focus()
}

function renderServerProfiles () {
  renderServerProfileRows()
  scheduleListFit()
}

function renderServerProfileRows () {
  serverProfileList.replaceChildren()
  serverProfileFooter.replaceChildren()
  if (!state.servers.length) {
    serverProfileList.append(createElement('div', 'server-empty', '接続先はまだ登録されていません。「接続先追加」またはThe Hiveプリセットから登録してください。'))
    return
  }
  const pageSize = listPageSize()
  const pageCount = Math.max(1, Math.ceil(state.servers.length / pageSize))
  state.serverPage = Math.min(state.serverPage, pageCount - 1)
  const pageServers = state.servers.slice(state.serverPage * pageSize, (state.serverPage + 1) * pageSize)
  for (const server of pageServers) {
    const row = createElement('div', 'server-profile-row')
    const info = createElement('div', 'server-profile-info')
    const configuredModeLabel = server.mode === 'http' ? 'NetherNet HTTP' : (server.mode === 'raknet' ? 'RakNet' : '自動判定')
    const successfulModeLabels = { raknet: 'RakNet', 'nethernet-http': 'NetherNet HTTP', 'nethernet-lan': 'NetherNet LAN' }
    const successfulModeLabel = successfulModeLabels[server.lastSuccessfulMode] || ''
    const successfulAt = server.lastSuccessfulAt ? new Date(server.lastSuccessfulAt).toLocaleString() : ''
    const historyLabel = successfulModeLabel
      ? ` · 前回成功: ${successfulModeLabel}${successfulAt ? `（${successfulAt}）` : ''}`
      : ''
    info.append(
      createElement('strong', 'server-profile-name', server.label),
      createElement('span', 'server-profile-address', `${server.host}:${server.port} · ${configuredModeLabel}${historyLabel}`)
    )
    const actions = createElement('div', 'server-profile-actions')
    const edit = createElement('button', 'secondary-button edit-server-button', '編集')
    edit.type = 'button'
    edit.addEventListener('click', () => openServerProfileForm(server))
    actions.append(edit)
    if (server.mode !== 'raknet') {
      const resetKey = createElement('button', 'secondary-button reset-server-key-button', '鍵をリセット')
      resetKey.type = 'button'
      resetKey.title = 'このPCに保存したサーバー公開鍵の信頼情報を削除し、次回接続時に再確認します。'
      resetKey.addEventListener('click', async () => {
        const confirmed = window.confirm(
          `「${server.label}」のサーバー鍵の信頼情報をリセットしますか？\n\n次回接続時に新しい公開鍵の確認画面が表示されます。Microsoft / Xboxのログイン情報は削除されません。`
        )
        if (!confirmed) return
        resetKey.disabled = true
        try {
          const result = await api.resetServerKey(server.id)
          showToast(result.reset
            ? 'サーバー鍵をリセットしました。次回接続時に新しい鍵を確認してください。'
            : 'この接続先には保存済みのサーバー鍵がありません。')
        } catch (error) {
          showToast(error.message || 'サーバー鍵をリセットできませんでした。')
        } finally {
          resetKey.disabled = false
        }
      })
      actions.append(resetKey)
    }
    const remove = createElement('button', 'icon-button danger', '削除')
    remove.type = 'button'
    remove.addEventListener('click', async () => {
      try { await api.removeServer(server.id) } catch (error) { showToast(error.message || '接続先を削除できませんでした。') }
    })
    actions.append(remove)
    row.append(info, actions)
    serverProfileList.append(row)
  }
  renderPanelPager(serverProfileFooter, state.serverPage, pageCount, (page) => {
    state.serverPage = page
    renderServerProfiles()
  })
}

function selectBot (botId) {
  if (!botId || botId === state.selectedBotId) return
  releaseAllHeldInputs(); clearToggledControls(state.selectedBotId, true); state.inventoryCursor = null; state.selectedBotId=botId; state.selectedModId='inventory'; renderBots(); renderBotModulesPanel(true); renderModStore(); loadSelectedBotData()
}
function renderBots () {
  renderBotRows()
  scheduleListFit()
}

function renderBotRows () {
  botList.replaceChildren()
  const values = rootBots()
  const currentParent = parentBotFor(selectedBot())
  if (!currentParent || !values.some(bot => bot.id === currentParent.id)) {
    state.selectedBotId = values[0]?.id || ''
  }
  const selectedParentId = parentBotFor(selectedBot())?.id || ''
  emptyState.hidden=values.length>0
  document.getElementById('botCount').textContent=String(values.length)
  document.getElementById('onlineCount').textContent=String(values.filter(bot=>bot.status==='connected').length)
  document.getElementById('botListLabel').textContent=`${values.length} BOTS`
  botListFooter.replaceChildren()
  const pageSize=listPageSize(), pageCount=Math.max(1,Math.ceil(values.length/pageSize))
  state.botPage=Math.min(state.botPage,pageCount-1)
  const visibleBots=values.slice(state.botPage*pageSize,(state.botPage+1)*pageSize)
  for (const bot of visibleBots) {
    const card = createElement('article', 'bot-card management-bot-card' + (bot.id === selectedParentId ? ' selected' : ''))
    card.tabIndex = 0
    card.setAttribute('role', 'button')
    card.setAttribute('aria-selected', String(bot.id === selectedParentId))
    card.addEventListener('click', event => { if (!event.target.closest('button')) selectBot(bot.id) })
    card.addEventListener('keydown', event => {
      if ((event.key === 'Enter' || event.key === ' ') && !event.target.closest('button')) {
        event.preventDefault()
        selectBot(bot.id)
      }
    })

    const main = createElement('div', 'bot-main')
    const avatar = createElement('div', 'bot-avatar', bot.label.slice(0, 1).toUpperCase())
    const info = createElement('div')
    info.append(createElement('div', 'bot-name', bot.label))
    main.append(avatar, info)

    const statuses = createElement('div', 'bot-status-stack')
    statuses.append(
      createElement('span', 'status account-status ' + (bot.accountStatus || 'unverified'),
        accountStatusLabels[bot.accountStatus] || 'Xbox未確認'),
      createElement('span', 'status ' + bot.status, statusLabels[bot.status] || bot.status)
    )

    const actions = createElement('div', 'bot-actions management-bot-actions')
    const busy = bot.connectionActive || bot.status === 'connected' || ['connecting', 'joining', 'reconnecting'].includes(bot.status)
    const remove = createElement('button', 'icon-button danger', '削除')
    remove.type = 'button'
    remove.disabled = bot.accountStatus === 'authenticating' || busy
    remove.addEventListener('click', async event => {
      event.stopPropagation()
      const message = bot.label + 'と、このアカウントに追加したゲストBotを削除しますか？'
      if (!window.confirm(message)) return
      if (state.selectedBotId === bot.id) releaseAllHeldInputs()
      try { await api.removeBot(bot.id) } catch (error) { showToast(error.message) }
    })
    actions.append(remove)

    const line = createElement('div', 'management-bot-mainline compact-bot-row')
    line.append(main, statuses, actions)
    card.append(line)
    if (bot.accountError || bot.lastError) card.title = [bot.accountError, bot.lastError].filter(Boolean).join('\\n')
    botList.append(card)
  }
  renderPanelPager(botListFooter,state.botPage,pageCount,page=>{state.botPage=page;renderBots()})
  renderControlPanel()
}
