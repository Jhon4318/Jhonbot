'use strict'

const bridgeMissing = !window.botApp
const api = window.botApp || new Proxy({}, {
  get (_target, property) {
    if (property === 'then') return undefined
    if (String(property).startsWith('on')) return () => {}
    return () => Promise.reject(new Error('Electronの画面連携機能を読み込めませんでした。アプリを終了せず、診断ログを確認してください。'))
  }
})
const botList = document.getElementById('botList')
const emptyState = document.getElementById('emptyState')
const logList = document.getElementById('logList')
const form = document.getElementById('addBotForm')
const serverProfileList = document.getElementById('serverProfileList')
const serverProfileFooter = document.getElementById('serverProfileFooter')
const botListFooter = document.getElementById('botListFooter')
const serverForm = document.getElementById('serverForm')
const authDialog = document.getElementById('authDialog')
const authCode = document.getElementById('authCode')
const authBotLabel = document.getElementById('authBotLabel')
const openAuthButton = document.getElementById('openAuthButton')
const toast = document.getElementById('toast')
const controlBotSelect = document.getElementById('controlBotSelect')
const selectedBotInfo = document.getElementById('selectedBotInfo')
const movementStatus = document.getElementById('movementStatus')
const pathfinderNote = document.getElementById('pathfinderNote')
const gotoForm = document.getElementById('gotoForm')
const worldDialog = document.getElementById('worldDialog')
const worldChoices = document.getElementById('worldChoices')
const guestNameDialog = document.getElementById('guestNameDialog')
const guestNameForm = document.getElementById('guestNameForm')
const guestBotNameInput = document.getElementById('guestBotNameInput')
const guestNameHint = document.getElementById('guestNameHint')
const guestNameError = document.getElementById('guestNameError')
const guestNameSubmitButton = document.getElementById('submitGuestNameButton')
const serverKeyDialog = document.getElementById('serverKeyDialog')
const chatMessages = document.getElementById('chatMessages')
const chatForm = document.getElementById('chatForm')
const chatInput = document.getElementById('chatInput')
const sendChatButton = document.getElementById('sendChatButton')
const inventoryList = document.getElementById('inventoryList')
const inventoryStatus = document.getElementById('inventoryStatus')
const inventorySelect = document.getElementById('inventorySelect')
const dropItemCount = document.getElementById('dropItemCount')
const dropAllItemsButton = document.getElementById('dropAllItemsButton')
const dropItemForm = document.getElementById('dropItemForm')
const refreshInventoryButton = document.getElementById('refreshInventoryButton')
const openInventoryDialogButton = document.getElementById('openInventoryDialogButton')
const inventoryDialog = document.getElementById('inventoryDialog')
const inventoryDialogTitle = document.getElementById('inventoryDialogTitle')
const inventoryDialogStatus = document.getElementById('inventoryDialogStatus')
const inventoryGearSlots = document.getElementById('inventoryGearSlots')
const inventoryMainGrid = document.getElementById('inventoryMainGrid')
const inventoryHotbarGrid = document.getElementById('inventoryHotbarGrid')
const inventoryHotbarSelect = document.getElementById('inventoryHotbarSelect')
const inventoryCursorStatus = document.getElementById('inventoryCursorStatus')
const importSkinButton = document.getElementById('importSkinButton')
const skinHistoryButtons = document.getElementById('skinHistoryButtons')
const skinPreviewImage = document.getElementById('skinPreviewImage')
const skinPreviewPlaceholder = document.getElementById('skinPreviewPlaceholder')
const skinName = document.getElementById('skinName')
const skinDetails = document.getElementById('skinDetails')
const skinStatus = document.getElementById('skinStatus')

const state = { bots: new Map(), servers: [], installedMods: [], modCatalog: [], authUrl: '', toastTimer: null, selectedBotId: '', heldInputs: new Map(), toggledControlsByBot: new Map(), toggleControlsPressed: new Set(), logAutoFollow: true, pendingWorldRequestId: '', pendingServerKeyRequestId: '', chatMessagesByBot: new Map(), inventoryByBot: new Map(), inventoryUpdatedAtByBot: new Map(), inventoryGearByBot: new Map(), inventoryQuickBarByBot: new Map(), inventoryCursor: null, inventoryMovePending: false, selectedModId: 'inventory', botPage: 0, serverPage: 0, editingServerId: '', skinHistoryBusy: false }
const statusLabels = {
  disconnected: '未参加',
  authenticating: '認証処理中',
  connecting: '接続中',
  joining: 'ログイン中',
  connected: 'ワールド参加中',
  reconnecting: '自動再接続中',
  error: 'エラー'
}
const accountStatusLabels = {
  unverified: 'Xbox未認証',
  saved: '認証情報保存済み・再確認待ち',
  authenticating: 'Xbox認証中',
  authenticated: 'Xbox認証済み',
  error: 'Xbox認証エラー'
}
const keyControls = window.botControlKeys?.HOLD_KEYS || { KeyW: 'forward', KeyA: 'left', KeyS: 'back', KeyD: 'right', Space: 'jump' }
const toggleKeyControls = window.botControlKeys?.TOGGLE_KEYS || { ControlLeft: 'sprint', ControlRight: 'sprint', ShiftLeft: 'sneak', ShiftRight: 'sneak' }
