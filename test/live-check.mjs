import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { gzipSync } from 'node:zlib'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'

const gui = process.env.MGC_GUI
const home = process.env.DSH_HOME
const FIXTURE_API_KEY = ['fixture', 'live', 'key'].join('-')
const FIXTURE_WEB_COOKIE = ['fixture', 'cookie=fixture'].join('-')
assert.ok(gui && home, 'set MGC_GUI and DSH_HOME for the running disposable DSH profile')
assert.ok(realpathSync(home).startsWith(realpathSync(tmpdir()) + sep), 'use an OS-temporary DSH_HOME')
assert.equal(new URL(gui).hostname, '127.0.0.1', 'live check is loopback only')
let checks = 0
let sessionCookie = ''
if (process.env.MGC_TOKEN) {
  const handshake = await fetch(`${gui}/?token=${encodeURIComponent(process.env.MGC_TOKEN)}`, { redirect: 'manual' })
  sessionCookie = (handshake.headers.get('set-cookie') || '').split(';')[0]
  assert.ok(sessionCookie, 'the web token handshake did not set a session cookie')
}
const baseHeaders = { origin: gui, ...(sessionCookie ? { cookie: sessionCookie } : {}) }
async function check(name, fn) { await fn(); checks++; console.log('PASS', name) }
await check('unauthenticated read and write routes return 401/403', async () => {
  const read = await fetch(`${gui}/api/magpie-connector/state`, {
    headers: { origin: gui },
    signal: AbortSignal.timeout(10000),
  })
  assert.ok([401, 403].includes(read.status), `GET /state returned ${read.status}`)
  const write = await fetch(`${gui}/api/magpie-connector/skills`, {
    method: 'POST',
    headers: { origin: gui, 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'save', name: 'auth-probe', content: '# probe' }),
    signal: AbortSignal.timeout(10000),
  })
  assert.ok([401, 403].includes(write.status), `POST /skills returned ${write.status}`)
})
async function api(path, body, method, raw) {
  const response = await fetch(`${gui}/api/magpie-connector${path}`, {
    signal: AbortSignal.timeout(60000),
    method: method || (body === undefined ? 'GET' : 'POST'),
    headers: { ...baseHeaders, ...(body !== undefined || raw !== undefined ? { 'content-type': 'application/json' } : {}) },
    ...(body !== undefined || raw !== undefined ? { body: raw ?? JSON.stringify(body) } : {}),
  })
  assert.equal(response.status, 200)
  return response.json()
}
let remote = null
const remoteSkills = new Map()
const libraryOrder = []
const libraryCalls = []
let remoteRemoveCalls = 0
let failSave = false
let healthGate = null
function holdHealth() {
  let entered, release
  const started = new Promise((resolve) => { entered = resolve })
  const wait = new Promise((resolve) => { release = resolve })
  healthGate = { entered, wait }
  return { started: () => Promise.race([started, new Promise((_, reject) => {
    const timeout = setTimeout(() => reject(new Error('health probe did not arrive')), 10000)
    timeout.unref()
  })]), release: () => { healthGate = null; release() } }
}
function tarGz(entries) {
  const blocks = []
  for (const [path, content] of entries) {
    const body = Buffer.from(content)
    const header = Buffer.alloc(512)
    header.write(path, 0, 100, 'utf8')
    header.write('0000644\0', 100, 8, 'ascii')
    header.write('0000000\0', 108, 8, 'ascii')
    header.write('0000000\0', 116, 8, 'ascii')
    header.write(body.length.toString(8).padStart(11, '0') + '\0', 124, 12, 'ascii')
    header.write('00000000000\0', 136, 12, 'ascii')
    header.fill(32, 148, 156)
    header[156] = 48
    header.write('ustar\0', 257, 6, 'ascii')
    header.write('00', 263, 2, 'ascii')
    const checksum = header.reduce((sum, byte) => sum + byte, 0)
    header.write(checksum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii')
    blocks.push(header, body, Buffer.alloc((512 - (body.length % 512)) % 512))
  }
  blocks.push(Buffer.alloc(1024))
  return gzipSync(Buffer.concat(blocks))
}
const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://fixture')
  const send = (value, status = 200) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(value)) }
  if (url.pathname === '/') { res.writeHead(303, { 'set-cookie': `${FIXTURE_WEB_COOKIE}; Path=/` }); return res.end() }
  if (url.pathname.startsWith('/api/library/')) {
    if (req.headers.cookie !== FIXTURE_WEB_COOKIE) return send({ error: 'cookie missing' }, 401)
    let raw = ''; for await (const part of req) raw += part
    const body = raw ? JSON.parse(raw) : {}
    libraryCalls.push({ method: req.method, path: url.pathname, name: url.searchParams.get('name') || body.name || '', file: url.searchParams.get('file') || body.file || '', was: body.was, text: body.text })
    if (url.pathname === '/api/library/skill') {
      const text = remoteSkills.get(url.searchParams.get('name'))
      return text === undefined ? send({ error: 'not found' }, 404) : send({ text })
    }
    if (url.pathname.endsWith('/create')) { remote = '# created'; remoteSkills.set(body.name, remote); libraryOrder.push(`create:${body.name}`); return send({ ok: true }) }
    if (url.pathname.endsWith('/save')) {
      if (failSave) return send({ error: 'fixture save failed', detail: 'raw upstream payload' }, 503)
      if (body.was !== remoteSkills.get(body.name)) return send({ error: 'changed since opened' }, 409)
      remote = body.text; remoteSkills.set(body.name, body.text); libraryOrder.push(`save:${body.name}`); return send({ ok: true })
    }
  }
  if (req.headers.authorization !== `Bearer ${FIXTURE_API_KEY}`) return send({ error: 'bad key' }, 401)
  if (url.pathname.startsWith('/mcp/')) { res.writeHead(200, { 'mcp-session-id': 'fixture' }); return res.end() }
  if (url.pathname === '/api/hello' || url.pathname === '/api/version') {
    const gate = healthGate
    if (gate && url.pathname === '/api/hello') { gate.entered(); await gate.wait }
    return send({ version: 'fixture' })
  }
  if (url.pathname === '/v1/magpie/limit') return send({ key: 'fixture', full: true })
  if (url.pathname === '/v1/magpie/mcp') return send({ servers: [] })
  if (url.pathname === '/v1/models') {
    if (url.searchParams.has('format')) return res.end('fixture/model\n')
    return send({ data: [{ id: 'fixture/model' }] })
  }
  if (url.pathname === '/v1/magpie/quotas') return send({ data: [
    { provider: 'wallet', kind: 'balance', balance: '12.34 credits' },
    { provider: 'wallet', kind: 'balance', balance: '2.01 credits' },
  ] })
  if (url.pathname === '/v1/magpie/quotas/cards') return send({ data: [] })
  if (url.pathname === '/v1/magpie/skills.tar.gz') {
    const archive = tarGz([...remoteSkills].map(([name, text]) => [`${name}/SKILL.md`, text]))
    res.writeHead(200, { 'content-type': 'application/gzip' }); return res.end(archive)
  }
  return send({ error: 'not found' }, 404)
})
await new Promise((done) => server.listen(0, '127.0.0.1', done))
const origin = `http://127.0.0.1:${server.address().port}`
const dir = mkdtempSync(join(home, 'live-skill-'))
writeFileSync(join(dir, 'SKILL.md'), '---\nname: live-check\ndescription: fixture\n---\n# Live check\n')
try {
  await check('real DSH mounted plugin state route', async () => assert.equal((await api('/state')).hubAgent, 'dsh'))
  await check('real HTTP malformed body preserves state', async () => {
    const before = await api('/state')
    assert.equal((await api('/ui', {}, 'POST', '{broken')).ok, false)
    assert.equal((await api('/state')).showQuota, before.showQuota)
  })
  await check('real HTTP GET disconnect is side-effect free', async () => assert.equal((await api('/disconnect')).ok, false))
  await check('real profile persists UI settings', async () => {
    assert.equal((await api('/ui', { showQuota: false, memoryDigest: false, quotaRefresh: { mode: 'off' } })).ok, true)
    assert.equal((await api('/state')).showQuota, false)
  })
  await check('connect fixture through real host routes', async () => {
    const result = await api('/connect', { baseUrl: origin, key: FIXTURE_API_KEY })
    assert.equal(result.ok, true); assert.equal(result.health.ok, true)
  })
  await check('real pending connect preserves concurrent UI edits', async () => {
    const gate = holdHealth()
    const connecting = api('/connect', { baseUrl: origin })
    try {
      await gate.started()
      assert.equal((await api('/ui', { providerName: 'during-health', showQuota: false })).ok, true)
    } finally { gate.release() }
    assert.equal((await connecting).ok, true)
    const state = await api('/state')
    assert.equal(state.providerName, 'during-health')
    assert.equal(state.showQuota, false)
  })
  await check('real disconnect waits for pending connect and remains disconnected', async () => {
    const gate = holdHealth()
    const connecting = api('/connect', { baseUrl: origin })
    let disconnecting
    try {
      await gate.started()
      disconnecting = api('/disconnect', {})
      const settled = await Promise.race([disconnecting.then(() => true), new Promise((resolve) => setTimeout(() => resolve(false), 150))])
      assert.equal(settled, false, 'disconnect must wait behind connect')
    } finally { gate.release() }
    assert.equal((await connecting).ok, true)
    assert.equal((await disconnecting).ok, true)
    assert.equal((await api('/state')).configured, false)
    assert.equal((await api('/connect', { baseUrl: origin })).ok, true)
  })
  await check('credential is masked and absent from persisted state', async () => {
    const state = await api('/state')
    const persisted = readFileSync(join(home, 'magpie-connector', 'state.json'), 'utf8')
    assert.equal(state.configured, true); assert.ok(!JSON.stringify(state).includes(FIXTURE_API_KEY))
    assert.ok(!persisted.includes(FIXTURE_API_KEY)); assert.equal(Object.hasOwn(JSON.parse(persisted), 'key'), false)
  })
  await check('wallet cents survive real gateway route', async () => {
    const result = await api('/quota', { fresh: true })
    assert.equal(result.ok, true); assert.equal(result.providers[0].remainingAmount, 14.35)
  })
  await check('real host protects fixed provider', async () => assert.equal((await api('/models/remove', { provider: 'magpie', ids: ['x'], dropProvider: true })).ok, false))
  await check('empty MCP reply fails on real host', async () => assert.equal((await api('/hub', { action: 'tools' })).ok, false))
  const upload = { action: 'push', dir, webKey: 'fixture-web-key', webUrl: origin }
  await check('new skill upload calls create then reads the created SKILL.md and saves with exact was', async () => {
    libraryCalls.length = 0
    const result = await api('/skills', upload)
    assert.equal(result.ok, true); assert.equal(result.operation, 'create')
    const createIndex = libraryCalls.findIndex((call) => call.path.endsWith('/create'))
    const probeIndex = libraryCalls.findIndex((call) => call.method === 'GET' && call.path === '/api/library/skill')
    const getIndex = libraryCalls.findIndex((call, index) => index > createIndex && call.method === 'GET' && call.path === '/api/library/skill')
    const saveIndex = libraryCalls.findIndex((call) => call.path.endsWith('/save'))
    assert.ok(probeIndex >= 0 && probeIndex < createIndex && createIndex < getIndex && getIndex < saveIndex)
    const get = libraryCalls[getIndex]
    assert.equal(get.name, 'live-check'); assert.equal(get.file, 'SKILL.md')
    assert.equal(libraryCalls[saveIndex].was, '# created')
    assert.equal(libraryCalls[saveIndex].text, readFileSync(join(dir, 'SKILL.md'), 'utf8'))
    assert.match(remote, /# Live check/)
  })
  await check('same-name upload reads existing SKILL.md and overwrites with exact was', async () => {
    libraryCalls.length = 0
    const previous = remoteSkills.get('live-check')
    const result = await api('/skills', upload)
    assert.equal(result.ok, true); assert.equal(result.operation, 'overwrite')
    const get = libraryCalls.find((call) => call.method === 'GET' && call.path === '/api/library/skill')
    const save = libraryCalls.find((call) => call.path.endsWith('/save'))
    assert.equal(get.name, 'live-check'); assert.equal(get.file, 'SKILL.md')
    assert.equal(save.was, previous)
    assert.equal(save.text, readFileSync(join(dir, 'SKILL.md'), 'utf8'))
    assert.equal(libraryCalls.some((call) => call.path.endsWith('/create')), false)
    assert.equal(remoteSkills.get('live-check'), readFileSync(join(dir, 'SKILL.md'), 'utf8'))
  })
  await check('remove deletes only tracked local copy and leaves remote body untouched', async () => {
    const skillName = 'live-remove'
    remoteSkills.set(skillName, '# remote fixture stays')
    const installed = await api('/skills', { action: 'install', name: skillName })
    assert.equal(installed.ok, true)
    const localPath = join(home, 'skills', skillName)
    assert.equal(existsSync(join(localPath, '.magpie-pulled')), true)
    const beforeRemoves = remoteRemoveCalls
    const removed = await api('/skills', { action: 'remove', name: skillName, confirm: true, webKey: 'fixture-web-key', webUrl: origin })
    assert.equal(removed.ok, true); assert.equal(removed.localOnly, true)
    assert.equal(existsSync(localPath), false)
    const locals = await api('/skills', { action: 'locals' })
    assert.equal(locals.local.some((item) => item.name === skillName), false)
    assert.equal(remoteSkills.get(skillName), '# remote fixture stays')
    assert.equal(remoteRemoveCalls, beforeRemoves)
  })
  await check('single upload failure releases the write lock', async () => {
    const local = join(home, 'skills', 'live-failure')
    mkdirSync(local, { recursive: true })
    writeFileSync(join(local, 'SKILL.md'), '# replacement snapshot')
    remoteSkills.set('live-failure', '# existing failure fixture')
    const request = { action: 'push', dir: local, webKey: 'fixture-web-key', webUrl: origin }
    try {
      failSave = true
      const result = await api('/skills', request)
      assert.equal(result.ok, false)
      assert.match(result.error, /\/api\/library\/skills\/save → HTTP 503 \{"error":"fixture save failed","detail":"raw upstream payload"\}/)
      failSave = false
      const retry = await api('/skills', request)
      assert.equal(retry.ok, true)
      assert.equal(remoteSkills.get('live-failure'), '# replacement snapshot')
    } finally {
      failSave = false
      rmSync(local, { recursive: true, force: true })
    }
  })
  await check('disconnect disables service then stored credential reconnects without resubmission', async () => {
    assert.equal((await api('/disconnect', {})).ok, true)
    assert.equal((await api('/state')).configured, false)
    const result = await api('/connect', { baseUrl: origin })
    assert.equal(result.ok, true); assert.equal(result.health.ok, true)
  })
  await check('real connect stores web key + port and degrades icons silently', async () => {
    const result = await api('/connect', { baseUrl: origin, webPort: 1, webKey: 'fixture-web-key' })
    assert.equal(result.ok, true)
    assert.equal(result.webPort, 1)
    assert.equal(result.webPage, 'http://127.0.0.1:1')
    assert.equal(result.icons.ok, false)
    const state = await api('/state')
    assert.equal(state.hasWebKey, true)
    assert.equal(state.webPort, 1)
    assert.ok(!JSON.stringify(state).includes('fixture-web-key'))
  })
  await check('real icon pull reuses the stored web key instead of demanding one', async () => {
    const result = await api('/icons/pull', {})
    assert.equal(result.ok, false)
    assert.doesNotMatch(result.error, /先到「连接」页填/)
  })
  console.log(`live-check ok: ${checks} assertions on the mounted DSH plugin`)
} finally {
  await api('/disconnect', {}).catch(() => {})
  await new Promise((done) => server.close(done))
  rmSync(dir, { recursive: true, force: true })
}
