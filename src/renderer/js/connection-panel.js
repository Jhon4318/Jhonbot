'use strict'

function openWorldChoices (bot,choices,description,targetFactory){
  document.getElementById('worldDialogTitle').textContent=`${bot.label}：参加先を選択`
  document.getElementById('worldDialogDescription').textContent=description
  worldChoices.replaceChildren()
  for(const choice of choices){
    const button=createElement('button','world-choice-button');button.type='button'
    button.append(createElement('strong','',choice.title),createElement('span','',choice.details||''))
    button.addEventListener('click',async()=>{
      button.disabled=true
      try{const updated=await api.setBotTarget({botId:bot.id,target:targetFactory(choice)});state.bots.set(bot.id,updated);worldDialog.close();renderBots();showToast('参加先を設定しました。')}
      catch(error){showToast(error.message||'参加先を設定できませんでした。');button.disabled=false}
    })
    worldChoices.append(button)
  }
  if(!choices.length)worldChoices.append(createElement('div','server-empty','参加可能な接続先が見つかりませんでした。'))
  if(!worldDialog.open)worldDialog.showModal()
}
async function searchSelectedBotLan(bot,button){
  button.disabled=true;button.textContent='検索中…'
  try{const worlds=await api.discoverLanWorlds(bot.id);openWorldChoices(bot,worlds.map(world=>({title:world.worldName,details:`${world.gameVersion||'バージョン不明'} · ${world.playerCount}/${world.maxPlayers??'?'}人`,value:world})),'LAN上で見つかったNetherNetワールドです。',choice=>choice.value)}
  catch(error){showToast(error.message||'LANワールドを検索できませんでした。')}
  finally{button.disabled=false;button.textContent='LANワールドを検索'}
}
async function searchSelectedBotRealms(bot,button){
  button.disabled=true;button.textContent='取得中…'
  try{const realms=await api.getRealms(bot.id);const choices=realms.filter(realm=>!realm.expired).map(realm=>({title:realm.name,details:`ID ${realm.id} · ${realm.state}${realm.owner?' · '+realm.owner:''}${realm.players!=null?' · '+realm.players+'/'+(realm.maxPlayers??'?')+'人':''}`,value:realm}));openWorldChoices(bot,choices,'このアカウントで参加可能なRealmsです。期限切れのRealmは表示しません。',choice=>({type:'realm',realmId:choice.value.id,worldName:choice.value.name}))}
  catch(error){showToast(error.message||'Realms一覧を取得できませんでした。')}
  finally{button.disabled=false;button.textContent='Realmsを検索'}
}
function renderSelectedConnectionControls(bot){
  const name=document.getElementById('connectionBotName'),stateLabel=document.getElementById('connectionBotState'),targetSelect=document.getElementById('controlTargetSelect'),actions=document.getElementById('connectionActionButtons'),helpers=document.getElementById('connectionTargetTools')
  actions.replaceChildren();helpers.replaceChildren();targetSelect.replaceChildren()
  if(!bot){
    name.textContent='Botを選択してください';stateLabel.textContent='未選択';targetSelect.append(new Option('Botを追加してください',''));targetSelect.disabled=true
    actions.append(createElement('span','muted tiny','左の一覧から操作するBotを選択してください。'))
    document.getElementById('connectionAutoReconnect').textContent = ''
    document.getElementById('selectedFunctionBotName').textContent='Bot未選択';document.getElementById('selectedFunctionBotState').textContent='Botを選択してください。';return
  }
  name.textContent=bot.label;stateLabel.textContent=statusLabels[bot.status]||bot.status;stateLabel.className=`connection-status-label ${bot.status}`
  const reconnectIndicator = document.getElementById('connectionAutoReconnect')
  reconnectIndicator.textContent = bot.isGuest ? `親Bot「${bot.parentBotLabel || '未登録'}」と接続連動` : (bot.autoReconnect?.status || '自動再接続：有効') + (bot.autoReconnect?.attempts ? ` · 再試行 ${bot.autoReconnect.attempts}回` : '')
  const busy=bot.connectionActive||bot.status==='connected'||['connecting','joining','reconnecting'].includes(bot.status)
  targetSelect.append(new Option('参加先を選択…',''),new Option('フレンドのワールド（参加時に一覧表示）','friend-world'),new Option('LANワールド（検索して選択）','lan-world'),new Option('Realms（一覧から選択）','realm'))
  for(const server of state.servers)targetSelect.append(new Option(`サーバー：${server.label}`,`server:${server.id}`))
  targetSelect.value=bot.targetType==='server'?`server:${bot.targetId}`:(bot.targetType||'');targetSelect.disabled=bot.isGuest||busy
  if(bot.isGuest){const parent=state.bots.get(bot.parentBotId);helpers.append(createElement('div','connection-help-note',`親Bot「${bot.parentBotLabel || '親Bot'}」の参加先を共有 · ${parent?.status==='connected'?'親Bot接続済み':'親Bot未接続'}`))}
  else if(bot.targetType==='lan-world'){
    const scan=createElement('button','secondary-button','LANワールドを検索');scan.type='button';scan.disabled=busy;scan.addEventListener('click',()=>searchSelectedBotLan(bot,scan));helpers.append(scan)
  }else if(bot.targetType==='realm'){
    const invite=createElement('input','realm-invite-input');invite.type='text';invite.maxLength=256;invite.placeholder='招待コード / realms.ggリンク';invite.disabled=busy
    const accept=createElement('button','secondary-button','招待を追加');accept.type='button';accept.disabled=busy
    accept.addEventListener('click',async()=>{const code=invite.value.trim();if(!code)return showToast('Realmsの招待コードまたはリンクを入力してください。');accept.disabled=true
      try{const realm=await api.getRealmFromInvite({botId:bot.id,inviteCode:code});if(realm.expired)throw new Error('このRealmは期限切れです。');const updated=await api.setBotTarget({botId:bot.id,target:{type:'realm',realmId:realm.id,worldName:realm.name}});state.bots.set(bot.id,updated);renderBots();showToast(`Realm「${realm.name}」を参加先に設定しました。`)}
      catch(error){showToast(error.message||'Realms招待コードを追加できませんでした。')}finally{accept.disabled=false}
    })
    const search=createElement('button','secondary-button','Realmsを検索');search.type='button';search.disabled=busy;search.addEventListener('click',()=>searchSelectedBotRealms(bot,search));helpers.append(invite,accept,search)
  }
  if (bot.isGuest) {
    const removeGuest = createElement('button', 'secondary-button danger-button', 'ゲスト削除')
    removeGuest.type = 'button'
    removeGuest.addEventListener('click', async () => {
      if (!window.confirm(`「${bot.label}」を親Bot「${bot.parentBotLabel || '親Bot'}」から削除しますか？`)) return
      removeGuest.disabled = true
      try {
        await api.removeBot(bot.id)
        showToast('ゲストBotを削除しました。')
      } catch (error) {
        showToast(error.message || 'ゲストBotを削除できませんでした。')
        removeGuest.disabled = false
      }
    })
    actions.append(removeGuest)
  } else {
    const guestCount=Array.from(state.bots.values()).filter(item=>item.parentBotId===bot.id).length
    const addGuest=createElement('button','secondary-button guest-add-button','＋ ゲスト追加 '+guestCount+'/3')
    addGuest.type='button';addGuest.disabled=guestCount>=3
    addGuest.addEventListener('click',()=>openGuestNameDialog(bot))
    actions.append(addGuest)
    const authBusy=bot.accountStatus==='authenticating'
    const auth=createElement('button','secondary-button account-button',authBusy?'Xbox認証中…':(['authenticated','saved'].includes(bot.accountStatus)?'認証を再確認':'Xbox認証'))
    auth.type='button';auth.disabled=authBusy||busy;auth.addEventListener('click',()=>api.authenticateBot(bot.id).catch(error=>showToast(error.message||'アカウント認証に失敗しました。')));actions.append(auth)
  }
  if(busy){
    const disconnect=createElement('button','primary-button disconnect-button',bot.isGuest?'ゲスト切断':'ワールド切断');disconnect.type='button';disconnect.addEventListener('click',()=>api.disconnectBot(bot.id).catch(error=>showToast(error.message||'切断できませんでした。')));actions.append(disconnect)
  }else if(bot.isGuest){
    const parent=state.bots.get(bot.parentBotId)
    const canJoin=parent?.status==='connected'&&!!parent.connectionActive
    const join=createElement('button','primary-button join-button',bot.status==='error'?'ゲスト再参加':'ゲスト接続');join.type='button'
    join.disabled=!canJoin
    join.title=canJoin?'親Botの接続を共有して、このゲストを参加させます。':'先に親Botをワールドへ参加させてください。'
    join.addEventListener('click',()=>api.connectBot(bot.id).then(updated=>{state.bots.set(updated.id,updated);renderBots()}).catch(error=>showToast(error.message||'ゲスト接続に失敗しました。')));actions.append(join)
  }else{
    const hasTarget=bot.targetType==='server'||bot.targetType==='friend-world'||(bot.targetType==='lan-world'&&!!bot.networkId)||(bot.targetType==='realm'&&/^\d+$/.test(String(bot.targetId||'')))
    const join=createElement('button','primary-button join-button',bot.status==='error'?'再参加':'ワールド参加');join.type = 'button'
    join.disabled = bot.accountStatus !== 'authenticated' || !hasTarget
    join.title=!hasTarget?'先に接続先を選択してください。':(bot.accountStatus!=='authenticated'?'先にXbox認証を完了してください。':'選択した接続先に参加します。')
    join.addEventListener('click',()=>api.connectBot(bot.id).catch(error=>showToast(error.message||'ワールドに参加できませんでした。')));actions.append(join)
  }
  document.getElementById('selectedFunctionBotName').textContent=bot.label
  document.getElementById('selectedFunctionBotState').textContent=bot.isGuest?'ゲストBot':(accountStatusLabels[bot.accountStatus]||statusLabels[bot.status]||bot.status)
}
function botSelectorLabel (bot) {
  const status = statusLabels[bot.status] || bot.status
  return bot.isGuest
    ? '　↳ Guest ' + bot.subClientId + ' · ' + bot.label + ' [' + status + ']'
    : bot.label + ' [' + status + ']'
}

