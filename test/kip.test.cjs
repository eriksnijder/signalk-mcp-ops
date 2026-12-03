const { adminAccess, securityStrategy, token } = require('./auth-fixture.cjs')
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createAccess } = require('../dist/auth.js')
const { createServer } = require('../dist/tools.js')
const { settingsSchema } = require('../dist/safety.js')
const { normalizeKipPath } = require('../dist/kip.js')
const { KipConfigReader } = require('../dist/internal/kipConfig.js')
const { Client } = require('@modelcontextprotocol/sdk/client/index.js')
const { InMemoryTransport } = require('@modelcontextprotocol/sdk/inMemory.js')

// Synthetic KIP configVersion 12 file shaped like @mxtommy/kip 4.x storage.
const widget = (id, type, x, y, w, h, displayName, paths) => ({ id, x, y, w, h, selector: 'widget-host2',
  input: { widgetProperties: { type, uuid: id, config: { displayName, paths } } } })
const p = (path, extra = {}) => ({ description: 'x', path, source: 'default', pathType: 'number', isPathConfigurable: true, sampleTime: 500, convertUnitTo: 'knots', ...extra })
const kipFile = () => ({
  default: { app: { configVersion: 12 }, theme: { themeName: 'night' }, dashboards: [
    { id: 'd1', name: 'Navigation', icon: 'compass', configuration: [
      widget('w1', 'widget-numeric', 0, 0, 6, 4, 'SOG', { numericPath: p('self.navigation.speedOverGround') }),
      widget('w2', 'widget-numeric', 6, 0, 6, 4, 'Depth', { numericPath: p('self.environment.depth.belowTransducer', { convertUnitTo: 'm' }) }),
      widget('w3', 'widget-wind-steer', 12, 0, 8, 8, 'Wind', { windAngle: p('self.environment.wind.angleApparent'), windSpeed: p(null) }),
      widget('w4', 'widget-numeric', 18, 6, 4, 4, 'Rudder', { numericPath: p('self.steering.rudderAngle') }),
      widget('w5', 'widget-numeric', 20, 12, 6, 4, 'House V', { numericPath: p('self.electrical.batteries.House.voltage', { source: 'victron.0' }) }),
      widget('w6', 'widget-text', 0, 12, 4, 2, 'Buddy', { stringPath: p('vessels.urn:mrn:imo:mmsi:123456789.name', { pathType: 'string' }) }),
      widget('w7', 'widget-label', 0, 20, 4, 2, 'Label', {})
    ] },
    { id: 'd2', name: 'Night watch', icon: 'moon', configuration: [] }
  ] },
  'backup-2025': { app: { configVersion: 11 }, dashboards: [] }
})

function setup(files = { 'mcp-admin': { '11.0.0': kipFile() } }) {
  const configPath = fs.mkdtempSync(path.join(os.tmpdir(), 'kip-test-'))
  for (const [user, versions] of Object.entries(files)) {
    const dir = user === '@global' ? path.join(configPath, 'applicationData', 'global', 'kip') : path.join(configPath, 'applicationData', 'users', user, 'kip')
    fs.mkdirSync(dir, { recursive: true })
    for (const [v, body] of Object.entries(versions)) fs.writeFileSync(path.join(dir, `${v}.json`), typeof body === 'string' ? body : JSON.stringify(body))
  }
  return configPath
}
const now = () => new Date().toISOString()
const leaf = (value, units, src = 'n2k.1') => ({ value, units, timestamp: now(), $source: src, meta: { units }, values: { [src]: { value } } })
const tree = {
  'navigation.speedOverGround': leaf(3, 'm/s'),
  'environment.depth.belowTransducer': { ...leaf(4, 'm'), timestamp: new Date(Date.now() - 3600e3).toISOString() },
  'electrical.batteries.House.voltage': leaf(12.8, 'V', 'vedirect.ttyUSB0')
}
const appFor = configPath => ({ config: { configPath }, getSelfPath: q => tree[q], getFeatures: async () => ({ plugins: [] }) })
const settings = settingsSchema.parse({ allowedHosts: ['localhost'] })
const reader = name => createAccess({ securityStrategy: { ...securityStrategy, authorizeWS(c) { securityStrategy.authorizeWS(c); c.skPrincipal = { identifier: name, permissions: 'readonly' } } } }, `Bearer ${token}`)
const adminAs = name => createAccess({ securityStrategy: { ...securityStrategy, authorizeWS(c) { securityStrategy.authorizeWS(c); c.skPrincipal = { identifier: name, permissions: 'admin' } } } }, `Bearer ${token}`)

async function connect(t, app, access) {
  const server = createServer(app, settings, access)
  const client = new Client({ name: 'test', version: '1' })
  const [a, b] = InMemoryTransport.createLinkedPair(); await server.connect(a); await client.connect(b)
  t.after(async () => { await client.close(); await server.close() })
  return async (name, args = {}) => (await client.callTool({ name, arguments: args })).structuredContent
}

