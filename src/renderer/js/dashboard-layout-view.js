'use strict'

function initializeDashboardLayout () {
  guestNameForm.addEventListener('submit', async event => {
    event.preventDefault()
    const parentBotId = pendingGuestParentBotId
    const label = guestBotNameInput.value.trim()
    if (!parentBotId) {
      guestNameError.textContent = '親Botを特定できません。Bot一覧からやり直してください。'
      guestNameError.hidden = false
      return
    }
    if (label.length > 32) {
      guestNameError.textContent = '表示名は32文字以内で入力してください。'
      guestNameError.hidden = false
      guestBotNameInput.focus()
      return
    }

    guestNameSubmitButton.disabled = true
    guestBotNameInput.disabled = true
    guestNameError.textContent = ''
    guestNameError.hidden = true
    try {
      const added = await api.addGuestBot({ parentBotId, label })
      if (!added?.id) throw new Error('ゲストBotの追加結果を確認できませんでした。')
      state.bots.set(added.id, added)
      state.selectedBotId = added.id
      const parentIndex = rootBots().findIndex(bot => bot.id === parentBotId)
      state.botPage = Math.floor(Math.max(0, parentIndex) / 3)
      guestNameDialog.close()
      renderBots()
      renderBotModulesPanel(true)
      loadSelectedBotData()
      showToast('ゲストBotを追加しました。')
    } catch (error) {
      guestNameError.textContent = error.message || 'ゲストBotを追加できませんでした。'
      guestNameError.hidden = false
    } finally {
      guestNameSubmitButton.disabled = false
      guestBotNameInput.disabled = false
    }
  })
  document.getElementById('cancelGuestNameButton').addEventListener('click', () => guestNameDialog.close())
  guestNameDialog.addEventListener('close', () => { pendingGuestParentBotId = '' })

  const addBotPanel = document.getElementById('addBotFormPanel')
  const serverFormPanel = document.getElementById('serverFormPanel')
  document.getElementById('openAddBotFormButton').addEventListener('click', () => {
    serverFormPanel.hidden = true; addBotPanel.hidden = !addBotPanel.hidden
    if (!addBotPanel.hidden) document.getElementById('botLabel').focus()
  })
  document.getElementById('openAddServerFormButton').addEventListener('click', () => {
    if (!serverFormPanel.hidden) {
      serverFormPanel.hidden = true
      resetServerProfileForm()
      return
    }
    openServerProfileForm()
  })
  document.getElementById('closeAddBotFormButton').addEventListener('click', () => { addBotPanel.hidden = true })
  document.getElementById('closeServerFormButton').addEventListener('click', () => {
    serverFormPanel.hidden = true
    resetServerProfileForm()
  })
  const catalogDialog = document.getElementById('modCatalogDialog')
  document.getElementById('openModCatalogDialogButton').addEventListener('click', () => {
    renderModStore()
    if (!catalogDialog.open) catalogDialog.showModal()
  })
  document.getElementById('closeModCatalogDialogButton').addEventListener('click', () => catalogDialog.close())
  document.getElementById('botMovementMode').addEventListener('change', async (event) => {
    const bot = selectedBot()
    if (!bot) return
    releaseAllHeldInputs()
    const select = event.currentTarget
    select.disabled = true
    try {
      const updated = await api.setBotMovementMode({ botId: bot.id, movementMode: select.value })
      state.bots.set(updated.id, updated)
      renderBots()
      renderBotModulesPanel(false)
      renderControlPanel()
      renderModStore()
      showToast(updated.movementMode === 'player' ? 'プレイヤーモードに切り替えました。' : 'チャンク保持モードに切り替えました。')
    } catch (error) {
      showToast(error.message || 'Botの動作モードを変更できませんでした。')
      renderControlPanel()
    } finally {
      select.disabled = false
    }
  })
  document.getElementById('controlTargetSelect').addEventListener('change', async (event) => {
    const bot = selectedBot(); if (!bot || bot.isGuest) return
    const value = event.target.value
    const target = value.startsWith('server:') ? { type:'server', serverId:value.slice(7) } : { type:value || 'none' }
    try { const updated=await api.setBotTarget({botId:bot.id,target}); state.bots.set(bot.id,updated); renderBots(); showToast('接続先を更新しました。') }
    catch(error){showToast(error.message||'接続先を設定できませんでした。');renderControlPanel()}
  })
}
