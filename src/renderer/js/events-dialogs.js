'use strict'

document.getElementById('copyCodeButton').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(authCode.textContent)
    showToast('認証コードをコピーしました。')
  } catch { showToast('コピーできませんでした。コードを選択してコピーしてください。') }
})

openAuthButton.addEventListener('click', async () => {
  try { await api.openAuthUrl(state.authUrl) } catch (error) { showToast(error.message) }
})
document.getElementById('closeAuthButton').addEventListener('click', () => authDialog.close())

function finishWorldSelection (requestId, sessionIndex) {
  if (!requestId) return
  api.selectWorldSession({ requestId, sessionIndex }).then(() => {
    state.pendingWorldRequestId = ''
    worldDialog.close()
  }).catch(error => showToast(error.message || 'ワールドを選択できませんでした。'))
}

document.getElementById('cancelWorldSelectionButton').addEventListener('click', () => {
  if (state.pendingWorldRequestId) api.cancelWorldSelection(state.pendingWorldRequestId).catch(() => {})
  state.pendingWorldRequestId = ''
  worldDialog.close()
})

document.getElementById('approveServerKeyButton').addEventListener('click', async () => {
  if (!state.pendingServerKeyRequestId) return
  const requestId = state.pendingServerKeyRequestId
  state.pendingServerKeyRequestId = ''
  try { await api.resolveServerKey({ requestId, approved: true }); serverKeyDialog.close() } catch (error) { showToast(error.message); serverKeyDialog.close() }
})
document.getElementById('denyServerKeyButton').addEventListener('click', async () => {
  if (!state.pendingServerKeyRequestId) return serverKeyDialog.close()
  const requestId = state.pendingServerKeyRequestId
  state.pendingServerKeyRequestId = ''
  try { await api.resolveServerKey({ requestId, approved: false }) } catch {}
  serverKeyDialog.close()
})
worldDialog.addEventListener('cancel', (event) => {
  event.preventDefault()
  document.getElementById('cancelWorldSelectionButton').click()
})
serverKeyDialog.addEventListener('cancel', (event) => {
  event.preventDefault()
  document.getElementById('denyServerKeyButton').click()
})