test('KIP paths normalise self context and leave other vessels unchecked', () => {
  assert.deepEqual(normalizeKipPath('self.navigation.speedOverGround'), { path: 'navigation.speedOverGround' })
  assert.deepEqual(normalizeKipPath('vessels.self.navigation.headingTrue'), { path: 'navigation.headingTrue' })
  assert.deepEqual(normalizeKipPath(null), { status: 'not_set' })
  assert.deepEqual(normalizeKipPath('vessels.urn:mrn:imo:mmsi:1.name'), { status: 'other_context' })
  assert.deepEqual(normalizeKipPath('self.__proto__.x'), { status: 'invalid_path' })
})

test('lists configurations, dashboards and widget details for the caller', async t => {
  const call = await connect(t, appFor(setup()), adminAs('mcp-admin'))
  const list = (await call('get_kip_dashboards')).data
  assert.deepEqual(list.configs.map(c => [c.name, c.supported]), [['backup-2025', false], ['default', true]])
  const summary = (await call('get_kip_dashboards', { config: 'default' })).data
  assert.deepEqual(summary.dashboards.map(d => [d.name, d.widgetCount]), [['Navigation', 7], ['Night watch', 0]])
  const detail = (await call('get_kip_dashboards', { config: 'default', dashboard: 'navigation' })).data.dashboard
  assert.equal(detail.widgets[0].type, 'widget-numeric')
  assert.deepEqual(detail.widgets[0].paths[0], { key: 'numericPath', path: 'self.navigation.speedOverGround', source: 'default', convertUnitTo: 'knots', sampleTime: 500 })
  assert.equal((await call('get_kip_dashboards', { config: 'default', dashboard: 1 })).data.dashboard.name, 'Night watch')
  assert.equal((await call('get_kip_dashboards', { config: 'backup-2025' })).data.supported, false)
  assert.equal((await call('get_kip_dashboards', { config: 'missing' })).error.code, 'NOT_FOUND')
})

test('check reports path health and layout problems', async t => {
  const call = await connect(t, appFor(setup()), adminAs('mcp-admin'))
  const r = (await call('check_kip_dashboards', { config: 'default' })).data
  const by = w => r.findings.filter(f => f.widget === w)
  assert.equal(by('w1').length, 0, 'fresh SOG is fine')
  assert.equal(by('w2')[0].status, 'stale')
  assert.equal(by('w3')[0].status, 'no_data')
  assert.equal(by('w4')[0].status, 'outside_allowed_prefixes')
  assert.equal(by('w5').find(f => f.status)?.status, 'source_not_reporting')
  assert.deepEqual(by('w5').find(f => f.status).availableSources, ['vedirect.ttyUSB0'])
  assert.ok(by('w5').some(f => f.issue === 'wider_than_24_column_grid'))
  assert.equal(by('w6')[0].status, 'other_context')
  assert.ok(by('w7').some(f => f.issue === 'no_path_configured') === false, 'widgets without paths are not flagged')
  assert.ok(r.findings.some(f => f.issue === 'widgets_overlap' && f.widget === 'w3+w4'))
  assert.ok(r.findings.some(f => f.dashboard === 'Night watch' && f.issue === 'empty_dashboard'))
  assert.equal(r.pathStatusCounts.ok, 1)
  const one = (await call('check_kip_dashboards', { config: 'default', dashboard: 'Night watch' })).data
  assert.equal(one.dashboardsChecked, 1)
})

test('object members use the parent value; a single selected source is listed', async t => {
  const file = kipFile()
  file.default.dashboards = [{ id: 'd', name: 'Boat', configuration: [
    widget('pos', 'widget-position', 0, 0, 4, 4, 'Position', { latPath: p('self.navigation.position.latitude') }),
    widget('roll', 'widget-heel-gauge', 4, 0, 4, 4, 'Heel', { angle: p('self.navigation.attitude.roll') }),
    widget('pitch', 'widget-horizon', 8, 0, 4, 4, 'Pitch', { angle: p('self.navigation.attitude.pitch') }),
    widget('time', 'widget-datetime', 22, 0, 4, 4, 'Time', { gaugePath: p('self.navigation.datetime', { source: 'nmea2.GP' }) }),
    widget('ais', 'widget-ais-radar', 0, 8, 4, 4, 'AIS', {})
  ] }]
  const extra = {
    'navigation.position': { value: { latitude: 52, longitude: 4 }, timestamp: now(), $source: 'gps.1' },
    'navigation.attitude': { value: { roll: 0.1, pitch: null }, timestamp: now(), $source: 'imu.1' },
    'navigation.datetime': { value: now(), timestamp: now(), $source: 'gps.1' }
  }
  const app = { ...appFor(setup({ 'mcp-admin': { '11.0.0': file } })), getSelfPath: q => extra[q] }
  const r = (await (await connect(t, app, adminAs('mcp-admin')))('check_kip_dashboards', { config: 'default' })).data
  assert.deepEqual(r.pathStatusCounts, { ok: 2, no_data: 1, source_not_reporting: 1 })
  assert.equal(r.findings.find(f => f.widget === 'pitch').status, 'no_data')
  assert.deepEqual(r.findings.find(f => f.widget === 'time' && f.status).availableSources, ['gps.1'])
  const wide = r.findings.find(f => f.issue === 'wider_than_24_column_grid')
  assert.deepEqual([wide.title, wide.x, wide.w], ['Time', 22, 4])
  assert.deepEqual(r.uncheckedWidgetTypes, { 'widget-ais-radar': 1 })
  // Reading the parent must not bypass the operator's prefixes.
  const narrow = createServer(app, settingsSchema.parse({ allowedHosts: ['localhost'], pathPrefixes: ['navigation.position.latitude'] }), adminAs('mcp-admin'))
  const client = new Client({ name: 'test', version: '1' })
  const [a, b] = InMemoryTransport.createLinkedPair(); await narrow.connect(a); await client.connect(b)
  t.after(async () => { await client.close(); await narrow.close() })
  const n = (await client.callTool({ name: 'check_kip_dashboards', arguments: { config: 'default' } })).structuredContent.data
  assert.ok(['no_data', 'unavailable'].includes(n.findings.find(f => f.widget === 'pos').status))
})

