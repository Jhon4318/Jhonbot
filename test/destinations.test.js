'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const {
  normalizeServerProfile,
  normalizeTarget,
  migrateSettings,
  legacyServerId,
  serverHttpSignallingOrigin,
  serverOriginKey,
  getTrustedServerKeyFingerprints,
  addTrustedServerKey,
  recordSuccessfulServerConnection,
  resetTrustedServerKey
} = require('../src/lib/destinations')

test('validates and normalizes server profiles', () => {
  const profile = normalizeServerProfile({ label: ' Hive ', host: 'as.nethernet.playhive.com', port: '19132', mode: 'http' })
  assert.equal(profile.label, 'Hive')
  assert.equal(profile.host, 'as.nethernet.playhive.com')
  assert.equal(profile.port, 19132)
  assert.equal(profile.mode, 'http')
  assert.equal(profile.signallingUrl, 'https://as.nethernet.playhive.com')
  assert.ok(profile.id)
})

test('rejects invalid server profiles and URL schemes', () => {
  assert.throws(() => normalizeServerProfile({ label: '', host: 'example.net', port: 19132 }), /サーバー名/)
  assert.throws(() => normalizeServerProfile({ label: 'X', host: 'http://example.net', port: 19132 }), /ホスト名/)
  assert.throws(() => normalizeServerProfile({ label: 'X', host: 'example.net', port: 70000 }), /ポート番号/)
  assert.throws(() => normalizeServerProfile({ label: 'X', host: 'example.net', port: 19132, mode: 'http', signallingUrl: 'ftp://example.net' }), /HTTP\(S\)/)
})

test('validates server, friend-world, and LAN targets separately', () => {
  const profiles = [{ id: 'a', label: 'A', host: 'a.example', port: 19132, mode: 'auto' }]
  assert.deepEqual(normalizeTarget({ type: 'server', serverId: 'a' }, profiles), { type: 'server', serverId: 'a', networkId: '', worldName: '' })
  assert.equal(normalizeTarget({ type: 'friend-world' }, profiles).type, 'friend-world')
  assert.equal(normalizeTarget({ type: 'lan-world' }, profiles).networkId, '')
  assert.equal(normalizeTarget({ type: 'lan-world', networkId: '123456', worldName: 'Home' }, profiles).worldName, 'Home')
  assert.throws(() => normalizeTarget({ type: 'server', serverId: 'missing' }, profiles), /見つかりません/)
  assert.throws(() => normalizeTarget({ type: 'lan-world', networkId: 'not-a-number' }, profiles), /不正です/)
})

test('migrates 0.2.x Bot-bound host and port into shared server profiles', () => {
  const migrated = migrateSettings({
    server: { host: 'old.example', port: 19132 },
    bots: [
      { id: 'bot-1', label: 'One', host: 'old.example', port: 19132 },
      { id: 'bot-2', label: 'Two', host: 'old.example', port: 19132 },
      { id: 'bot-3', label: 'Three' }
    ]
  })
  assert.equal(migrated.servers.length, 1)
  assert.equal(migrated.bots.length, 3)
  assert.equal(migrated.bots[0].targetType, 'server')
  assert.equal(migrated.bots[0].targetId, migrated.bots[1].targetId)
  assert.equal(migrated.bots[2].targetType, 'none')
  assert.equal(migrated.bots[0].targetId, legacyServerId('old.example', 19132))
})

test('migrates existing The Hive HTTP profiles to the HTTPS signalling origin', () => {
  const migrated = migrateSettings({
    servers: [{ id: 'hive-old', label: 'The Hive（アジア）', host: 'as.nethernet.playhive.com', port: 19132, mode: 'http' }],
    bots: [{ id: 'bot-hive', label: 'Hive Bot', targetType: 'server', targetId: 'hive-old' }]
  })
  assert.equal(migrated.servers[0].signallingUrl, 'https://as.nethernet.playhive.com')
  assert.equal(migrated.bots[0].targetId, 'hive-old')
  assert.equal(serverHttpSignallingOrigin(migrated.servers[0]), 'https://as.nethernet.playhive.com')
})

test('keeps ordinary HTTP profiles on their configured host and port', () => {
  const profile = normalizeServerProfile({ label: 'Local test', host: 'server.example', port: 19132, mode: 'http' })
  assert.equal(profile.signallingUrl, '')
  assert.equal(serverHttpSignallingOrigin(profile), 'http://server.example:19132')
})

test('persists only valid trusted HTTP server key fingerprints', () => {
  const migrated = migrateSettings({
    bots: [],
    trustedServerKeys: {
      'http://server.example:19132': `sha256:${'a'.repeat(64)}`,
      'file:///evil': `sha256:${'b'.repeat(64)}`,
      'http://bad.example': 'wrong'
    }
  })
  assert.equal(Object.keys(migrated.trustedServerKeys).length, 1)
  assert.equal(serverOriginKey('http://server.example:19132/path'), 'http://server.example:19132')
})


