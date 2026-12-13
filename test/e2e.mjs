/**
 * End-to-end debug pass for the whole plugin: every host route, the hub tools,
 * artifact publish/read/delete, and skill install/uninstall against a stub
 * gateway. Run against a live DSH:
 *
 *   node test/e2e.mjs [http://127.0.0.1:<gui-port>]
 *
 * The skill half needs a gateway that serves a skills tarball, so the script
 * starts a throwaway HTTP server for it, points state.json at that server for
 * the skill checks, and puts the real connection back afterwards.
 */
import assert from 'node:assert/strict'

if (process.env.MGC_E2E !== '1' || !process.env.DSH_HOME) {
  console.log('e2e skipped: set MGC_E2E=1 and DSH_HOME to an isolated live-test profile')
  process.exit(0)
}
import { execFileSync } from 'node:child_process'
import { createServer } from 'node:http'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const GUI = (process.argv[2] || process.env.MGC_GUI || 'http://127.0.0.1:49930').replace(/\/+$/, '')
const API = `${GUI}/api/magpie-connector`
const DSH_HOME = process.env.DSH_HOME || join(homedir(), '.dsh')
const STATE_FILE = join(DSH_HOME, 'magpie-connector', 'state.json')
const SKILLS_DIR = join(DSH_HOME, 'skills')

let failures = 0
let checkCount = 0
function ok(condition, label) {
  checkCount += 1
  if (condition) {
    console.log(`  ok   ${label}`)
  } else {
    failures += 1
    console.log(`  FAIL ${label}`)
  }
}

async function api(path, body) {
  const init = body === undefined
    ? { method: 'GET', headers: { accept: 'application/json' } }
    : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
  const res = await fetch(`${API}/${path}`, init)
  const raw = await res.text()
  let payload
  try {
    payload = JSON.parse(raw)
  } catch {
    payload = { ok: false, error: `non-JSON ${res.status}: ${raw.slice(0, 120)}` }
  }
  return { status: res.status, payload }
}

const post = (path, body) => api(path, body ?? {})

/* ------------------------------------------------------------ skills stub */

function buildSkillsTar(dir, skills) {
  const root = join(dir, 'skills')
  mkdirSync(root, { recursive: true })
  for (const [name, markdown] of Object.entries(skills)) {
    mkdirSync(join(root, name, 'refs'), { recursive: true })
    writeFileSync(join(root, name, 'SKILL.md'), markdown, 'utf8')
    writeFileSync(join(root, name, 'refs', 'note.md'), `${name} note\n`, 'utf8')
  }
  writeFileSync(join(root, '.magpie-skills'), `${Object.keys(skills).join('\n')}\n`, 'utf8')
  const out = join(dir, 'skills.tar.gz')
  execFileSync('tar', ['-czf', out, '-C', root, '.'], { stdio: 'ignore' })
  return readFileSync(out)
}

