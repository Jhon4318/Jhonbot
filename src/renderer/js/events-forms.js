'use strict'

form.addEventListener('submit', async (event) => {
  event.preventDefault()
  const submit = form.querySelector('button[type="submit"]')
  submit.disabled = true
  try {
    const bot = await api.addBot({ label: document.getElementById('botLabel').value })
    state.bots.set(bot.id, bot)
    state.selectedBotId = bot.id
    state.botPage = Math.floor(Math.max(0, rootBots().length - 1) / 3)
    renderBots()
    renderBotModulesPanel(true)
    document.getElementById('botLabel').value = ''
    document.getElementById('addBotFormPanel').hidden = true
    renderBotModulesPanel(true)
    loadSelectedBotData()
    showToast('Botを追加しました。次にアカウント認証を行い、参加先を選択してください。')
  } catch (error) {
    showToast(error.message || 'Botを追加できませんでした。')
  } finally {
    submit.disabled = false
  }
})

serverForm.addEventListener('submit', async (event) => {
  event.preventDefault()
  const submit = serverForm.querySelector('button[type="submit"]')
  const editingServerId = state.editingServerId
  submit.disabled = true
  try {
    const payload = {
      label: document.getElementById('serverLabel').value,
      host: document.getElementById('serverHost').value,
      port: document.getElementById('serverPort').value,
      mode: document.getElementById('serverMode').value,
      signallingUrl: document.getElementById('serverSignallingUrl').value
    }
    const profile = editingServerId
      ? await api.updateServer({ ...payload, serverId: editingServerId })
      : await api.addServer(payload)
    const existingIndex = state.servers.findIndex(item => item.id === profile.id)
    if (existingIndex >= 0) state.servers[existingIndex] = profile
    else state.servers.push(profile)
    state.serverPage = Math.max(0, Math.ceil(state.servers.length / 3) - 1)
    renderServerProfiles()
    renderBots()
    document.getElementById('serverFormPanel').hidden = true
    resetServerProfileForm()
    showToast(editingServerId
      ? `接続先「${profile.label}」を更新しました。既に接続中のBotは次回接続から新しい設定を使用します。`
      : `接続先「${profile.label}」を登録しました。各Botの参加先から選べます。`)
  } catch (error) {
    showToast(error.message || (editingServerId ? '接続先を更新できませんでした。' : '接続先を登録できませんでした。'))
  } finally {
    submit.disabled = false
  }
})

document.getElementById('addHivePresetButton').addEventListener('click', async () => {
  try {
    const profile = await api.addHivePreset()
    if (!state.servers.some(item => item.id === profile.id)) state.servers.push(profile)
    renderServerProfiles()
    renderBots()
    showToast('The Hive（アジア）を登録しました。')
  } catch (error) { showToast(error.message || 'The Hiveを登録できませんでした。') }
})

controlBotSelect.addEventListener('change', () => {
  releaseAllHeldInputs()
  selectBot(controlBotSelect.value)
})
