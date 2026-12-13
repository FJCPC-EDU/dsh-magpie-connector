import assert from 'node:assert/strict'
import { cpSync, existsSync, mkdtempSync, mkdirSync, rmSync, readFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

const sourceHome = process.env.MGC_SOURCE_DSH_HOME
if (!sourceHome) {
  console.log('skill-route skipped: set MGC_SOURCE_DSH_HOME to a disposable fixture state')
  process.exit(0)
}
const sourceState = join(sourceHome, 'magpie-connector', 'state.json')
if (!existsSync(sourceState)) throw new Error(`fixture state missing: ${sourceState}`)
const tempHome = mkdtempSync(join(tmpdir(), 'mgc-skill-route-'))
mkdirSync(join(tempHome, 'magpie-connector'), { recursive: true })
cpSync(sourceState, join(tempHome, 'magpie-connector', 'state.json'))
process.env.DSH_HOME = tempHome

const providers = []
const ctx = {
  webServer: { register: () => () => {} },
  mcpManager: { register: () => () => {}, list: () => [] },
  credentials: { resolve: async () => undefined, set: async () => {} },
  configEditor: {},
  commands: { register: () => () => {} },
  systemPrompt: { context: () => () => {} },
  skills: {
    registerProvider(factory) {
      providers.push(factory({ invalidate() {}, signal: new AbortController().signal }))
      return () => providers.pop()
    },
  },
  effect(fn) { this.cleanup = fn() },
}
try {
  const { apply } = await import('../index.js')
  await apply(ctx)
  assert.equal(providers.length, 1, 'one remote skill provider is registered')
  const candidates = await providers[0].list({})
  assert.deepEqual(candidates.map((item) => item.name), ['magpie-skills'])
  assert.equal(candidates[0].invocation.modelInvocable, true)
  assert.equal(candidates[0].invocation.userInvocable, false)
  const skill = await providers[0].get(candidates[0], {})
  assert.match(skill.content, /# magpie-skills/)
  for (const name of ['magpie-api', 'magpie-quota', 'magpie-sessions', 'magpie-setup']) assert.match(skill.content, new RegExp(`- ${name} `))
  assert.equal(existsSync(join(tempHome, 'skills')), false, 'route discovery downloads no local skills')
  console.log(`skill route ok: ${candidates[0].name}; ${skill.content.split('\n').filter((line) => line.startsWith('- ')).length} remote skills; no local skills directory`)
} finally {
  ctx.cleanup?.()
  rmSync(tempHome, { recursive: true, force: true })
}
