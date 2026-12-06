'use strict'

async function initialise () {
  let timeoutId
  const initial = await Promise.race([
    api.getState(),
    new Promise((_, reject) => {
      timeoutId = setTimeout(() => reject(new Error('メインプロセスから初期状態が返りませんでした（15秒）。診断ログの [app:get-state] を確認してください。')), 15000)
    })
  ]).finally(() => clearTimeout(timeoutId))
  if (!initial || !Array.isArray(initial.bots) || !Array.isArray(initial.servers) || !Array.isArray(initial.logs)) {
    throw new Error('メインプロセスから不完全な初期データが返されました。')
  }
  document.getElementById('versionText').textContent = initial.version || '不明'
  document.getElementById('appVersionText').textContent = initial.appVersion ? `v${initial.appVersion}` : '不明'
  state.servers = initial.servers
  state.installedMods = Array.isArray(initial.installedMods) ? initial.installedMods : []
  state.modCatalog = Array.isArray(initial.modCatalog) ? initial.modCatalog : []
  for (const bot of initial.bots) state.bots.set(bot.id, bot)
  for (const entry of initial.logs) appendLog(entry)
  scheduleLogScroll(true)
  const pendingAuth = (initial.pendingAuthCodes || [])[0]
  if (pendingAuth) {
    state.authUrl = pendingAuth.verificationUri
    authCode.textContent = pendingAuth.userCode || 'コードを確認してください'
    authBotLabel.textContent = `${pendingAuth.botLabel} の認証`
    document.getElementById('authDescription').textContent = pendingAuth.message || '表示されたコードをMicrosoftの認証ページに入力してください。'
    if (!authDialog.open) authDialog.showModal()
  }
  if (!initial.logs.length) logList.append(createElement('div', 'log-empty', 'ログはまだありません。Botを認証・参加させるとここに表示されます。'))
  renderServerProfiles()
  renderBots()
  renderModStore()
  renderBotModulesPanel(true)
  initializeDashboardLayout()
  loadSelectedBotData()
}

if (bridgeMissing) showStartupFailure('Electronのpreloadブリッジ window.botApp が存在しません。')
initialise().catch(showStartupFailure)
