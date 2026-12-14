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
let failRemoval = false
let failSave = false
let removalGate = null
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
    if (url.pathname === '/api/library/skill') {
      const text = remoteSkills.get(url.searchParams.get('name'))
      return text === undefined ? send({ error: 'not found' }, 404) : send({ text })
    }
    if (url.pathname.endsWith('/remove')) {
      if (removalGate) { removalGate.enter(); await removalGate.wait }
      if (failRemoval) return send({ error: 'fixture removal failed' }, 503)
      libraryOrder.push(`remove:${body.name}`); remoteSkills.delete(body.name); return send({ ok: true })
    }
    if (url.pathname.endsWith('/create')) { remote = '# created'; remoteSkills.set(body.name, remote); libraryOrder.push(`create:${body.name}`); return send({ ok: true }) }
    if (url.pathname.endsWith('/save')) {
      if (failSave) return send({ error: 'fixture save failed' }, 503)
      if (body.was !== remoteSkills.get(body.name)) return send({ error: 'changed since opened' }, 409)
      remote = body.text; remoteSkills.set(body.name, body.text); libraryOrder.push(`save:${body.name}`); return send({ ok: true })
    }
  }
  if (req.headers.authorization !== `Bearer ${FIXTURE_API_KEY}`) return send({ error: 'bad key' }, 401)
  if (url.pathname.startsWith('/mcp/')) { res.writeHead(200, { 'mcp-session-id': 'fixture' }); return res.end() }
  if (url.pathname === '/api/hello' || url.pathname === '/api/version') return send({ version: 'fixture' })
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
  await check('skill create/save runs through real host', async () => {
    const result = await api('/skills', upload)
    assert.equal(result.ok, true); assert.match(remote, /# Live check/)
  })
  await check('existing remote skill asks for confirmation without writing', async () => {
    const before = [...libraryOrder]
    const result = await api('/skills', upload)
    assert.equal(result.ok, true)
    assert.equal(result.needsConfirmation, true)
    assert.equal(result.name, 'live-check')
    assert.deepEqual(libraryOrder, before)
  })
  await check('explicit overwrite updates the original remote skill', async () => {
    assert.equal((await api('/skills', { ...upload, overwrite: true })).ok, true)
    assert.equal(remoteSkills.get('live-check'), readFileSync(join(dir, 'SKILL.md'), 'utf8'))
  })
  await check('fresh remote library listing catches an externally added name', async () => {
    const localSkill = join(home, 'skills', 'remote-added')
    mkdirSync(localSkill, { recursive: true })
    writeFileSync(join(localSkill, 'SKILL.md'), '---\nname: remote-added\ndescription: fixture\n---\n# External fixture\n')
    remoteSkills.set('remote-added', '# external remote fixture')
    const before = [...libraryOrder]
    const result = await api('/skills', { action: 'push', dir: localSkill, webKey: 'fixture-web-key', webUrl: origin })
    assert.equal(result.needsConfirmation, true)
    assert.equal(result.name, 'remote-added')
    assert.deepEqual(libraryOrder, before)
    rmSync(localSkill, { recursive: true, force: true })
  })
  await check('overwrite false prefixes a new remote name with ds-', async () => {
    const localSkill = join(home, 'skills', 'prefix-skill')
    mkdirSync(localSkill, { recursive: true })
    writeFileSync(join(localSkill, 'SKILL.md'), '---\nname: prefix-skill\ndescription: fixture\n---\n# Prefix fixture\n')
    const result = await api('/skills', { action: 'push', dir: localSkill, overwrite: false, webKey: 'fixture-web-key', webUrl: origin })
    assert.equal(result.ok, true)
    assert.equal(result.name, 'ds-prefix-skill')
    assert.equal(remoteSkills.get('ds-prefix-skill'), readFileSync(join(localSkill, 'SKILL.md'), 'utf8'))
    assert.equal(remoteSkills.has('prefix-skill'), false)
    rmSync(localSkill, { recursive: true, force: true })
  })
  await check('overwrite false silently replaces an existing ds- prefix', async () => {
    const localSkill = join(home, 'skills', 'prefix-conflict')
    mkdirSync(localSkill, { recursive: true })
    writeFileSync(join(localSkill, 'SKILL.md'), '---\nname: prefix-conflict\ndescription: fixture\n---\n# Prefix conflict\n')
    remoteSkills.set('ds-prefix-conflict', '# existing prefixed fixture')
    const before = [...libraryOrder]
    const result = await api('/skills', { action: 'push', dir: localSkill, overwrite: false, webKey: 'fixture-web-key', webUrl: origin })
    assert.equal(result.ok, true)
    assert.equal(result.name, 'ds-prefix-conflict')
    assert.equal(remoteSkills.get('ds-prefix-conflict'), readFileSync(join(localSkill, 'SKILL.md'), 'utf8'))
    assert.deepEqual(libraryOrder, [...before, 'save:ds-prefix-conflict'])
    rmSync(localSkill, { recursive: true, force: true })
  })
  await check('remote removal preserves local originals and permits uploading again', async () => {
    const localSkill = join(home, 'skills', 'live-remove')
    mkdirSync(localSkill, { recursive: true })
    writeFileSync(join(localSkill, 'SKILL.md'), '# local fixture')
    remoteSkills.set('live-remove', '# remote fixture')
    const request = { action: 'remove-remote', name: 'live-remove', webKey: 'fixture-web-key', webUrl: origin }
    assert.equal((await api('/skills', request)).ok, false)
    assert.equal(remoteSkills.has('live-remove'), true)
    assert.equal(existsSync(join(localSkill, 'SKILL.md')), true)
    assert.equal((await api('/skills', { ...request, confirm: true })).ok, true)
    assert.equal(remoteSkills.has('live-remove'), false)
    assert.equal(readFileSync(join(localSkill, 'SKILL.md'), 'utf8'), '# local fixture')
    assert.equal((await api('/skills', { ...upload, dir: localSkill, name: 'live-remove' })).ok, true)
    assert.equal(remoteSkills.has('live-remove'), true)
    rmSync(localSkill, { recursive: true, force: true })
  })
  await check('single upload failure releases the write lock', async () => {
    const local = join(home, 'skills', 'live-failure')
    mkdirSync(local, { recursive: true })
    writeFileSync(join(local, 'SKILL.md'), '# replacement snapshot')
    remoteSkills.set('live-failure', '# existing failure fixture')
    const request = { action: 'push', dir: local, overwrite: true, webKey: 'fixture-web-key', webUrl: origin }
    try {
      failSave = true
      const result = await api('/skills', request)
      assert.equal(result.ok, false)
      assert.match(result.error, /\/api\/library\/skills\/save → HTTP 503/)
      failSave = false
      const retry = await api('/skills', request)
      assert.equal(retry.ok, true)
      assert.equal(remoteSkills.get('live-failure'), '# replacement snapshot')
    } finally {
      failSave = false
      rmSync(local, { recursive: true, force: true })
    }
  })
  await check('concurrent remote write is blocked while a removal is pending', async () => {
    let enter, release
    const entered = new Promise((done) => { enter = done })
    const wait = new Promise((done) => { release = done })
    removalGate = { enter, wait }
    const first = api('/skills', { action: 'remove-remote', confirm: true, name: 'live-failure', webKey: 'fixture-web-key', webUrl: origin })
    try {
      let timeout
      try {
        await Promise.race([entered, new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error('removal fixture not reached')), 15000) })])
      } finally { clearTimeout(timeout) }
      const second = await api('/skills', upload)
      assert.equal(second.ok, false)
      assert.match(second.error, /资源库正在写入/)
    } finally {
      removalGate = null
      release()
      assert.equal((await first).ok, true)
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
