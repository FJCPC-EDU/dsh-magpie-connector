import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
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
async function api(path, body, method, raw) {
  const response = await fetch(`${gui}/api/magpie-connector${path}`, {
    method: method || (body === undefined ? 'GET' : 'POST'),
    headers: { ...baseHeaders, ...(body !== undefined || raw !== undefined ? { 'content-type': 'application/json' } : {}) },
    ...(body !== undefined || raw !== undefined ? { body: raw ?? JSON.stringify(body) } : {}),
  })
  assert.equal(response.status, 200)
  return response.json()
}
let remote = null
const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://fixture')
  const send = (value, status = 200) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(value)) }
  if (url.pathname === '/') { res.writeHead(303, { 'set-cookie': `${FIXTURE_WEB_COOKIE}; Path=/` }); return res.end() }
  if (url.pathname.startsWith('/api/library/')) {
    if (req.headers.cookie !== FIXTURE_WEB_COOKIE) return send({ error: 'cookie missing' }, 401)
    let raw = ''; for await (const part of req) raw += part
    const body = raw ? JSON.parse(raw) : {}
    if (url.pathname === '/api/library/skill') return remote === null ? send({ error: 'not found' }, 404) : send({ text: remote })
    if (url.pathname.endsWith('/create')) { remote = '# created'; return send({ ok: true }) }
    if (url.pathname.endsWith('/save')) {
      if (body.was !== remote) return send({ error: 'changed since opened' }, 409)
      remote = body.text; return send({ ok: true })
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
  await check('route defaults to preserve existing remote skill', async () => assert.equal((await api('/skills', upload)).ok, false))
  await check('explicit overwrite runs optimistic save', async () => assert.equal((await api('/skills', { ...upload, overwrite: true })).ok, true))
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