function renderControlPanel () {
  const parents = rootBots()
  const currentParent = parentBotFor(selectedBot())
  if (!currentParent || !parents.some(bot => bot.id === currentParent.id)) {
    state.selectedBotId = parents[0]?.id || ''
  }
  const values = currentBotFamily()

  const previous = controlBotSelect.value
  const currentOptionIds = Array.from(controlBotSelect.options).map(option => option.value).filter(Boolean)
  const optionsChanged = currentOptionIds.length !== values.length || values.some((bot, index) => currentOptionIds[index] !== bot.id)
  if (optionsChanged || previous !== state.selectedBotId) {
    controlBotSelect.replaceChildren()
    if (!values.length) {
      controlBotSelect.append(new Option('Botを追加してください', ''))
    } else {
      for (const bot of values) controlBotSelect.append(new Option(botSelectorLabel(bot), bot.id))
    }
  } else {
    for (const option of controlBotSelect.options) {
      const bot = state.bots.get(option.value)
      if (bot) option.textContent = botSelectorLabel(bot)
    }
  }
  controlBotSelect.value = state.selectedBotId
  controlBotSelect.disabled = values.length === 0

  const bot = selectedBot()
  const connected = !!bot && bot.status === 'connected'
  const playerMode = bot?.movementMode === 'player'
  renderSelectedConnectionControls(bot)
  const modeSelect = document.getElementById('botMovementMode')
  const modeDescription = document.getElementById('botModeDescription')
  if (modeSelect) {
    modeSelect.value = playerMode ? 'player' : 'chunk-hold'
    modeSelect.disabled = !bot
  }
  if (modeDescription) {
    modeDescription.textContent = !bot
      ? 'Botを選択してください。'
      : playerMode
        ? '移動・アイテム操作・操作系Modを利用できます。'
        : '入力を停止。チャット・インベントリ受信は継続（保持効果はサーバー依存）。'
  }
  selectedBotInfo.textContent = bot
    ? `${positionText(bot)}${bot.health != null ? `  ·  HP ${bot.health}` : ''}${bot.food != null ? `  ·  満腹度 ${bot.food}` : ''}`
    : 'Botを選択すると位置と状態が表示されます。'
  movementStatus.textContent = bot ? bot.movementStatus || '停止中' : '操作待機中'
  const diag = {
    startGame: document.getElementById('diagStartGame'),
    authority: document.getElementById('diagMovementAuthority'),
    corrections: document.getElementById('diagCorrections'),
    chunks: document.getElementById('diagChunks'),
    world: document.getElementById('diagWorldColumns'),
    pathfinder: document.getElementById('diagPathfinder'),
    hint: document.getElementById('diagnosticHint')
  }
  if (!bot) {
    diag.startGame.textContent = '未受信'
    diag.authority.textContent = '未確認'
    diag.corrections.textContent = '0'
    diag.chunks.textContent = '0 / 0'
    diag.world.textContent = '0チャンク'
    diag.pathfinder.textContent = '未準備'
    diag.hint.textContent = 'Botを接続すると、1.26.60の移動・地形データの受信状況を表示します。'
  } else {
    diag.startGame.textContent = bot.startGameReceived ? '受信済み' : '未受信'
    diag.authority.textContent = bot.movementAuthority || '未確認'
    diag.corrections.textContent = String(bot.correctionPackets || 0)
    diag.chunks.textContent = `${bot.levelChunkPackets || 0} / ${bot.subchunkPackets || 0}`
    diag.world.textContent = `${bot.worldColumnsLoaded || 0}チャンク`
    diag.pathfinder.textContent = bot.pathfinderReady ? '準備完了' : '未準備'
    if (bot.status !== 'connected') {
      diag.hint.textContent = 'ワールド参加後に診断値が更新されます。'
    } else if (!bot.startGameReceived) {
      diag.hint.textContent = 'StartGameパケットを待っています。接続ログを確認してください。'
    } else if (!bot.worldSupport) {
      diag.hint.textContent = `地形データ解析が無効です: ${bot.worldSupportReason || 'チャンク形式を確認中'}`
    } else if ((bot.correctionPackets || 0) === 0) {
      diag.hint.textContent = '位置補正パケットがまだ届いていません。安全な場所で短く前進して確認してください。'
    } else {
      diag.hint.textContent = `サーバーから位置補正を受信しています。最終tick: ${bot.lastServerTick || '不明'}`
    }
  }

  if (!bot) {
    pathfinderNote.textContent = 'Botを追加してワールドに参加させてください。'
  } else if (!connected) {
    pathfinderNote.textContent = 'Botがワールドに参加すると移動操作が有効になります。'
  } else if (!playerMode) {
    pathfinderNote.textContent = 'チャンク保持モードではプレイヤー入力を送信しません。移動操作を使う場合はプレイヤーモードに切り替えてください。'
  } else if (bot.pathfinderReady && bot.worldSupport) {
    pathfinderNote.textContent = '地形データを読み込みました。座標移動できます。ブロックの採掘・設置は行いません。'
  } else if (!bot.worldSupport && bot.worldSupportReason) {
    pathfinderNote.textContent = `地形データ解析が利用できません: ${bot.worldSupportReason}`
  } else {
    pathfinderNote.textContent = '周囲のチャンクを読み込み中です。座標移動は地形情報の準備後に利用できます。'
  }

  for (const button of document.querySelectorAll('[data-control], [data-toggle-control], #stopMovementButton, #clearControlsButton')) {
    button.disabled = !connected || !playerMode
  }
  renderControlToggleButtons()
  for (const input of gotoForm.querySelectorAll('input, button')) input.disabled = !connected || !playerMode || !bot.pathfinderReady || !bot.worldSupport
  chatInput.disabled = !connected
  sendChatButton.disabled = !connected || !chatInput.value.trim()
  refreshInventoryButton.disabled = !connected
  const hasInventoryItems = !!(state.inventoryByBot.get(bot?.id) || []).length
  inventorySelect.disabled = !connected || !hasInventoryItems
  dropItemCount.disabled = !connected || !hasInventoryItems
  document.getElementById('dropItemButton').disabled = !connected || !hasInventoryItems
  dropAllItemsButton.disabled = !connected || !hasInventoryItems
  renderBotModulesPanel(false)
}
