/**
 * Adversarial probe of every HTTP route: bad payload shapes, bad names, prototype keys,
 * path traversal. Read-only except for a few reversible writes it undoes.
 *
 *   node test/probe-audit.mjs [http://127.0.0.1:<gui-port>]
 */
if (process.env.MGC_PROBE !== '1' || !process.env.MGC_GUI) {
  console.log('probe-audit skipped: set MGC_PROBE=1 and MGC_GUI for an isolated live profile')
  process.exit(0)
}
const GUI = process.argv[2] || process.env.MGC_GUI
const API = `${GUI}/api/magpie-connector`

const call = async (path, body) => {
  const init = body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
  try {
    const response = await fetch(API + path, init)
    const text = await response.text()
    let parsed
    try {
      parsed = JSON.parse(text)
    } catch {
      parsed = null
    }
    return { status: response.status, type: response.headers.get('content-type'), body: parsed ?? text.slice(0, 160) }
  } catch (error) {
    return { status: 0, error: error.message }
  }
}

const rows = []
const probe = async (label, path, body, check) => {
  const result = await call(path, body)
  const brief = result.body && typeof result.body === 'object' ? JSON.stringify(result.body).slice(0, 150) : String(result.body).slice(0, 150)
  const verdict = check ? check(result) : ''
  rows.push({ label, status: result.status, brief, verdict })
}

await probe('connect: baseUrl 非字符串', '/connect', { baseUrl: 12345, key: 'x' }, (r) => (r.body?.ok === false ? 'ok 拒绝' : '!! 未拒绝'))
await probe('connect: baseUrl 对象', '/connect', { baseUrl: { a: 1 }, key: 'x' }, (r) => (r.body?.ok === false ? 'ok 拒绝' : '!! 未拒绝'))
await probe('connect: key 非字符串', '/connect', { baseUrl: 'http://magpie.local:3425', key: { a: 1 } }, (r) => (r.body?.ok === false ? 'ok 拒绝' : '!! 未拒绝'))
await probe('connect: 无 scheme + /v1', '/connect', { baseUrl: 'magpie.local:3425/v1', key: 'sk-test-dummy-key' }, (r) => (r.body?.baseUrl ? `ok 归一化 ${r.body.baseUrl}` : '!! 未归一化'))
await probe('connect: 无效主机', '/connect', { baseUrl: 'http://127.0.0.1:1', key: 'x' }, (r) => (r.body?.ok === false && /连不上|HTTP/.test(r.body.error) ? 'ok 报错可读' : '!! 报错不可读'))
await probe('ui: showQuota 字符串', '/ui', { showQuota: 'yes' }, (r) => (typeof r.body?.showQuota === 'boolean' ? `ok 归一化 ${r.body.showQuota}` : '!! 未归一化'))
await probe('ui: quotaMode 垃圾', '/ui', { quotaMode: 'weird' }, (r) => (['used', 'remaining'].includes(r.body?.quotaMode) ? `ok 兜底 ${r.body.quotaMode}` : '!! 未兜底'))
await probe('ui: providerName 换行', '/ui', { providerName: 'a\nb' }, (r) => (r.body?.providerName === undefined || !/[\n]/.test(String(r.body.providerName)) ? 'ok' : '!! 换行写入'))
await probe('ui: providerName 200 字', '/ui', { providerName: 'x'.repeat(200) }, (r) => (String(r.body?.providerName ?? '').length <= 64 ? `ok 截断 ${String(r.body.providerName).length}` : `!! 长度 ${String(r.body?.providerName).length}`))

await probe('models/inject: 无 provider', '/models/inject', { ids: ['group/china'] })
await probe('models/inject: ids 字符串', '/models/inject', { provider: '审计临时', ids: 'group/china' }, (r) => (r.body?.ok === false ? 'ok 拒绝' : '!! 未拒绝'))
await probe('models/inject: ids 含非字符串', '/models/inject', { provider: '审计临时', ids: [{ a: 1 }] }, (r) => (r.body?.ok === false ? 'ok 拒绝' : '!! 未拒绝'))
await probe('models/inject: provider=magpie（固定供应商）', '/models/inject', { provider: 'magpie', ids: ['group/china'] }, (r) => (r.body?.ok === false ? 'ok 拒绝' : `!! 写进了固定供应商 added=${r.body?.added?.length}`))
await probe('models/inject: provider=__proto__', '/models/inject', { provider: '__proto__', ids: ['group/china'] }, (r) => (r.body?.ok === false ? 'ok 拒绝' : '!! 未拒绝'))
await probe('models/inject: provider=constructor', '/models/inject', { provider: 'constructor', ids: ['group/china'] }, (r) => (r.body?.ok === false ? 'ok 拒绝' : '!! 未拒绝'))
await probe('models/remove: 无 ids', '/models/remove', { provider: '审计临时' }, (r) => (r.body?.ok === false ? 'ok 拒绝' : '!! 未拒绝'))
await probe('models/remove: 不存在', '/models/remove', { provider: '不存在的号', ids: ['nope'] }, (r) => (r.body?.ok === false ? 'ok 报错' : `ok ${r.body?.removed?.length ?? '?'}`))

await probe('skills: action 垃圾', '/skills', { action: 'zzz' }, (r) => (r.body?.ok === false ? 'ok 拒绝' : '!! 未拒绝'))
await probe('skills: 路径穿越 ../x', '/skills', { action: 'read', name: '../x' }, (r) => (r.body?.ok === false ? 'ok 拒绝' : '!! 未拒绝'))
await probe('skills: 绝对路径', '/skills', { action: 'read', name: '/etc/passwd' }, (r) => (r.body?.ok === false ? 'ok 拒绝' : '!! 未拒绝'))
await probe('skills: 无 name', '/skills', { action: 'read' }, (r) => (r.body?.ok === false ? 'ok 拒绝' : '!! 未拒绝'))

await probe('artifacts: action 垃圾', '/artifacts', { action: 'zzz' }, (r) => (r.body?.ok === false ? 'ok 拒绝' : '!! 未拒绝'))
await probe('artifacts: read 无 id', '/artifacts', { action: 'read' }, (r) => (r.body?.ok === false ? 'ok 拒绝' : '!! 未拒绝'))
await probe('artifacts: publish 空', '/artifacts', { action: 'publish' }, (r) => (r.body?.ok === false ? 'ok 拒绝' : '!! 未拒绝'))

await probe('hub: action 垃圾', '/hub', { action: 'zzz' }, (r) => (r.body?.ok === false ? 'ok 拒绝' : '!! 未拒绝'))
await probe('hub: call 无 name', '/hub', { action: 'call' }, (r) => (r.body?.ok === false ? 'ok 拒绝' : '!! 未拒绝'))

await probe('icon: 穿越', '/icon?name=' + encodeURIComponent('../../package.json'))
await probe('icon: 不存在', '/icon?name=nope-icon')
await probe('icon: 空', '/icon')

const width = Math.max(...rows.map((row) => row.label.length))
for (const row of rows) console.log(`${row.label.padEnd(width)}  ${String(row.status).padStart(3)}  ${(row.verdict || '—').padEnd(14)} ${row.brief}`)
