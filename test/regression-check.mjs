import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const home = mkdtempSync(fileURLToPath(new URL('.tmp-regression-', import.meta.url)))
process.env.DSH_HOME = home
mkdirSync(join(home, 'magpie-connector'))
const ownedSkillText = '# locally uploaded fixture\n'
const ownedSkillHash = createHash('sha256').update(ownedSkillText).digest('hex')
const libraryPage = 'http://fixture.test:3430'
writeFileSync(join(home, 'magpie-connector/state.json'), JSON.stringify({
  baseUrl: 'http://fixture.test', key: 'fixture', memoryDigest: false, quotaRefresh: { mode: 'off' }, defaultModel: 'backup',
  skillUploads: {
    'owned-skill': { hash: ownedSkillHash, uploadedAt: 1765750000000, page: libraryPage },
    'changed-skill': { hash: createHash('sha256').update('# previous upload').digest('hex'), uploadedAt: 1765750000001, page: libraryPage },
    'no-backup': { hash: ownedSkillHash, uploadedAt: 1765750000002, page: libraryPage },
  },
}))
const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
assert.equal(manifest.version, '0.10.2')
assert.equal(manifest.engines.dsh, '>=0.2.3')
const { apply, internals: i } = await import('../index.js')
const failures = []
const check = async (name, fn) => {
  try { await fn(); console.log('PASS', name) }
  catch (error) { failures.push(name); console.error('FAIL', name, error.message) }
}
const originalFetch = globalThis.fetch
const routes = []
let providers = { magpie: { models: [{ id: 'fixed' }] }, audit: { models: [{ id: 'old' }, { id: 'gone' }] } }
let selectedModel = 'audit/gone'
const editor = {
  configuration: () => [
    { entry: { patchId: 'llm-pi-ai' }, override: { providers } },
    { entry: { patchId: 'agent-default-model' }, override: { model: selectedModel } },
  ],
  async edit(entry, change) {
    const next = change(entry.patchId === 'agent-default-model' ? { model: selectedModel } : { providers }, {})
    if (entry.patchId === 'agent-default-model') selectedModel = next.model || selectedModel
    else providers = next.providers || providers
  },
}
let cleanup
let migratedKey = ''
const secrets = new Map()
async function call(path, body, method = 'POST', raw) {
  let answer
  const req = { method, url: path, async *[Symbol.asyncIterator]() { yield Buffer.from(raw ?? JSON.stringify(body ?? {})) } }
  await routes.find((route) => route.path.endsWith(path)).handler(req, { writeHead() {}, end(value) { answer = JSON.parse(value) } })
  return answer
}
try {
  await apply({
    get: () => editor, configEditor: editor,
    webServer: { register(route) { routes.push(route); return () => {} } },
    mcpManager: { register: () => () => {}, list: () => [] },
    credentials: { resolve: async () => undefined, set: async (name, value) => { secrets.set(name, value); if (name === 'MAGPIE_API_KEY') migratedKey = value } }, commands: { register: () => () => {} },
    systemPrompt: { context: () => () => {} }, skills: { registerProvider: () => () => {} },
    effect(fn) { cleanup = fn() },
  })
  await check('every registered web route requires native DSH authentication', () => {
    assert.ok(routes.length > 0)
    assert.ok(routes.every((route) => route.auth === 'required'))
  })
  await check('legacy plaintext credential migrates to secure storage', () => {
    assert.equal(migratedKey, 'fixture')
    assert.equal(Object.hasOwn(JSON.parse(readFileSync(join(home, 'magpie-connector/state.json'), 'utf8')), 'key'), false)
  })
  globalThis.fetch = async () => Response.json({ data: [{ id: 'new' }] })
  await check('wallet cents and unit survive aggregation', () => {
    const row = i.aggregateQuota([{ provider: 'w', kind: 'balance', balance: '12.34 credits' }, { provider: 'w', kind: 'balance', balance: '2.01 credits' }])[0]
    assert.equal(row.remainingAmount, 14.35)
    assert.equal(row.display, '14.35 credits')
  })
  await check('currency prefixes and ratio balances are parsed', () => {
    assert.equal(i.parseAmount('$12.34'), 12.34)
    assert.equal(i.parseAmount('12.34 / 20.00 credits'), 12.34)
  })
  await check('incompatible units are not added together', () => {
    const row = i.aggregateQuota([
      { provider: 'mixed', kind: 'balance', balance: '$10' },
      { provider: 'mixed', kind: 'balance', balance: '20 credits' },
    ])[0]
    assert.equal(row.remainingAmount, null)
    assert.match(row.display, /\$10.*20 credits/)
  })
  await check('Web UI rejects a different host before sending the key', async () => {
    let called = false
    globalThis.fetch = async () => { called = true; throw new Error('unexpected fetch') }
    await assert.rejects(() => i.webSession({ baseUrl: 'https://magpie.example' }, 'secret', 'https://collector.example'), /同一主机/)
    assert.equal(called, false)
    globalThis.fetch = async () => Response.json({ data: [{ id: 'new' }] })
  })
  await check('missing window data stays unknown', () => {
    const row = i.aggregateQuota([{ provider: 'p', windows: [{ name: 'Credits', remaining: null, balance: null, display: 'unavailable' }] }])[0]
    assert.equal(row.remaining, null)
    assert.equal(row.used, null)
    assert.equal(row.remainingAmount, null)
  })
  await check('skill source classification requires matching content and library origin', () => {
    const records = {
      'owned-skill': { hash: ownedSkillHash, uploadedAt: 1765750000000, page: libraryPage },
      'changed-skill': { hash: ownedSkillHash, uploadedAt: 1765750000001, page: libraryPage },
      legacy: { hash: ownedSkillHash, uploadedAt: 1765750000002 },
    }
    assert.equal(i.isSkillUploadedByMe('owned-skill', ownedSkillText, records), true)
    assert.equal(i.isSkillUploadedByMe('changed-skill', '# edited remotely', records), false)
    assert.equal(i.isSkillUploadedByMe('library-default', ownedSkillText, records), false)
    assert.equal(i.isSkillUploadedByMe('owned-skill', undefined, records), false)
    assert.equal(i.isSkillUploadedByMe('owned-skill', ownedSkillText, records, 'http://fixture.test:3431'), false)
    assert.equal(i.isSkillUploadedByMe('legacy', ownedSkillText, records), false)
    assert.deepEqual(Object.keys(i.readSkillUploads(records)), ['owned-skill', 'changed-skill'])
  })
  await check('remote removal rechecks the uploaded content hash and honors backup choice', async () => {
    const calls = []
    const session = { page: libraryPage, call: async (...args) => {
      calls.push(args)
      if (args[1] === 'GET') return { text: ownedSkillText }
      return { ok: true }
    } }
    const result = await i.removeUploadedLibrarySkill(session, 'owned-skill')
    assert.equal(result.ok, true)
    assert.equal(result.keepBackup, true)
    assert.deepEqual(calls[1], ['/api/library/skills/remove', 'POST', { name: 'owned-skill' }])
    assert.equal(JSON.parse(readFileSync(join(home, 'magpie-connector/state.json'), 'utf8')).skillUploads['owned-skill'], undefined)

    const blockedCalls = []
    await assert.rejects(() => i.removeUploadedLibrarySkill({ page: libraryPage, call: async (...args) => {
      blockedCalls.push(args)
      return { text: '# changed after upload' }
    } }, 'changed-skill'), /内容与本机上传记录不一致/)
    assert.equal(blockedCalls.length, 1, 'hash mismatch must stop before remote deletion')
    await assert.rejects(() => i.removeUploadedLibrarySkill({ page: 'http://fixture.test:3431', call: () => assert.fail('other origin must not be contacted') }, 'no-backup'), /当前资源库的本机上传记录/)
    await assert.rejects(() => i.removeUploadedLibrarySkill({ page: libraryPage, call: () => assert.fail('unrecorded skill must not be contacted') }, 'library-default'), /当前资源库的本机上传记录/)
    const failure = new Error('HTTP 409 {"error":"fixture failure"}')
    await assert.rejects(() => i.removeUploadedLibrarySkill({ page: libraryPage, call: async (_path, method) => {
      if (method === 'GET') return { text: ownedSkillText }
      throw failure
    } }, 'no-backup'), (error) => error === failure)
    assert.ok(JSON.parse(readFileSync(join(home, 'magpie-connector/state.json'), 'utf8')).skillUploads['no-backup'], 'failed deletion retains provenance')
    calls.length = 0
    await i.removeUploadedLibrarySkill(session, 'no-backup', { keepBackup: false })
    assert.deepEqual(calls[1], ['/api/library/skills/remove', 'POST', { name: 'no-backup', noBackup: true }])
  })
  await check('tar link entries are not regular files', () => {
    const b = Buffer.alloc(1024)
    b.write('alpha/SKILL.md'); b.write('00000000000', 124); b[156] = 50
    assert.equal(i.tarFiles(b).has('alpha/SKILL.md'), false)
  })
  await check('fixed provider survives remove endpoint', async () => {
    const answer = await call('/models/remove', { provider: 'magpie', ids: ['fixed'], dropProvider: true })
    assert.equal(answer.ok, false)
    assert.ok(providers.magpie)
  })
  await check('replace with stale ids preserves complete previous config', async () => {
    const before = JSON.stringify(providers)
    const answer = await call('/models/inject', { provider: 'audit', ids: ['new', 'vanished'], replace: true })
    assert.equal(answer.ok, false)
    assert.equal(JSON.stringify(providers), before)
  })
  await check('model list includes ids no longer advertised', async () => {
    const answer = await call('/models', { provider: 'audit' })
    assert.deepEqual(answer.target.ids, ['old', 'gone'])
  })
  await check('automatic model sync replaces catalogue and falls back when current default disappears', async () => {
    globalThis.fetch = async () => Response.json({ data: [{ id: 'new' }, { id: 'backup' }] })
    const result = await i.syncInjectedModels({ get: () => editor }, 'audit')
    assert.deepEqual(providers.audit.models.map((model) => model.id), ['new', 'backup'])
    assert.equal(selectedModel, 'audit/backup')
    assert.deepEqual(result.removed, ['old', 'gone'])
  })
  await check('malformed JSON is not treated as a default action', async () => {
    const answer = await call('/ui', {}, 'POST', '{broken')
    assert.equal(answer.ok, false)
  })
  await check('GET does not disconnect', async () => {
    const answer = await call('/disconnect', {}, 'GET')
    assert.equal(answer.ok, false)
  })
  await check('upstream MCP empty reply is an error', async () => {
    globalThis.fetch = async () => new Response('', { headers: { 'mcp-session-id': 'test' } })
    const answer = await call('/hub', { action: 'tools' })
    assert.equal(answer.ok, false)
  })
  await check('remote row removal deletes only the locally pulled copy', async () => {
    const local = join(home, 'skills', 'fixture-skill')
    mkdirSync(local, { recursive: true })
    writeFileSync(join(local, 'SKILL.md'), '# fixture')
    writeFileSync(join(local, '.magpie-pulled'), 'from=http://fixture.test\nskill=fixture-skill\n')
    let remoteCalls = 0
    globalThis.fetch = async (url) => {
      remoteCalls++
      throw new Error(`unexpected remote request: ${url}`)
    }
    const request = { action: 'uninstall', name: 'fixture-skill' }
    assert.equal((await call('/skills', request)).ok, false)
    assert.equal(existsSync(local), true, 'missing confirmation keeps local folder')
    const removed = await call('/skills', { ...request, confirm: true })
    assert.equal(removed.ok, true)
    assert.equal(removed.localOnly, true)
    assert.equal(remoteCalls, 0, 'local removal performs no remote API calls')
    assert.equal(existsSync(local), false, 'pulled local folder is removed')
    const locals = await call('/skills', { action: 'locals' })
    assert.equal(locals.local.some((entry) => entry.dir === 'fixture-skill'), false)
    mkdirSync(local)
    writeFileSync(join(local, 'SKILL.md'), '# user original')
    assert.equal((await call('/skills', { ...request, confirm: true })).ok, false)
    assert.equal(readFileSync(join(local, 'SKILL.md'), 'utf8'), '# user original')
    assert.equal(remoteCalls, 0, 'local uninstall never contacts the remote library')
  })
  await check('web port falls back to 3430 and the page URL is derived', () => {
    assert.equal(i.readWebPort(undefined), 3430)
    assert.equal(i.readWebPort('0'), 3430)
    assert.equal(i.readWebPort(70000), 3430)
    assert.equal(i.readWebPort('3999'), 3999)
    assert.equal(i.pageUrlFor('http://magpie.local:3425', 3430), 'http://magpie.local:3430')
    assert.equal(i.pageUrlFor('https://box.example/v1', '8080'), 'https://box.example:8080')
  })
  await check('connect stores the web key separately and degrades silently when icons fail', async () => {
    globalThis.fetch = async (url) => {
      if (String(url).includes(':3999')) throw new Error('icon endpoint unreachable')
      return Response.json({ data: [], version: '1.2.3', models: [], servers: [] })
    }
    const answer = await call('/connect', { baseUrl: 'http://fixture.test:3425', key: 'gateway', webPort: 3999, webKey: 'websecret' })
    assert.equal(answer.ok, true)
    assert.equal(answer.webPort, 3999)
    assert.equal(answer.webPage, 'http://fixture.test:3999')
    assert.equal(answer.icons.ok, false)
    const state = JSON.parse(readFileSync(join(home, 'magpie-connector/state.json'), 'utf8'))
    assert.equal(state.webPort, 3999)
    assert.equal(Object.hasOwn(state, 'webKey'), false)
    assert.equal(secrets.get('MAGPIE_WEB_KEY'), 'websecret')
    assert.equal(secrets.get('MAGPIE_API_KEY'), 'gateway')
  })
  await check('invalid web port is rejected before anything is saved', async () => {
    const answer = await call('/connect', { baseUrl: 'http://fixture.test:3425', key: 'gateway', webPort: 70000 })
    assert.equal(answer.ok, false)
    assert.match(answer.error, /管理端口/)
  })
  await check('connect preserves UI edits made while health is pending', async () => {
    let entered
    let release
    const started = new Promise((resolve) => { entered = resolve })
    const gate = new Promise((resolve) => { release = resolve })
    globalThis.fetch = async (url) => {
      if (String(url).endsWith('/api/hello')) { entered(); await gate }
      if (String(url).includes(':3999')) throw new Error('icons offline')
      return Response.json({ data: [], version: 'fixture' })
    }
    const pending = call('/connect', { baseUrl: 'http://fixture.test:3425', key: 'gateway' })
    await started
    try {
      assert.equal((await call('/ui', { providerName: 'during-health', showQuota: false })).ok, true)
    } finally { release() }
    assert.equal((await pending).ok, true)
    const state = JSON.parse(readFileSync(join(home, 'magpie-connector/state.json'), 'utf8'))
    assert.equal(state.providerName, 'during-health')
    assert.equal(state.showQuota, false)
  })
  await check('disconnect ordered after a pending connect stays disconnected', async () => {
    let entered
    let release
    const started = new Promise((resolve) => { entered = resolve })
    const gate = new Promise((resolve) => { release = resolve })
    globalThis.fetch = async (url) => {
      if (String(url).endsWith('/api/hello')) { entered(); await gate }
      if (String(url).includes(':3999')) throw new Error('icons offline')
      return Response.json({ data: [], version: 'fixture' })
    }
    const connecting = call('/connect', { baseUrl: 'http://fixture.test:3425', key: 'gateway' })
    await started
    const disconnecting = call('/disconnect', {})
    // Let the second handler enter before completing the first health probe.
    await new Promise((resolve) => setImmediate(resolve))
    release()
    const answers = await Promise.all([connecting, disconnecting])
    assert.ok(answers.every((answer) => answer.ok))
    assert.equal(JSON.parse(readFileSync(join(home, 'magpie-connector/state.json'), 'utf8')).disconnected, true)
  })
  await check('failed connection does not poison subsequent connection writes', async () => {
    globalThis.fetch = async () => { throw new Error('fixture offline') }
    assert.equal((await call('/connect', { baseUrl: 'http://fixture.test:3425', key: 'gateway' })).ok, false)
    globalThis.fetch = async (url) => {
      if (String(url).includes(':3999')) throw new Error('icons offline')
      return Response.json({ data: [], version: 'fixture' })
    }
    assert.equal((await call('/connect', { baseUrl: 'http://fixture.test:3425', key: 'gateway' })).ok, true)
  })
  await check('icon pull and skill push reuse the stored web key', async () => {
    globalThis.fetch = async () => { throw new Error('network down') }
    const pull = await call('/icons/pull', {})
    assert.equal(pull.ok, false)
    assert.doesNotMatch(pull.error, /先到「连接」页填/)
    const push = await call('/skills', { action: 'push', dir: join(home, 'no-such-skill') })
    assert.equal(push.ok, false)
    assert.doesNotMatch(push.error, /Web UI 密钥/)
  })
} finally {
  cleanup?.()
  globalThis.fetch = originalFetch
  rmSync(home, { recursive: true, force: true })
}
assert.deepEqual(failures, [], 'regressions remain')
console.log('regression-check ok')
