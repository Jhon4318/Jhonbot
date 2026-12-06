'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { afterEach, beforeEach, after } = require('node:test')
const { createFakeSession } = require('./helpers/fake-session')

const session = createFakeSession()
beforeEach(() => session.install())
afterEach(() => session.uninstall())
after(() => session.cleanup())

// Order in which connectBot registers its listeners on the Bedrock client and the agent.
// Several of these events have more than one listener, so the order is part of the behaviour.
const SERVER_BOT_LISTENERS = [
  'client:connect_allowed', 'client:close', 'client:change_dimension', 'client:player_action', 'agent:move', 'agent:forcedMove', 'client:close',
  'client:packet', 'client:packet', 'client:start_game', 'client:correct_player_move_prediction', 'client:level_chunk', 'client:subchunk',
  'client:inventory_content', 'client:inventory_slot', 'client:inventory_transaction', 'client:item_stack_response',
  'client:session', 'agent:connect', 'agent:login', 'agent:spawn', 'agent:chat', 'agent:whisper', 'agent:message', 'agent:heldItemChanged',
  'agent:kicked', 'agent:error', 'agent:end',
  'agent:move', 'agent:chunkColumnLoad', 'agent:health', 'agent:food', 'agent:goal_reached', 'agent:path_update', 'agent:blockUpdateError'
]
const GUEST_BOT_LISTENERS = [
  'view:change_dimension', 'view:player_action', 'agent:move', 'agent:forcedMove', 'view:close',
  'view:start_game', 'view:correct_player_move_prediction', 'view:level_chunk', 'view:subchunk',
  'agent:chat', 'agent:whisper', 'agent:message',
  'view:inventory_content', 'view:inventory_slot', 'view:inventory_transaction', 'view:item_stack_response',
  'agent:connect', 'agent:login', 'agent:spawn', 'agent:kicked', 'agent:error', 'agent:end',
  'agent:move', 'agent:chunkColumnLoad', 'agent:health', 'agent:food', 'agent:goal_reached', 'agent:path_update', 'agent:blockUpdateError'
]

async function joinGuest (parentLabel = 'Parent') {
  const parent = await session.newServerBot(parentLabel)
  await session.spawn(parent)
  const guest = session.state.bots.get((await session.guests.addGuestBot(parent.id, {})).id)
  await session.connection.connectBot(guest.id)
  await session.advance(1)
  return { parent, guest, guestAgent: session.agents[session.agents.length - 1] }
}

test('a Bot walks through connecting, joining and connected while the server logs it in', async () => {
  const bot = await session.newServerBot('Alpha')
  await session.spawn(bot)
  assert.deepEqual(session.statusFlow(bot.id), ['disconnected', 'connecting', 'joining', 'connected'])
  assert.equal(bot.status, 'connected')
  assert.ok(bot.agent && bot.client)
})

test('connectBot registers its listeners in a stable order', async () => {
  const bot = await session.newServerBot('Alpha')
  await session.spawn(bot)
  assert.deepEqual(session.listenerOrder(1), SERVER_BOT_LISTENERS)
})

test('a Bot that was kicked is not reconnected automatically', async () => {
  const bot = await session.newServerBot('Kicky')
  const agent = await session.spawn(bot)
  session.fire(agent, 'kicked', 'Kicked: flying is not enabled')
  session.fire(agent, 'end', 'kicked')
  await session.advance(60000)
  assert.equal(session.createBotCalls(), 1)
  assert.equal(bot.kicked, true)
  assert.equal(bot.status, 'error')
})

test('an unexpected disconnect schedules a reconnect that joins again', async () => {
  const bot = await session.newServerBot('Alpha')
  const first = await session.spawn(bot)
  session.fire(first, 'end', 'socketClosed')
  await session.advance(1)
  assert.match(bot.reconnectStatus, /再接続/)
  await session.advance(60000)
  assert.equal(session.createBotCalls(), 2)
  const second = session.agents[1]
  session.fire(second, 'login')
  session.fire(second, 'spawn')
  await session.flush()
  assert.equal(bot.status, 'connected')
})

test('a disconnect caused by an invalid skin retries once without the custom skin', async () => {
  const bot = await session.newServerBot('Skinny', { skinData: { SkinId: 'custom-skin' } })
  const agent = await session.spawn(bot)
  session.fire(agent._client, 'packet', { data: { name: 'disconnect', params: { message: 'disconnectionScreen.invalidSkin' } } })
  session.fire(agent, 'kicked', 'disconnectionScreen.invalidSkin')
  session.fire(agent, 'end', 'invalid skin')
  await session.advance(1300)
  assert.equal(session.createBotCalls(), 2)
  assert.equal(bot.skinFallbackActive, true)
})

test('disconnecting while the destination is still being resolved never creates an agent', async () => {
  const bot = await session.newServerBot('Cancel')
  const pending = session.connection.connectBot(bot.id)
  session.connection.disconnectBot(bot.id)
  const result = await pending
  assert.equal(result.status, 'disconnected')
  assert.equal(session.createBotCalls(), 0)
})