test('resets only the trusted key for the selected signalling origin', () => {
  const trustedServerKeys = {
    'https://one.example': `sha256:${'a'.repeat(64)}`,
    'http://two.example:19132': `sha256:${'b'.repeat(64)}`
  }

  assert.equal(resetTrustedServerKey(trustedServerKeys, 'https://one.example/path'), true)
  assert.equal(Object.hasOwn(trustedServerKeys, 'https://one.example'), false)
  assert.equal(trustedServerKeys['http://two.example:19132'], `sha256:${'b'.repeat(64)}`)
  assert.equal(resetTrustedServerKey(trustedServerKeys, 'https://one.example'), false)
})


test('migrates and preserves multiple trusted public keys for one signalling origin', () => {
  const first = `sha256:${'a'.repeat(64)}`
  const second = `sha256:${'b'.repeat(64)}`
  const migrated = migrateSettings({
    bots: [],
    trustedServerKeys: {
      'https://pool.example/path': [first, second, first, 'invalid'],
      'https://legacy.example': first,
      'file:///evil': second
    }
  })
  assert.deepEqual(migrated.trustedServerKeys['https://pool.example'], [first, second])
  assert.equal(migrated.trustedServerKeys['https://legacy.example'], first)
  assert.equal(getTrustedServerKeyFingerprints(migrated.trustedServerKeys, 'https://pool.example/another-path').length, 2)
  assert.equal(Object.hasOwn(migrated.trustedServerKeys, 'file:///evil'), false)
})

test('adds a new approved key without replacing previously trusted keys', () => {
  const trusted = { 'https://pool.example': `sha256:${'a'.repeat(64)}` }
  const second = `sha256:${'b'.repeat(64)}`
  assert.equal(addTrustedServerKey(trusted, 'https://pool.example/path', second), true)
  assert.deepEqual(trusted['https://pool.example'], [`sha256:${'a'.repeat(64)}`, second])
  assert.deepEqual(getTrustedServerKeyFingerprints(trusted, 'https://pool.example'), [`sha256:${'a'.repeat(64)}`, second])
  assert.equal(addTrustedServerKey(trusted, 'https://pool.example', second), false)
  assert.throws(() => addTrustedServerKey(trusted, 'https://pool.example', 'not-a-fingerprint'), /指紋形式/)
})

test('records only supported server connection methods after a successful spawn', () => {
  const profile = { id: 'server-1', label: 'Server', host: 'server.example', port: 19132, mode: 'auto' }
  assert.equal(recordSuccessfulServerConnection(profile, 'nethernet-http', '2026-11-11T00:00:00.000Z'), true)
  assert.equal(profile.lastSuccessfulMode, 'nethernet-http')
  assert.equal(profile.lastSuccessfulAt, '2026-11-11T00:00:00.000Z')
  assert.equal(recordSuccessfulServerConnection(profile, 'unsupported', '2026-11-11T00:00:00.000Z'), false)
  assert.equal(recordSuccessfulServerConnection(profile, 'raknet', 'invalid-date'), false)
})


test('persists a previously successful connection method when settings are reloaded', () => {
  const migrated = migrateSettings({
    servers: [{
      id: 'remembered-server',
      label: 'Remembered',
      host: 'server.example',
      port: 19132,
      mode: 'auto',
      lastSuccessfulMode: 'nethernet-http',
      lastSuccessfulAt: '2026-11-11T00:00:00.000Z'
    }],
    bots: []
  })
  assert.equal(migrated.servers[0].id, 'remembered-server')
  assert.equal(migrated.servers[0].lastSuccessfulMode, 'nethernet-http')
  assert.equal(migrated.servers[0].lastSuccessfulAt, '2026-11-11T00:00:00.000Z')
})


test('normalizes and validates Realms destinations', () => {
  assert.deepEqual(normalizeTarget({ type: 'realm', realmId: '123456789', worldName: 'Friends Realm' }), {
    type: 'realm',
    serverId: '123456789',
    networkId: '',
    worldName: 'Friends Realm'
  })
  assert.throws(() => normalizeTarget({ type: 'realm', realmId: 'not-a-realm-id' }), /Realms ID/)
})