async function withSkillsStub(tarball, run) {
  const server = createServer((req, res) => {
    if (req.url?.startsWith('/v1/magpie/skills.tar.gz')) {
      res.writeHead(200, { 'content-type': 'application/gzip' })
      res.end(tarball)
      return
    }
    res.writeHead(404, { 'content-type': 'application/json' })
    res.end('{"error":"not found"}')
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  const previous = JSON.parse(readFileSync(STATE_FILE, 'utf8'))
  writeFileSync(STATE_FILE, `${JSON.stringify({ ...previous, baseUrl: `http://127.0.0.1:${port}`, key: 'stub' }, null, 2)}\n`, 'utf8')
  try {
    await run()
  } finally {
    writeFileSync(STATE_FILE, `${JSON.stringify(previous, null, 2)}\n`, 'utf8')
    await new Promise((resolve) => server.close(resolve))
  }
}

/* ------------------------------------------------------------------- main */

const started = Date.now()
const initial = (await api('state')).payload
const originalKey = JSON.parse(readFileSync(STATE_FILE, 'utf8')).key || process.env.MGC_KEY || process.env.MAGPIE_API_KEY || ''
console.log(`gateway: ${initial.baseUrl || '(unconnected)'}  gui: ${GUI}`)

console.log('\n== state')
ok(initial.ok === true, 'state answers ok')
ok(initial.hubAgent === 'dsh', 'hub identity is hardcoded dsh')
ok(!('agent' in initial) && !('agents' in initial) && !('hubFallback' in initial), 'no identity settings leak into state')
ok(initial.health?.ok === true, `gateway health ok (${initial.health?.version ?? '?'})`)

console.log('\n== models（获取模型 → 自定义供应商 → 注入）')
const provider = 'e2e 临时供应商'
const magpieBefore = (await post('models', { provider: 'magpie' })).payload.target?.models ?? 0
const blank = (await post('models', { provider })).payload
ok(blank.ok === true && Array.isArray(blank.models) && blank.models.length > 0, `${blank.models?.length ?? 0} catalog models`)
ok(blank.target?.exists === false, 'a fresh name is not in the config yet')
ok(blank.models.every((m) => m.injected === false), 'nothing is injected before the click')
const sample = blank.models?.[0] ?? {}
ok(typeof sample.id === 'string' && typeof sample.route === 'string', 'catalog row carries id / route')
ok((blank.models || []).some((m) => typeof m.context === 'number' && m.context > 0), 'at least one row advertises a context window')
ok(Array.isArray(blank.groups) && blank.groups.length > 0, `${blank.groups?.length ?? 0} route groups in the same answer`)
ok(typeof blank.gateway?.baseURL === 'string' && blank.gateway.baseURL.endsWith('/v1'), 'the answer names the gateway base URL')
const picked = (blank.models || []).slice(0, 2).map((m) => m.id)
const injected = (await post('models/inject', { provider, ids: picked })).payload
ok(injected.ok === true && injected.added.length === picked.length, `注入 ${picked.length} 个模型 → 新增 ${injected.added.length}`)
ok(injected.target?.exists === true && injected.target.models === picked.length, 'the named provider now exists with those models')
ok(injected.created === true, 'and it was created, not reused')
const after = (await post('models', { provider })).payload
ok(picked.every((id) => after.models.find((m) => m.id === id)?.injected === true), 'the catalog marks them injected for that name only')
const again = (await post('models/inject', { provider, ids: picked })).payload
ok(again.ok === true && again.added.length === 0, 'injecting an already-injected model adds nothing')
const noName = (await post('models/inject', { ids: picked })).payload
ok(noName.ok === false && typeof noName.error === 'string', 'inject without a provider name is refused')
const noIds = (await post('models/inject', { provider })).payload
ok(noIds.ok === false && typeof noIds.error === 'string', 'inject without ids is refused')
const magpieAfter = (await post('models', { provider: 'magpie' })).payload.target?.models ?? -1
ok(magpieAfter === magpieBefore, `the fixed magpie provider is untouched (${magpieBefore} models)`)
const one = (await post('models/remove', { provider, ids: [picked[0]] })).payload
ok(one.ok === true && one.removed.length === 1 && one.dropped === false, 'remove takes one model back out')
const refusedDrop = (await post('models/remove', { provider, ids: picked.slice(1) })).payload
ok(refusedDrop.ok === false && typeof refusedDrop.error === 'string', 'emptying a provider needs dropProvider')
const dropped = (await post('models/remove', { provider, ids: picked.slice(1), dropProvider: true })).payload
ok(dropped.ok === true && dropped.dropped === true, 'dropProvider cleans the throwaway provider up')
const gone = (await post('models', { provider })).payload
ok(gone.target?.exists === false, 'and the name is gone from the config again')

console.log('\n== ui')
const switchedOff = (await post('ui', { showQuota: false })).payload
const afterOff = (await api('state')).payload
ok(switchedOff.ok === true && switchedOff.showQuota === false && afterOff.showQuota === false, 'the quota switch turns the dock off')
const switchedOn = (await post('ui', { showQuota: true })).payload
const afterOn = (await api('state')).payload
ok(switchedOn.ok === true && afterOn.showQuota === true, 'and back on')

console.log('\n== connect（密钥留空 = 沿用）')
const before = (await api('state')).payload
const kept = (await post('connect', { baseUrl: before.baseUrl, key: '' })).payload
ok(kept.ok === true, 'saving with an empty key answers ok')
ok(kept.keyPreview === before.keyPreview && kept.keyPreview !== '', 'the stored key is kept, not wiped')
ok(kept.health?.ok === true, 'and the gateway still answers with it')

console.log('\n== quota')
const quota = (await post('quota')).payload
ok(quota.ok === true && Array.isArray(quota.providers), `${quota.providers?.length ?? 0} providers from ${quota.accounts ?? 0} accounts`)
ok((quota.providers || []).every((p) => p.remaining === null || (typeof p.remaining === 'number' && p.remaining >= 0 && p.remaining <= 100)), 'provider remaining is 0-100 or null')
ok((quota.providers || []).every((p) => (p.windows || []).every((w) => typeof w.remaining === 'number' && w.remaining <= 100)), 'window remaining is numeric')
ok(!JSON.stringify(quota).includes('"user"'), 'no per-account fields in the answer')
ok((quota.providers || []).reduce((sum, p) => sum + p.accounts, 0) === quota.accounts, 'every account is summed into its provider row')
ok(
  (quota.providers || []).every((p) => (p.windows || []).every((w) => w.limit === null || (typeof w.remainingAmount === 'number' && typeof w.usedAmount === 'number'))),
  'windows with a limit carry summed absolute amounts',
)
ok(
  (quota.providers || []).every((p) => p.limit === null || Math.abs(p.remaining - (p.remainingAmount / p.limit) * 100) < 0.2),
  'provider percent = summed remaining / summed limit',
)
ok(typeof quota.fetchedAt === 'number' && quota.fetchedAt > 0, 'the answer carries the time it was fetched')
const wallet = (quota.providers || []).find((provider) => provider.balanceOnly === true)
ok(
  !wallet || (typeof wallet.remainingAmount === 'number' && wallet.remainingAmount > 0),
  wallet ? `a wallet-style provider shows its money (${wallet.name} → ${wallet.display})` : 'no wallet-style provider in this gateway; account-dependent check skipped',
)
const iconRows = (quota.providers || []).filter((provider) => typeof provider.icon === 'string' && provider.icon !== '')
ok(iconRows.length > 0, `${iconRows.length} providers carry a magpie icon name`)
const iconNames = iconRows.map((provider) => provider.icon).filter((name) => /^[a-z0-9-]+$/.test(name))
const iconAnswer = iconNames.length > 0 ? await fetch(`${API}/icon?name=${encodeURIComponent(iconNames.includes('codex-color') ? 'codex-color' : iconNames[0])}`) : null
ok(
  Boolean(iconAnswer) && iconAnswer.status === 200 && String(iconAnswer.headers.get('content-type')).includes('image/svg+xml'),
  'the bundled icon route serves an svg',
)
const badIcon = await fetch(`${API}/icon?name=..%2F..%2Fetc%2Fpasswd`)
ok(badIcon.status === 404, 'the icon route refuses a path traversal name')

const cached = (await post('quota')).payload
ok(cached.fetchedAt === quota.fetchedAt, 'a second read comes from the cache')
const refreshed = (await post('quota', { fresh: true })).payload
ok(refreshed.fetchedAt >= quota.fetchedAt, 'fresh: true refetches')
const creditRows = (quota.providers || []).filter((p) => (p.windows || []).some((w) => w.limit === null && w.unit && /\d/.test(w.display || '')))
ok(
  creditRows.length === 0 || creditRows.every((p) => typeof p.remainingAmount === 'number' && p.remainingAmount > 0),
  `credit windows without a ceiling still total up (${creditRows.map((p) => p.name + ' ' + p.display).join('、') || 'none'})`,
)

console.log('\n== 刷新时间')
const daily = (await post('ui', { quotaRefresh: { mode: 'daily', time: '07:30' } })).payload
ok(daily.ok === true && daily.quotaRefresh.mode === 'daily' && daily.quotaRefresh.time === '07:30', 'daily schedule is stored')
const bad = (await post('ui', { quotaRefresh: { mode: 'daily', time: '99:99', minutes: 0 } })).payload
ok(bad.ok === true && /^\d{2}:\d{2}$/.test(bad.quotaRefresh.time) && bad.quotaRefresh.time !== '99:99', 'an impossible time falls back instead of breaking')
const interval = (await post('ui', { quotaRefresh: { mode: 'interval', minutes: 15 } })).payload
ok(interval.ok === true && interval.quotaRefresh.mode === 'interval' && interval.quotaRefresh.minutes === 15, 'interval schedule is stored')
const shownInState = (await api('state')).payload
ok(shownInState.quotaRefresh?.mode === 'interval' && shownInState.quotaRefresh.minutes === 15, 'state hands the schedule to the page')

console.log('\n== routes')
const routes = (await post('routes')).payload
ok(routes.ok === true && Array.isArray(routes.groups) && routes.groups.length > 0, `${routes.groups?.length ?? 0} route groups`)
ok((routes.groups || []).every((g) => Array.isArray(g.models) && g.models.every((m) => typeof m.id === 'string')), 'every route row carries a model id')

console.log('\n== hub')
const servers = (await post('hub', { action: 'servers' })).payload
ok(servers.ok === true && Array.isArray(servers.servers), `${servers.servers?.length ?? 0} library MCP servers`)
const tools = (await post('hub', { action: 'tools' })).payload
const toolNames = (tools.tools || []).map((t) => t.name)
ok(tools.ok === true && toolNames.length > 0, `${toolNames.length} hub tools (on-demand)`)
ok(toolNames.includes('find_tools') && toolNames.includes('call_tool'), 'find_tools + call_tool present')
ok((tools.tools || []).every((t) => 'schema' in t), 'every tool ships an input schema for the args prefill')
const found = (await post('hub', { action: 'call', tool: 'find_tools', arguments: JSON.stringify({ query: 'artifact' }) })).payload
ok(found.ok === true && typeof found.text === 'string' && found.text.length > 0, `find_tools answers (${String(found.text).slice(0, 40).replace(/\n/g, ' ')}…)`)

console.log('\n== artifacts')
const list = (await post('artifacts', { action: 'list' })).payload
ok(list.ok === true, `list answers: ${String(list.text || '').slice(0, 40).replace(/\n/g, ' ')}`)
const published = (await post('artifacts', { action: 'publish', title: 'e2e 自检', html: '<!doctype html><meta charset="utf-8"><title>e2e</title><h1>e2e</h1>' })).payload
ok(published.ok === true, `publish answers: ${String(published.text || '').split('\n')[0]}`)
const id = /id:\s*([a-z0-9]{10,})/i.exec(String(published.text || ''))?.[1] ?? /"id"\s*:\s*"([^"]+)"/.exec(JSON.stringify(published.data ?? ''))?.[1] ?? ''
ok(Boolean(id), `artifact id: ${id || '(missing)'}`)
if (id) {
  const read = (await post('artifacts', { action: 'read', id })).payload
  ok(read.ok === true && String(read.text || '').includes('e2e'), 'read returns the page source')
  ok((await post('artifacts', { action: 'delete', id })).payload.ok === true, 'delete removes it again')
}

console.log('\n== skills (stub gateway)')
const temp = mkdtempSync(join(tmpdir(), 'mgc-e2e-'))
const tarball = buildSkillsTar(temp, { 'e2e-skill': '# e2e skill\n\nhello\n' })
await withSkillsStub(tarball, async () => {
  const listed = (await post('skills', { action: 'list' })).payload
  ok(listed.ok === true && (listed.skills || []).some((s) => s.name === 'e2e-skill'), 'list reads the tarball')
  const read = (await post('skills', { action: 'read', name: 'e2e-skill' })).payload
  ok(read.ok === true && String(read.text || '').includes('e2e skill'), 'read returns SKILL.md as text')
  const installed = (await post('skills', { action: 'install', name: 'e2e-skill' })).payload
  const target = join(SKILLS_DIR, 'e2e-skill')
  ok(installed.ok === true && existsSync(join(target, 'SKILL.md')) && existsSync(join(target, '.magpie-pulled')), 'install writes the folder + marker')
  ok(installed.written >= 1, 'the first install reports the files it wrote')
  const again = (await post('skills', { action: 'install', name: 'e2e-skill' })).payload
  ok(again.ok === true && Boolean(again.backup) && existsSync(again.backup), `re-download backs up the old folder first: ${again.backup}`)
  const removed = (await post('skills', { action: 'uninstall', name: 'e2e-skill' })).payload
  ok(removed.ok === true && !existsSync(target), 'uninstall removes the pulled folder')
  mkdirSync(target, { recursive: true })
  writeFileSync(join(target, 'SKILL.md'), 'mine\n', 'utf8')
  const clash = (await post('skills', { action: 'install', name: 'e2e-skill' })).payload
  ok(clash.ok === false && String(clash.error).includes('本机已有同名技能'), 'a local skill with the same name is never overwritten')
  ok(readFileSync(join(target, 'SKILL.md'), 'utf8') === 'mine\n', 'the local folder is left untouched')
  rmSync(target, { recursive: true, force: true })
  const pushed = (await post('skills', { action: 'push', names: ['e2e-skill'] })).payload
  ok(pushed.ok === false && String(pushed.error).includes('Web UI 的密钥'), 'push requires the separate Web UI credential')
})
rmSync(temp, { recursive: true, force: true })

console.log('\n== guards')
ok((await post('skills', { action: 'install', name: '../evil' })).payload.ok === false, 'traversal skill name refused')
ok((await post('artifacts', { action: 'read', id: '' })).payload.ok === false, 'artifact read without id refused')
ok((await post('artifacts', { action: 'nope' })).payload.ok === false, 'unknown artifact action refused')
ok((await post('hub', { action: 'nope' })).payload.ok === false, 'unknown hub action refused')
ok((await post('hub', { action: 'call', tool: '' })).payload.ok === false, 'hub call without tool refused')
const badUrl = (await post('connect', { baseUrl: 'http://127.0.0.1:1', key: 'x' })).payload
ok(badUrl.ok === false && String(badUrl.error).startsWith('连不上 '), `unreachable gateway explains itself: ${String(badUrl.error).slice(0, 70)}`)
const badKey = (await post('connect', { baseUrl: initial.baseUrl, key: 'sk-test-dummy-key' })).payload
ok(badKey.ok === false, 'wrong gateway key refused before saving')
const objectKey = (await post('connect', { baseUrl: initial.baseUrl, key: { evil: 1 } })).payload
ok(objectKey.ok === false && String(objectKey.error).includes('文本'), 'a non-string key is refused instead of silently keeping the old one')
const afterObjectKey = (await api('state')).payload
ok(afterObjectKey.configured === true && afterObjectKey.keyPreview === initial.keyPreview, 'the stored key survives a malformed connect')
const newline = (await post('ui', { providerName: 'a\nb' })).payload
ok(newline.ok === false, 'a provider name with a newline is refused')
const tooLong = (await post('ui', { providerName: 'x'.repeat(200) })).payload
ok(tooLong.ok === false, 'a 200-character provider name is refused')
ok((await post('models/inject', { provider: 'magpie', ids: ['group/china'] })).payload.ok === false, 'the fixed magpie provider cannot be written to')
ok((await post('models/inject', { provider: 'constructor', ids: ['group/china'] })).payload.ok === false, 'a provider named after an Object.prototype member is refused')
ok((await post('models/inject', { provider: '__proto__', ids: ['group/china'] })).payload.ok === false, '__proto__ is refused')
const nameAfter = (await api('state')).payload
ok(String(nameAfter.providerName || '').length <= 64, 'the provider name stayed a sane value')

console.log('\n== disconnect')
ok((await post('disconnect')).payload.ok === true, 'disconnect answers')
const off = (await api('state')).payload
ok(off.configured === false && off.health === null, 'state is unconfigured after disconnect')
ok(off.hub === null || off.hub.status?.state !== 'connected', 'model-side hub unmounted')
ok((await post('quota')).payload.ok === false, 'quota refuses without a key')

console.log('\n== restore')
const restored = (await post('connect', { baseUrl: initial.baseUrl, key: originalKey })).payload
ok(restored.ok === true && restored.health?.ok === true, 'connection restored')
let hubState = null
for (let attempt = 0; attempt < 8; attempt += 1) {
  hubState = (await api('state')).payload.hub?.status ?? null
  if (hubState?.state === 'connected') break
  await new Promise((resolve) => setTimeout(resolve, 600))
}
ok(hubState?.state === 'connected', `model-side hub connected (${hubState?.toolCount ?? 0} tools)`)


console.log(`\n${checkCount - failures}/${checkCount} checks passed in ${Date.now() - started} ms`)
if (failures > 0) process.exitCode = 1
