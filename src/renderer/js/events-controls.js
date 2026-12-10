'use strict'

for (const button of document.querySelectorAll('.move-key[data-control], .action-key[data-control]')) {
  const control = button.dataset.control
  let source = null
  button.addEventListener('pointerdown', (event) => {
    event.preventDefault()
    if (source) return
    source = `pointer:${event.pointerId}`
    button.setPointerCapture?.(event.pointerId)
    button.classList.add('pressed')
    startControl(source, state.selectedBotId, control)
  })
  const release = () => {
    if (!source) return
    const oldSource = source
    source = null
    button.classList.remove('pressed')
    endControl(oldSource)
  }
  button.addEventListener('pointerup', release)
  button.addEventListener('pointercancel', release)
  button.addEventListener('lostpointercapture', release)
}

async function stopSelectedBot () {
  releaseAllHeldInputs()
  const bot = selectedBot()
  if (!bot) return showToast('操作するBotを選択してください。')
  clearToggledControls(bot.id, false)
  try { await api.stopBot(bot.id) } catch (error) { showToast(error.message) }
}
document.getElementById('stopMovementButton').addEventListener('click', stopSelectedBot)
document.getElementById('clearControlsButton').addEventListener('click', stopSelectedBot)
for (const button of document.querySelectorAll('[data-toggle-control]')) {
  button.addEventListener('click', () => toggleBotControl(state.selectedBotId, button.dataset.toggleControl))
}

window.addEventListener('keydown', (event) => {
  const target = event.target
  if (target instanceof HTMLElement && (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.isContentEditable)) return
  const toggleControl = toggleKeyControls[event.code]
  if (toggleControl) {
    event.preventDefault()
    if (event.repeat || state.toggleControlsPressed.has(toggleControl)) return
    state.toggleControlsPressed.add(toggleControl)
    toggleBotControl(state.selectedBotId, toggleControl)
    return
  }
  const control = keyControls[event.code]
  if (!control || event.repeat) return
  event.preventDefault()
  startControl(`key:${event.code}`, state.selectedBotId, control)
})
window.addEventListener('keyup', (event) => {
  const toggleControl = toggleKeyControls[event.code]
  if (toggleControl) {
    state.toggleControlsPressed.delete(toggleControl)
    event.preventDefault()
    return
  }
  if (!keyControls[event.code]) return
  event.preventDefault()
  endControl(`key:${event.code}`)
})
window.addEventListener('blur', releaseAllHeldInputs)

// If a key was held while switching away from the app, release it when focus returns.
document.addEventListener('visibilitychange', () => { if (document.hidden) releaseAllHeldInputs() })

// The lists show as many rows as fit the window, so fit them again when the window is resized.
window.addEventListener('resize', scheduleListFit)