test('connection problems before the agent exists are reported with a clear message', async () => {
  const noTarget = await session.newBot('NoTarget')
  await assert.rejects(session.connection.connectBot(noTarget.id), { message: 'Botの参加先が選択されていません。Bot一覧からサーバー・Realms・ワールドを選択してください。' })
  const missing = await session.newBot('Missing', { targetType: 'server', targetId: 'does-not-exist' })
  await assert.rejects(session.connection.connectBot(missing.id), { message: '選択したサーバー設定が見つかりません。参加先を選び直してください。' })
  const realm = await session.newBot('Realm', { targetType: 'realm', targetId: 'abc' })
  await assert.rejects(session.connection.connectBot(realm.id), { message: '先にRealms一覧を検索して参加するRealmを選択してください。' })
  const lan = await session.newBot('Lan', { targetType: 'lan-world', networkId: '' })
  await assert.rejects(session.connection.connectBot(lan.id), { message: 'LANワールドが選択されていません。先にLANワールドを検索してください。' })
  const unauthenticated = await session.newBot('Unauthenticated', { targetType: 'server', targetId: 'x', accountStatus: 'unverified', authflow: null })
  await assert.rejects(session.connection.connectBot(unauthenticated.id), { message: '先に「アカウント認証」を完了してください。' })
  await assert.rejects(session.connection.connectBot('no-such-bot'), { message: 'Botが見つかりません。' })
})

test('failures while the agent is created are reported and leave the Bot idle', async () => {
  for (const [label, spec, message] of [
    ['CreateThrows', { createThrows: 'boom while creating' }, 'boom while creating'],
    ['SubClientBroken', { noSubclientApi: true }, 'Bedrock通信クライアントにSubClient用の送受信機能がありません。'],
    ['PluginThrows', { pluginThrows: 'plugin boom' }, 'plugin boom']
  ]) {
    const bot = await session.newServerBot(label)
    session.queueSpec(spec)
    await assert.rejects(session.connection.connectBot(bot.id), { message })
    assert.equal(bot.connectionStarting, false, `${label} must not stay in the connecting state`)
  }
})

test('a guest Bot registers its listeners in a stable order and only once', async () => {
  const { guestAgent } = await joinGuest()
  assert.equal(session.agents.length, 2)
  assert.deepEqual(session.listenerOrder(2), GUEST_BOT_LISTENERS)
  assert.equal(guestAgent.listenerCount('chat'), 1)
})

test('a guest Bot records each chat message once', async () => {
  const { guest, guestAgent } = await joinGuest()
  session.fire(guestAgent, 'login')
  session.fire(guestAgent, 'spawn')
  await session.flush()
  session.fire(guestAgent, 'chat', 'Steve', 'hello', null, null)
  session.fire(guestAgent, 'whisper', 'Alex', 'psst', null, null)
  assert.deepEqual(session.chatMessagesFor(guest.id), ['hello', 'psst'])
  assert.equal(guest.chatHistory.length, 2)
})

test('a guest Bot logs in through the parent account SubClient', async () => {
  await joinGuest()
  const logins = session.calls.filter(entry => entry[0] === 'view.login')
  assert.deepEqual(logins, [['view.login', 1, ['client', 'identity']]])
})

test('a guest Bot cannot join before its parent is in the world', async () => {
  const parent = await session.newServerBot('Parent')
  const guest = session.state.bots.get((await session.guests.addGuestBot(parent.id, {})).id)
  await assert.rejects(session.connection.connectBot(guest.id), { message: 'ゲスト接続には先に親Botをワールドへ参加させてください。' })
})

test('guest connection failures are reported without leaving the guest connecting', async () => {
  const { parent, guest } = await joinGuest('Parent2')
  session.connection.disconnectBot(guest.id)
  await session.advance(1000)
  session.queueSpec({ createThrows: 'guest create boom' })
  await assert.rejects(session.connection.connectBot(guest.id), { message: 'guest create boom' })
  parent.client.multiplayerToken = undefined
  await assert.rejects(session.connection.connectBot(guest.id), { message: 'Xbox Multiplayer Tokenがありません。親Botの認証状態を確認してください。' })
  assert.equal(guest.connectionStarting, false)
})

test('guest Bots rejoin when their parent reconnects', async () => {
  const { parent, guestAgent } = await joinGuest('Parent3')
  session.fire(guestAgent, 'spawn')
  await session.flush()
  const parentAgent = session.agents[0]
  session.fire(parentAgent, 'end', 'socketClosed')
  session.fire(guestAgent, 'end', 'parent closed')
  await session.advance(1)
  await session.advance(60000)
  const reconnected = session.agents[session.agents.length - 1]
  session.fire(reconnected, 'login')
  session.fire(reconnected, 'spawn')
  await session.flush()
  await session.advance(2000)
  assert.equal(parent.status, 'connected')
  assert.ok(session.createBotCalls() >= 4, 'the parent and the guest each create an agent again')
})