test('migrates saved Realm destinations and per-Bot modules', () => {
  const migrated = migrateSettings({
    bots: [{
      id: 'realm-bot',
      label: 'Realm Bot',
      targetType: 'realm',
      targetId: '123456789',
      worldName: 'Saved Realm',
      modules: {
        itemUse: { assigned: true, useMode: 'consume', intervalMs: 2000 },
        containerSupply: { assigned: true, x: 1, y: 64, z: 2, itemName: 'minecraft:stone', targetCount: 128 }
      }
    }, {
      id: 'player-mode-bot',
      label: 'Player Mode Bot',
      targetType: 'friend-world',
      movementMode: 'player'
    }]
  })
  assert.equal(migrated.bots[0].targetType, 'realm')
  assert.equal(migrated.bots[0].targetId, '123456789')
  assert.equal(migrated.bots[0].worldName, 'Saved Realm')
  assert.equal(migrated.bots[0].modules.itemUse.assigned, true)
  assert.equal(migrated.bots[0].modules.itemUse.useMode, 'consume')
  assert.equal(migrated.bots[0].modules.containerSupply.targetCount, 128)
  assert.equal(migrated.bots[0].movementMode, 'chunk-hold')
  assert.equal(migrated.bots[1].movementMode, 'player')
})


test('preserves saved friend-world identity and custom skin data when settings are migrated', () => {
  const friendWorldSelection = {
    worldId: 'world-uuid-123',
    ownerId: 'xuid-456',
    worldName: 'My Survival World',
    hostName: 'Player One',
    templateName: 'Survival'
  }
  const skinData = {
    SkinId: 'custom-persona-1',
    SkinResourcePatch: 'eyJnZW9tZXRyeSI6eyJkZWZhdWx0IjoiZ2VvbWV0cnkuaHVtYW5vaWQuY3VzdG9tIn19',
    SkinImageWidth: 64,
    SkinImageHeight: 64,
    SkinData: 'AAECAwQ=',
    PersonaSkin: true,
    PersonaPieces: [{ PieceId: 'piece-1', PieceType: 1, PackId: 'pack-1', IsDefaultPiece: false, ProductId: 'product-1' }],
    PieceTintColors: [{ PieceType: 'persona_hair', Colors: ['#FFFFFFFF'] }]
  }
  const skinMeta = {
    name: 'Custom Persona Skin',
    width: 64,
    height: 64,
    geometryId: 'geometry.humanoid.custom',
    hasGeometry: true,
    hasAnimation: true,
    sourceFormat: 'Tsukuyomi Persona BIN',
    sourceFiles: ['full_skin.bin', 'geometry.json']
  }

  const migrated = migrateSettings({
    bots: [{
      id: 'skin-world-bot',
      label: 'Skin World Bot',
      targetType: 'friend-world',
      friendWorldSelection,
      skinData,
      skinMeta
    }]
  })

  assert.equal(migrated.bots.length, 1)
  assert.deepEqual(migrated.bots[0].friendWorldSelection, friendWorldSelection)
  assert.deepEqual(migrated.bots[0].skinData, skinData)
  assert.deepEqual(migrated.bots[0].skinMeta, skinMeta)

  // Settings are persisted as JSON; verify the values remain intact after that round-trip.
  const reloaded = JSON.parse(JSON.stringify(migrated))
  assert.deepEqual(reloaded.bots[0].friendWorldSelection, friendWorldSelection)
  assert.deepEqual(reloaded.bots[0].skinData, skinData)
  assert.deepEqual(reloaded.bots[0].skinMeta, skinMeta)
})

test('migrates and preserves the newest three recent skin records', () => {
  const first = {
    skinData: { SkinId: 'skin-1', SkinData: 'AQ==' },
    skinMeta: { name: 'First', width: 64, height: 64 }
  }
  const second = {
    skinData: { SkinId: 'skin-2', SkinData: 'Ag==' },
    skinMeta: { name: 'Second', width: 128, height: 128 }
  }
  const third = {
    skinData: { SkinId: 'skin-3', SkinData: 'Aw==' },
    skinMeta: { name: 'Third', width: 256, height: 256 }
  }
  const migrated = migrateSettings({
    bots: [{
      id: 'skin-history-bot',
      label: 'Skin History Bot',
      skinHistory: [first, second, third, {
        skinData: [],
        skinMeta: { name: 'Invalid' }
      }]
    }]
  })

  assert.deepEqual(migrated.bots[0].skinHistory, [first, second, third])
})

test('invalid array values for saved Bot metadata do not become active settings', () => {
  const migrated = migrateSettings({
    bots: [{
      id: 'invalid-metadata-bot',
      label: 'Invalid Metadata Bot',
      friendWorldSelection: [],
      skinData: [],
      skinMeta: []
    }]
  })

  assert.equal(migrated.bots[0].friendWorldSelection, null)
  assert.equal(migrated.bots[0].skinData, null)
  assert.equal(migrated.bots[0].skinMeta, null)
})
