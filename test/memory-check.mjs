/**
 * Exercises the memory half and the three slash commands against whatever
 * gateway state.json already points at. No DSH needed: a stub context hands
 * back the routes, the command definitions and the prompt context that
 * apply() registers, so this is the real code talking to the real gateway.
 *
 *   node test/memory-check.mjs
 *
 * Reads only: memory_search / memory_context, /state, /magpie, /magpie-usage.
 * Writes nothing unless you pass --save (which saves one clearly marked line).
 */
import { mkdtempSync, existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'

const SAVE = process.argv.includes('--save')
if (SAVE && process.env.MGC_ALLOW_MEMORY_WRITE !== '1') throw new Error('pass MGC_ALLOW_MEMORY_WRITE=1 to enable the remote memory write')

/* DSH_HOME is read at import time; default test runs use an isolated temporary profile. */
const live = join(process.env.DSH_HOME || join(tmpdir(), 'mgc-empty-dsh'), 'magpie-connector', 'state.json')

function fakeReq(body) {
  return {
    method: 'POST',
    async *[Symbol.asyncIterator]() {
      yield Buffer.from(JSON.stringify(body ?? {}))
    },
  }
}

function fakeRes() {
  const out = { status: 0, body: null }
  out.writeHead = (status) => {
    out.status = status
  }
  out.end = (payload) => {
    out.body = JSON.parse(payload)
  }
  return out
}

async function call(routes, pathname, body) {
  const route = routes.find((item) => item.path === pathname)
  assert.ok(route, `route ${pathname} missing`)
  const res = fakeRes()
  await route.handler(fakeReq(body), res)
  assert.equal(res.status, 200)
  assert.ok(res.body && typeof res.body === 'object', `${pathname} returned no JSON`)
  return res.body
}

const routes = []
const commands = []
const contexts = []
const cleanups = []

const ctx = {
  webServer: {
    register(route) {
      routes.push(route)
      return () => routes.splice(routes.indexOf(route), 1)
    },
  },
  mcpManager: {
    register: () => () => {},
    list: () => [],
  },
  credentials: { resolve: async () => undefined, set: async () => {} },
  configEditor: {},
  commands: {
    register(definition) {
      commands.push(definition)
      return () => commands.splice(commands.indexOf(definition), 1)
    },
  },
  systemPrompt: {
    context(entry) {
      contexts.push(entry)
      return () => contexts.splice(contexts.indexOf(entry), 1)
    },
  },
  effect(fn) {
    const cleanup = fn()
    if (typeof cleanup === 'function') cleanups.push(cleanup)
  },
}

const { apply } = await import('../index.js')
await apply(ctx)
await new Promise((resolve) => setTimeout(resolve, 1200))

/* --- the three commands are registered with valid names ------------------ */
assert.deepEqual(
  commands.map((item) => item.name).sort(),
  ['magpie', 'magpie-memory', 'magpie-usage'],
)
for (const item of commands) assert.match(item.name, /^[a-z][a-z0-9_-]*$/)
console.log('commands: ' + commands.map((item) => '/' + item.name).join(' '))

/* --- the prompt context exists and is empty or a small digest ----------- */
assert.equal(contexts.length, 1)
assert.equal(contexts[0].name, 'magpie:memory')
assert.ok(Number.isFinite(contexts[0].order))
const promptText = contexts[0].text()
console.log(`prompt context "${contexts[0].name}" order ${contexts[0].order}: ${promptText ? promptText.split('\n').length + ' lines' : 'empty'}`)
if (promptText) {
  assert.match(promptText, /^## magpie 记忆/)
  assert.ok(promptText.length < 4000)
  console.log(promptText)
}

/* --- /state carries the new switch ------------------------------------- */
const state = await call(routes, '/api/magpie-connector/state')
if (!state.configured) {
  console.log('(gateway not configured — state/命令 只验到这里)')
  for (const cleanup of cleanups.reverse()) cleanup()
  process.exit(0)
}
assert.equal(typeof state.memoryDigest, 'boolean')
console.log(`state: ${state.baseUrl} memoryDigest=${state.memoryDigest}`)

/* --- memory routes ----------------------------------------------------- */
const context = await call(routes, '/api/magpie-connector/memory', { action: 'context' })
assert.equal(context.ok, true)
console.log('memory_context: ' + String(context.text || '').split('\n')[0])

const found = await call(routes, '/api/magpie-connector/memory', { action: 'search', limit: 5 })
assert.equal(found.ok, true)
assert.ok(Array.isArray(found.rows))
for (const row of found.rows) {
  assert.equal(typeof row.text, 'string')
  assert.ok(!row.id || /^[a-z][a-z0-9_]*$/i.test(row.id), `odd memory id ${row.id}`)
}
console.log(`memory_search: ${found.rows.length} rows`)

if (SAVE) {
  const note = `dsh-magpie-connector 自检：${new Date().toISOString()} 这条由 test/memory-check.mjs --save 写入。`
  const saved = await call(routes, '/api/magpie-connector/memory', { action: 'save', text: note, kind: 'episode' })
  assert.equal(saved.ok, true)
  console.log('memory_save: ' + String(saved.text || '').split('\n')[0])
  const again = await call(routes, '/api/magpie-connector/memory', { action: 'search', query: 'dsh-magpie-connector 自检' })
  assert.ok(again.rows.some((row) => row.text.includes('dsh-magpie-connector 自检')), 'saved line did not come back')
  assert.match(again.rows[0].id, /^m_/)
  console.log('memory_search after save: hit')
}

/* --- the digest reads back --------------------------------------------- */
const digest = await call(routes, '/api/magpie-connector/memory', { action: 'digest' })
assert.equal(digest.ok, true)
console.log(`digest: ${String(digest.text || '').split('\n').filter(Boolean).length} lines${digest.error ? ` (error: ${digest.error})` : ''}`)

/* --- commands answer --------------------------------------------------- */
for (const definition of commands) {
  const result = await definition.handler({ rawInput: '', agent: null })
  assert.ok(result && (result.kind === 'success' || result.kind === 'error'), `${definition.name} returned ${JSON.stringify(result)}`)
  assert.equal(typeof result.text, 'string')
  console.log(`/${definition.name} → ${result.kind}\n${result.text.split('\n').slice(0, 4).join('\n')}`)
}

for (const cleanup of cleanups.reverse()) cleanup()
console.log('memory-check ok: routes, commands, prompt context, real gateway')