test('a report full of findings stays within the response bound', async t => {
  const file = kipFile()
  file.default.dashboards = [{ id: 'd', name: 'Big', configuration: Array.from({ length: 150 }, (_, i) =>
    widget('00000000-0000-4000-8000-' + String(i).padStart(12, '0'), 'widget-numeric', 0, i, 1, 1, 'Widget number ' + i, { numericPath: p('self.environment.wind.angleTrueWater' + i) })) }]
  const r = await (await connect(t, appFor(setup({ 'mcp-admin': { '11.0.0': file } })), adminAs('mcp-admin')))('check_kip_dashboards', { config: 'default' })
  assert.equal(r.ok, true)
  assert.equal(r.data.findings.length, 80)
  assert.equal(r.data.findingsTruncated, true)
})

test('scopes: own config for everyone, other users and global only for admins', async t => {
  const configPath = setup({ crew: { '11.0.0': kipFile() }, 'mcp-admin': { '11.0.0': kipFile() }, '@global': { '11.0.0': kipFile() } })
  const crew = await connect(t, appFor(configPath), reader('crew'))
  assert.equal((await crew('get_kip_dashboards')).ok, true)
  assert.equal((await crew('get_kip_dashboards', { scope: 'global' })).error.code, 'ADMIN_REQUIRED')
  assert.equal((await crew('get_kip_dashboards', { user: 'mcp-admin' })).error.code, 'ADMIN_REQUIRED')
  const admin = await connect(t, appFor(configPath), adminAs('mcp-admin'))
  assert.equal((await admin('get_kip_dashboards', { user: 'crew' })).ok, true)
  assert.equal((await admin('get_kip_dashboards', { scope: 'global' })).ok, true)
  assert.equal((await admin('get_kip_dashboards', { user: '..' })).error.code, 'UNSUPPORTED')
})

test('missing, old, invalid and oversized files are reported safely', async t => {
  const notFound = (await (await connect(t, appFor(setup({ 'mcp-admin': { '9.0.0': kipFile() } })), adminAs('mcp-admin')))('get_kip_dashboards')).data
  assert.equal(notFound.found, false)
  assert.deepEqual(notFound.versionsOnDisk, ['9.0.0'])
  assert.match(notFound.hint, /Login to Server/)
  const none = (await (await connect(t, appFor(setup({})), adminAs('mcp-admin')))('get_kip_dashboards')).data
  assert.deepEqual(none.versionsOnDisk, [])
  const invalid = await connect(t, appFor(setup({ 'mcp-admin': { '11.0.0': '{not json' } })), adminAs('mcp-admin'))
  assert.equal((await invalid('get_kip_dashboards')).error.code, 'INVALID_DATA')
  const big = await connect(t, appFor(setup({ 'mcp-admin': { '11.0.0': JSON.stringify({ a: 'x'.repeat(2.1 * 1024 * 1024) }) } })), adminAs('mcp-admin'))
  assert.equal((await big('get_kip_dashboards')).error.code, 'RESULT_TOO_LARGE')
  const noConfigPath = await connect(t, { getSelfPath: () => undefined }, adminAs('mcp-admin'))
  assert.equal((await noConfigPath('get_kip_dashboards')).error.code, 'UNSUPPORTED')
})

test('reader rejects unsafe identifiers and never writes', () => {
  const configPath = setup()
  const before = fs.readFileSync(path.join(configPath, 'applicationData', 'users', 'mcp-admin', 'kip', '11.0.0.json'), 'utf8')
  const r = new KipConfigReader({ config: { configPath } })
  for (const bad of ['..', '.', 'a/b', 'a\\b', '']) assert.throws(() => r.read('user', bad), /UNSUPPORTED/)
  r.read('user', 'mcp-admin')
  assert.equal(fs.readFileSync(path.join(configPath, 'applicationData', 'users', 'mcp-admin', 'kip', '11.0.0.json'), 'utf8'), before)
})
