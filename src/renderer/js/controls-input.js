'use strict'

async function startControl (source, botId, control) {
  if (state.heldInputs.has(source)) return
  if (!botId) return showToast('操作するBotを選択してください。')
  state.heldInputs.set(source, { botId, control })
  try {
    await api.controlBot({ botId, control, active: true })
  } catch (error) {
    state.heldInputs.delete(source)
    showToast(error.message || '移動操作を開始できませんでした。')
  }
}

async function endControl (source) {
  const held = state.heldInputs.get(source)
  if (!held) return
  state.heldInputs.delete(source)
  try { await api.controlBot({ botId: held.botId, control: held.control, active: false }) } catch (error) {
    if (!String(error.message).includes('ワールドに参加していません')) showToast(error.message)
  }
}

function renderControlToggleButtons () {
  const active = state.toggledControlsByBot.get(state.selectedBotId) || {}
  for (const button of document.querySelectorAll('[data-toggle-control]')) {
    const control = button.dataset.toggleControl
    const enabled = active[control] === true
    button.classList.toggle('active', enabled)
    button.setAttribute('aria-pressed', String(enabled))
  }
}

async function toggleBotControl (botId, control) {
  if (!botId) return showToast('操作するBotを選択してください。')
  const bot = state.bots.get(botId)
  if (!bot || bot.status !== 'connected' || bot.movementMode !== 'player') {
    return showToast('Botをワールドに参加させ、プレイヤーモードにしてください。')
  }
  const current = { ...(state.toggledControlsByBot.get(botId) || {}) }
  const nextValue = current[control] !== true
  const next = { ...current, [control]: nextValue }
  state.toggledControlsByBot.set(botId, next)
  renderControlToggleButtons()
  try {
    await api.controlBot({ botId, control, active: nextValue })
  } catch (error) {
    state.toggledControlsByBot.set(botId, current)
    renderControlToggleButtons()
    showToast(error.message || 'トグル操作を変更できませんでした。')
  }
}

function clearToggledControls (botId, sendRelease = true) {
  if (!botId) return
  const active = state.toggledControlsByBot.get(botId) || {}
  state.toggledControlsByBot.delete(botId)
  renderControlToggleButtons()
  if (!sendRelease) return
  for (const control of ['sprint', 'sneak']) {
    if (active[control] === true) api.controlBot({ botId, control, active: false }).catch(() => {})
  }
}

function releaseAllHeldInputs () {
  state.toggleControlsPressed.clear()
  for (const source of Array.from(state.heldInputs.keys())) endControl(source)
}
