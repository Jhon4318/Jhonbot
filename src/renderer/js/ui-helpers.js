'use strict'

function showToast (message) {
  toast.textContent = message
  toast.classList.add('visible')
  clearTimeout(state.toastTimer)
  state.toastTimer = setTimeout(() => toast.classList.remove('visible'), 3000)
}

function showStartupFailure (error) {
  const message = error instanceof Error ? error.message : String(error || '原因不明の初期化エラー')
  const version = document.getElementById('appVersionText')
  if (version) version.textContent = '起動エラー'
  const banner = document.getElementById('startupFailureBanner')
  if (banner) {
    banner.hidden = false
    banner.textContent = `初期化に失敗しました: ${message}  設定や認証情報を削除せず、診断ログを確認してください。`
  }
  const list = document.getElementById('logList')
  if (list && !list.querySelector('.startup-error-entry')) {
    list.append(createElement('div', 'log-entry error startup-error-entry', `画面初期化エラー: ${message}`))
  }
  console.error('Dashboard startup failed:', message)
}

window.addEventListener('error', (event) => {
  const version = document.getElementById('appVersionText')
  if (version?.textContent === '確認中') showStartupFailure(event.error || event.message)
})

window.addEventListener('unhandledrejection', (event) => {
  const reason = event.reason
  const detail = reason instanceof Error ? reason.message : (typeof reason === 'string' ? reason : '詳細不明の非同期エラー')
  console.error('Unhandled renderer promise rejection:', reason)
  if (document.getElementById('appVersionText')?.textContent === '確認中') showStartupFailure(detail)
  else showToast(`画面側の非同期エラー: ${detail}`)
  event.preventDefault()
})

// Number of rows one page of the Bot list and of the registered destinations shows. fitListRows() picks the
// largest value (2 to 6) at which the whole left column still fits in the window, by drawing and measuring.
let listRowLimit = 3
let listFitScheduled = false
let listFitRunning = false

function listPageSize () {
  return listRowLimit
}

function scheduleListFit () {
  if (listFitScheduled || listFitRunning) return
  listFitScheduled = true
  requestAnimationFrame(() => { listFitScheduled = false; fitListRows() })
}

function fitListRows () {
  const panel = document.querySelector('.management-panel')
  if (!panel || panel.clientHeight === 0) return
  listFitRunning = true
  try {
    const optimistic = Math.max(3, Math.min(6, Math.floor((window.innerHeight - 330) / 100)))
    for (let rows = optimistic; rows >= 2; rows--) {
      listRowLimit = rows
      renderBotRows()
      renderServerProfileRows()
      if (panel.scrollHeight <= panel.clientHeight + 1) break
    }
  } finally {
    listFitRunning = false
  }
}

function createElement (tag, className, text) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

let pendingGuestParentBotId = ''

function nextGuestSlotForParent (parentBotId) {
  const used = new Set(Array.from(state.bots.values())
    .filter(bot => bot.parentBotId === parentBotId)
    .map(bot => Number(bot.subClientId)))
  return [1, 2, 3].find(slot => !used.has(slot)) || null
}

function openGuestNameDialog (parentBot) {
  if (!parentBot?.id || guestNameDialog.open) return
  const slot = nextGuestSlotForParent(parentBot.id)
  if (slot == null) return showToast('この親Botには空いているゲスト枠がありません。')

  pendingGuestParentBotId = parentBot.id
  guestBotNameInput.value = ''
  guestBotNameInput.placeholder = `${parentBot.label} (${slot})`
  guestNameHint.textContent = `空欄なら「${parentBot.label} (${slot})」、名前を入力するとその名前になります。`
  guestNameError.textContent = ''
  guestNameError.hidden = true
  guestNameSubmitButton.disabled = false
  guestNameDialog.showModal()
  guestBotNameInput.focus()
}

function selectedBot () {
  return state.bots.get(state.selectedBotId) || null
}

function parentBotFor (bot) {
  if (!bot) return null
  return bot.parentBotId ? (state.bots.get(bot.parentBotId) || null) : bot
}

function rootBots () {
  return Array.from(state.bots.values()).filter(bot => !bot.parentBotId)
}

function currentBotFamily () {
  const parent = parentBotFor(selectedBot())
  if (!parent) return []
  const guests = Array.from(state.bots.values())
    .filter(bot => bot.parentBotId === parent.id)
    .sort((a, b) => (Number(a.subClientId) || 0) - (Number(b.subClientId) || 0))
  return [parent, ...guests]
}

function positionText (bot) {
  if (!bot?.position) return '位置情報待ち'
  const p = bot.position
  return `X ${p.x}  /  Y ${p.y}  /  Z ${p.z}`
}

let logScrollScheduled = false
let forceLogScrollScheduled = false

function scheduleLogScroll (force = false) {
  if (force) forceLogScrollScheduled = true
  if (logScrollScheduled) return
  logScrollScheduled = true
  requestAnimationFrame(() => {
    logScrollScheduled = false
    const shouldFollow = forceLogScrollScheduled || state.logAutoFollow
    forceLogScrollScheduled = false
    if (shouldFollow) logList.scrollTop = logList.scrollHeight
  })
}

logList.addEventListener('scroll', () => {
  const distance = logList.scrollHeight - logList.scrollTop - logList.clientHeight
  state.logAutoFollow = distance <= 44
})

function formatLogLine (value) {
  return String(value ?? '')
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replace(/\r?\n+/g, '  ·  ')
    .replace(/\s{2,}/g, ' ')
    .trim()
}

function appendLog (entry) {
  const distance = logList.scrollHeight - logList.scrollTop - logList.clientHeight
  if (distance <= 44) state.logAutoFollow = true
  const empty = logList.querySelector('.log-empty')
  if (empty) empty.remove()
  const fullMessage = formatLogLine(entry.message)
  const message = fullMessage
  const row = createElement('div', `log-entry ${entry.level || 'info'}`)
  const time = new Date(entry.at).toLocaleTimeString('ja-JP', { hour12: false })
  row.append(createElement('span', 'log-time', time), createElement('span', 'log-message', message))
  logList.append(row)
  while (logList.children.length > 300) logList.firstElementChild.remove()
  scheduleLogScroll()
}
