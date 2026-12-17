/**
 * Self-check for the client half, without a browser: load client.js the way the
 * page does (`window.__ModuleLoader__`), apply it against a stub slot service,
 * then server-render what it registers.
 *
 * Catches the realistic breakage — wrong slot name, wrong registration shape,
 * a render-time crash — since the browser only shows it after a page refresh.
 *
 *   node test/render-check.mjs
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { runInThisContext } from 'node:vm'

/**
 * React is not shipped with the app (the page gets it from its module table),
 * so this check borrows a copy. Install one once with:
 *   Install React 19 and its DOM server renderer under %TEMP%\mgc-react.
 */
const REACT_HOME = process.env.MGC_REACT_HOME || join(tmpdir(), 'mgc-react')
let requireReact
try {
  requireReact = createRequire(join(REACT_HOME, 'probe.js'))
  requireReact.resolve('react' + '-dom/server')
} catch {
  console.log(`render-check skipped: no react in ${REACT_HOME}`)
  process.exit(0)
}
const React = requireReact('react')
const { renderToStaticMarkup } = requireReact('react' + '-dom/server')

const styleTags = []
globalThis.window = {
  __ModuleLoader__: {
    load(definition) {
      globalThis.__loaded = definition
      ;(globalThis.__loadedAll ||= []).push(definition)
    },
  },
}
globalThis.document = {
  getElementById: () => undefined,
  createElement: () => ({ id: '', textContent: '', setAttribute() {} }),
  head: { appendChild: (tag) => styleTags.push(tag) },
}

runInThisContext(readFileSync(new URL('../client.js', import.meta.url), 'utf8'))

const definition = globalThis.__loaded
assert.ok(definition, 'client.js did not call __ModuleLoader__.load')
assert.equal(definition.id, 'dsh-magpie-connector')

const module = definition.factory((id) => {
  if (id === 'react') return React
  throw new Error(`unexpected require(${id})`)
})

const registered = new Map()
const ctx = {
  slots: {
    inject(slot, callback) {
      assert.ok(slot === 'settings.section' || slot === 'sidebar.session.action', `unexpected slot ${slot}`)
      callback()
    },
    register(registration, Component) {
      registered.set(registration.name, { registration, Component })
      return () => {}
    },
  },
}

module.apply(ctx)
const section = registered.get('settings.section')
const strip = registered.get('sidebar.session.action')
assert.ok(section, 'nothing was registered into settings.section')
assert.ok(strip, 'nothing was registered into sidebar.session.action')
assert.equal(section.registration.id, 'dsh-magpie-connector')
assert.equal(section.registration.label(), 'Magpie连接器')
assert.equal(strip.registration.id, 'magpie-quota-strip')
assert.equal(styleTags.length, 1, 'the stylesheet was not injected once')
assert.ok(styleTags[0].textContent.includes('data:image/svg+xml;base64,'), 'the monochrome vector logo is not embedded in the stylesheet')
const logo = readFileSync(new URL('../icon.svg', import.meta.url), 'utf8')
assert.ok(logo.includes('<title>鲸背上的喜鹊 · DeepSeek Harness × Magpie</title>'), 'rendered section is missing the supplied combined logo')
assert.ok(styleTags[0].textContent.includes(Buffer.from(logo).toString('base64')), 'embedded logo does not match the supplied SVG')

const html = renderToStaticMarkup(React.createElement(section.Component, {}))
for (const expected of ['Magpie连接器', '远端网关', '保存并连接', '额度', '模型', 'Artifact', '技能', 'MCP']) {
  assert.ok(html.includes(expected), `rendered section is missing ${expected}`)
}
assert.ok(html.includes('aria-label="magpie 与 DeepSeek Harness"'), 'rendered section is missing the combined logo')
assert.ok(!html.includes('上传本机技能到远端'), 'the standalone skill-upload card must be removed')

// The wrap layer keeps the New-session button reachable, and without a connection it
// adds no card of its own. The collapsed rail (wide:false) gets the button alone.
const wideHtml = renderToStaticMarkup(React.createElement(strip.Component, { wide: true }, React.createElement('button', null, '新会话')))
assert.ok(!wideHtml.includes('mgc-quota-h'), 'the strip rendered a card without a connection')
assert.ok(wideHtml.includes('新会话'), 'the wrap layer dropped the New-session button')
const railHtml = renderToStaticMarkup(React.createElement(strip.Component, { wide: false }, React.createElement('button', null, '新会话')))
assert.ok(railHtml.includes('新会话') && !railHtml.includes('mgc-quota-h'), 'the collapsed rail grew a strip')

// The lease keeps a second apply from mounting a duplicate section.
let second = 0
module.apply({ slots: { inject: () => second++, register: () => () => {} } })
assert.equal(second, 0, 'a second apply mounted a second section')
assert.equal(registered.size, 2)

// Every tab, with its default patched, so a broken h() tree fails here instead of
// leaving the settings page blank in the browser (that happened twice).
const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
if (!source.includes("useState('connect')")) throw new Error('the default tab moved; update render-check')

const renderTab = (tab) => {
  delete globalThis[Symbol.for('dsh-magpie-connector.ui-lease')]
  runInThisContext(source.replace("useState('connect')", `useState('${tab}')`))
  const last = globalThis.__loadedAll[globalThis.__loadedAll.length - 1]
  const tabModule = last.factory((id) => {
    if (id === 'react') return React
    throw new Error(`unexpected require(${id})`)
  })
  const seen = new Map()
  tabModule.apply({
    slots: {
      inject: (slot, callback) => callback(),
      register(registration, Component) {
        seen.set(registration.name, Component)
        return () => {}
      },
    },
  })
  return renderToStaticMarkup(React.createElement(seen.get('settings.section'), {}))
}

for (const tab of ['connect', 'quota', 'models', 'artifacts', 'skills', 'memory', 'mcp']) {
  const tabHtml = renderTab(tab)
  assert.ok(tabHtml.includes('Magpie连接器'), `the ${tab} tab rendered nothing`)
  assert.ok(!tabHtml.includes('这个页面出错了'), `the ${tab} tab threw while rendering`)
  assert.ok(!tabHtml.includes('上传本机技能到远端'), `the ${tab} tab still shows the standalone upload card`)
}

/* 供应商图标模块已删：额度页不再有手动取图标的入口。 */
const quotaHtml = renderTab('quota')
for (const gone of ['供应商图标', '取回图标', 'Web 页面地址']) {
  assert.ok(!quotaHtml.includes(gone), `the quota tab still renders ${gone}`)
}

/* 连接页接手 Web 密钥和端口，页面地址只做推导展示。 */
const connectHtml = renderTab('connect')
for (const expected of ['网关管理端口', 'Web 密钥', 'Web 页面地址', '网关地址']) {
  assert.ok(connectHtml.includes(expected), `the connect tab is missing ${expected}`)
}

const memoryHtml = renderTab('memory')
for (const expected of ['记住一条', '提示词里的记忆摘要', '搜记忆', '还没有记忆']) {
  assert.ok(memoryHtml.includes(expected), `rendered memory tab is missing ${expected}`)
}

const modelsHtml = renderTab('models')
for (const expected of ['自动注入', '供应商：', '刷新目录', '还没读到模型目录']) {
  assert.ok(modelsHtml.includes(expected), `rendered models tab is missing ${expected}`)
}
/* 批量操作按钮只在读到目录后出现，按 QuotaView 的办法把 data 种子进 ModelsView。 */
{
  const seeded = {
    ok: true,
    models: [
      { id: 'gpt-x', displayName: 'GPT X', injected: true },
      { id: 'claude-y', displayName: 'Claude Y', injected: false },
    ],
    groups: [],
    target: { exists: true, models: 1 },
    gateway: { baseURL: 'http://gw' },
    fetchedAt: 1796301416323,
  }
  const head = source.indexOf('function ModelsView(')
  const tail = source.indexOf('function ArtifactsView(')
  assert.ok(head > 0 && tail > head, 'ModelsView boundaries moved; update render-check')
  const view = source.slice(head, tail)
  const marker = 'const [data, setData] = useState(null)'
  assert.ok(view.includes(marker), 'ModelsView state moved; update render-check')
  const seededSource = (
    source.slice(0, head) +
    view.replace(marker, `const [data, setData] = useState(${JSON.stringify(seeded)})`) +
    source.slice(tail)
  ).replace("useState('connect')", "useState('models')")
  delete globalThis[Symbol.for('dsh-magpie-connector.ui-lease')]
  runInThisContext(seededSource)
  const last = globalThis.__loadedAll[globalThis.__loadedAll.length - 1]
  const seededModule = last.factory((id) => {
    if (id === 'react') return React
    throw new Error(`unexpected require(${id})`)
  })
  const seen = new Map()
  seededModule.apply({ slots: { inject: (slot, callback) => callback(), register: (registration, Component) => (seen.set(registration.name, Component), () => {}) } })
  const seededModels = renderToStaticMarkup(React.createElement(seen.get('settings.section'), {}))
  for (const expected of ['一键移除', '一键更新']) {
    assert.ok(seededModels.includes(expected), `rendered models tab is missing ${expected}`)
  }
  assert.ok(seededModels.indexOf('路由 → 模型') < seededModels.indexOf('自动注入') && seededModels.indexOf('自动注入') < seededModels.indexOf('模型目录'), 'automatic injection settings must sit between routes and the catalogue')
  assert.ok(seededModels.includes('GPT X（gpt-x）'), 'fallback model option must show its display name and id')
}
assert.ok(!modelsHtml.includes('喜鹊」供应商'), 'the models tab still names the fixed provider as the target')
assert.ok(renderTab('quota').includes('供应商额度'), 'the quota tab lost its card')

/* Keep the announcement region mounted before asynchronous results arrive. */
{
  const start = source.indexOf('function Notice(')
  const end = source.indexOf('/* ------------------------------------------------------ connect tab */', start)
  assert.ok(start >= 0 && end > start)
  const Notice = runInThisContext(`(h, Note) => (${source.slice(start, end).trim()})`)(React.createElement, ({ text }) => React.createElement('span', null, text))
  for (const notice of [null, { text: 'upload result', tone: 'ok' }]) {
    const html = renderToStaticMarkup(React.createElement(Notice, { notice }))
    assert.match(html, /role="status" aria-live="polite" aria-atomic="true"/)
    if (notice) assert.ok(html.includes(notice.text))
  }
}

/* The skills tab exposes per-row uploads; whole-library replacement is gone. */
{
  const skillsHtml = renderTab('skills')
  for (const expected of ['远端资源库', '本机技能', '全部下载', '刷新']) {
    assert.ok(skillsHtml.includes(expected), `rendered skills tab is missing ${expected}`)
  }
  for (const banned of ['勾给哪些 Agent', '选择本机技能', '上传本机技能到远端', '覆盖资源库', 'mgc-overwrite', 'mgc-check']) {
    assert.ok(!skillsHtml.includes(banned), `the skills tab still shows "${banned}"`)
  }
}

/* Seed remote/local data to prove uploaded and not-yet-uploaded rows render their actions. */
{
  const head = source.indexOf('function SkillsView(')
  const tail = source.indexOf('/* ------------------------------------------------------ memory tab */', head)
  const view = source.slice(head, tail)
  const marker = 'const [data, setData] = useState(null)'
  assert.ok(view.includes(marker), 'SkillsView state moved; update render-check')
  const seeded = {
    skills: [{ name: 'uploaded-skill', uploadedByMe: true, files: 1 }, { name: 'remote-only', uploadedByMe: false, files: 2 }, { name: 'local-conflict', uploadedByMe: false, files: 1 }],
    skillsDir: '/tmp/skills',
    local: [
      { dir: 'different-directory', name: 'uploaded-skill', path: '/tmp/skills/different-directory', files: 1, pulled: true },
      { dir: 'local-conflict', name: 'local-conflict', path: '/tmp/skills/local-conflict', files: 1, pulled: false },
      { dir: 'local-skill', name: 'local-skill', path: '/tmp/skills/local-skill', files: 2 },
    ],
  }
  const seededSource = (source.slice(0, head) + view.replace(marker, `const [data, setData] = useState(${JSON.stringify(seeded)})`) + source.slice(tail))
    .replace("useState('connect')", "useState('skills')")
  delete globalThis[Symbol.for('dsh-magpie-connector.ui-lease')]
  runInThisContext(seededSource)
  const last = globalThis.__loadedAll[globalThis.__loadedAll.length - 1]
  const seededModule = last.factory((id) => {
    if (id === 'react') return React
    throw new Error(`unexpected require(${id})`)
  })
  const seen = new Map()
  seededModule.apply({ slots: { inject: (_slot, callback) => callback(), register: (registration, Component) => (seen.set(registration.name, Component), () => {}) } })
  const skillsHtml = renderToStaticMarkup(React.createElement(seen.get('settings.section'), {}))
  for (const expected of ['资源库存在', '覆盖上传', '>上传</button>', '无本机副本', '同名自动覆盖', '从资源库删除', '本机上传']) {
    assert.ok(skillsHtml.includes(expected), `seeded skills tab is missing ${expected}`)
  }
  assert.ok(!skillsHtml.includes('勾给哪些 Agent'), 'seeded skills tab still exposes agent assignment')
  assert.equal((skillsHtml.match(/class="mgc-badge mgc-badge-ok">资源库存在/g) || []).length, 2, 'every matching skill name gets the remote badge')
  assert.match(skillsHtml, /aria-label="移除「uploaded-skill」的本机副本"[^>]*><svg[^>]*aria-hidden="true"/)
  assert.match(skillsHtml, /disabled=""[^>]*aria-label="「remote-only」无可移除的本机副本"/)
  assert.match(skillsHtml, /disabled=""[^>]*aria-label="「local-conflict」无可移除的本机副本"/)
  assert.equal((skillsHtml.match(/>从资源库删除<\/button>/g) || []).length, 1, 'only the content-hash-matched local upload offers remote deletion')
  const localHtml = skillsHtml.slice(skillsHtml.indexOf('本机技能'))
  assert.ok(!localHtml.includes('mgc-icon-btn') && !localHtml.includes('>移除</button>'), 'local rows must only offer upload')
  for (const gone of ['ds- 前缀', '询问覆盖', '只删远端副本']) assert.ok(!skillsHtml.includes(gone))
  assert.match(styleTags[0].textContent, /\.mgc-icon-btn\{[^}]*flex:none/)
  assert.match(styleTags[0].textContent, /\.mgc-icon-btn:focus-visible\{[^}]*outline:2px/)
}

/* Upload is one request: server decides create/overwrite, without confirmation or rename. */
{
  const start = source.indexOf('async function uploadLocalSkill(')
  const end = source.indexOf('function SkillsView(', start)
  const upload = runInThisContext(`(${source.slice(start, end).trim()})`)
  const entry = { path: '/tmp/local', name: 'demo' }
  for (const operation of ['create', 'overwrite']) {
    const calls = []
    window.confirm = () => assert.fail('upload must not prompt')
    const result = await upload(entry, async (_path, body) => {
      calls.push(body)
      assert.equal(_path, '/skills')
      return { name: 'demo', operation }
    })
    assert.deepEqual(calls, [{ action: 'push', dir: '/tmp/local', name: 'demo' }])
    assert.equal(result.operation, operation)
    assert.equal(result.name, 'demo')
  }
  const failure = new Error('upstream literal error: 409')
  await assert.rejects(upload(entry, async () => { throw failure }), (err) => err === failure)
}

/* Execute the actual SkillsView handlers against an in-memory API; no profile or remote writes. */
{
  const start = source.indexOf('async function uploadLocalSkill(')
  const end = source.indexOf('/* ------------------------------------------------------ memory tab */', start)
  const makeView = runInThisContext(`(h, useState, useCallback, useEffect, api, Card, Btn, Note, Badge, Empty, Pre, IconTrash) => {
    ${source.slice(start, end)}
    return SkillsView
  }`)
  const seeded = {
    skills: [{ name: 'paired', uploadedByMe: true, files: 1 }, { name: 'remote-only', uploadedByMe: false, files: 1 }, { name: 'local-conflict', uploadedByMe: false, files: 1 }],
    local: [{ name: 'paired', dir: 'alias-dir', path: '/fixture/alias-dir', pulled: true, files: 1 }, { name: 'local-conflict', dir: 'local-conflict', path: '/fixture/local-conflict', pulled: false, files: 1 }, { name: 'new', dir: 'new', path: '/fixture/new', files: 1 }],
  }
  function harness(request, busy = false) {
    const state = [structuredClone(seeded), null, null, true, busy, '']
    const notices = []
    let cursor = 0
    const View = makeView(
      (type, props, ...children) => ({ type, props: props || {}, children: children.flat(Infinity).filter(Boolean) }),
      () => { const slot = cursor++; return [state[slot], (value) => { state[slot] = value }] },
      (callback) => callback, () => {}, request,
      'Card', 'Btn', 'Note', 'Badge', 'Empty', 'Pre', 'IconTrash',
    )
    const render = () => { cursor = 0; return View({ onNotice: (...args) => notices.push(args) }) }
    return { state, notices, render }
  }
  function nodes(tree, predicate) {
    if (!tree || typeof tree !== 'object') return []
    return [...(predicate(tree) ? [tree] : []), ...tree.children.flatMap((child) => nodes(child, predicate))]
  }
  const row = (tree, key) => nodes(tree, (node) => node.props.key === key)[0]
  const trash = (tree, name) => row(tree, 'r:' + name).children.at(-1).children.find((node) => node.type === 'button' && node.props['aria-label'])
  const upload = (tree, name) => row(tree, 'l:' + name).children.at(-1).children[0]
  const remoteDelete = (tree, name) => row(tree, 'r:' + name).children.at(-1).children.find((node) => node.children.includes('从资源库删除'))

  let calls = []
  const ui = harness(async (path, body) => {
    assert.equal(path, '/skills')
    calls.push(body)
    if (body.action === 'remove') return { localOnly: true }
    if (body.action === 'list') return { skills: seeded.skills, local: seeded.local.slice(1) }
    if (body.action === 'locals') return { local: seeded.local.slice(1) }
    assert.fail(`unexpected action ${body.action}`)
  })
  let prompts = 0
  window.confirm = (message) => { prompts++; assert.match(message, /从本机移除「paired」/); assert.match(message, /远端资源库会保留/); return false }
  let tree = ui.render()
  assert.equal(trash(tree, 'paired').type, 'button')
  assert.equal(trash(tree, 'paired').props.disabled, false, 'match by skill name, not directory')
  assert.equal(trash(tree, 'remote-only').props.disabled, true)
  assert.equal(trash(tree, 'local-conflict').props.disabled, true, 'untracked same-name skill must not expose removal')
  await trash(tree, 'remote-only').props.onClick()
  await trash(tree, 'local-conflict').props.onClick()
  assert.equal(prompts, 0, 'absent local copy must not ask or mutate')
  await trash(tree, 'paired').props.onClick()
  assert.equal(prompts, 1)
  assert.deepEqual(calls, [], 'cancel must not call API')
  window.confirm = () => true
  await trash(tree, 'paired').props.onClick()
  assert.deepEqual(calls, [{ action: 'remove', name: 'paired', confirm: true }, { action: 'list', fresh: true }, { action: 'locals' }])
  assert.deepEqual(ui.notices, [['已从本机移除「paired」，远端资源库已保留。', 'ok']])
  assert.equal(trash(ui.render(), 'paired').props.disabled, true, 'refresh removes local copy state')
  assert.equal(row(ui.render(), 'l:alias-dir'), undefined)

  calls = []
  const remoteUI = harness(async (_path, body) => {
    calls.push(body)
    if (body.action === 'remove-remote') return { ok: true }
    return body.action === 'list' ? seeded : { local: seeded.local }
  })
  window.confirm = () => assert.fail('remote removal must use the in-panel second confirmation')
  tree = remoteUI.render()
  assert.equal(remoteDelete(tree, 'paired').type, 'Btn')
  assert.equal(remoteDelete(tree, 'remote-only'), undefined, 'library-owned skill has no remote-delete button')
  remoteDelete(tree, 'paired').props.onClick()
  tree = remoteUI.render()
  const confirmation = nodes(tree, (node) => node.type === 'Btn' && node.children.includes('确认删除'))[0]
  assert.ok(confirmation, 'remote deletion requires an explicit confirmation panel')
  await confirmation.props.onClick()
  assert.deepEqual(calls, [
    { action: 'remove-remote', name: 'paired', confirm: true, keepBackup: true },
    { action: 'list', fresh: true },
    { action: 'locals' },
  ], 'confirmed removal preserves backup by default and refreshes both lists')
  assert.deepEqual(remoteUI.notices, [['paired：已从资源库删除，并移入备份。', 'ok']])

  calls = []
  const noBackupUI = harness(async (_path, body) => {
    calls.push(body)
    return body.action === 'list' ? seeded : { local: seeded.local }
  })
  tree = noBackupUI.render()
  remoteDelete(tree, 'paired').props.onClick()
  tree = noBackupUI.render()
  nodes(tree, (node) => node.type === 'input' && node.props.type === 'checkbox')[0].props.onChange({ target: { checked: false } })
  tree = noBackupUI.render()
  await nodes(tree, (node) => node.type === 'Btn' && node.children.includes('确认删除'))[0].props.onClick()
  assert.deepEqual(calls, [
    { action: 'remove-remote', name: 'paired', confirm: true, keepBackup: false },
    { action: 'list', fresh: true },
    { action: 'locals' },
  ], 'unchecking backup is carried only after explicit confirmation')

  calls = []
  const failedRemote = harness(async (_path, body) => {
    calls.push(body)
    if (body.action === 'remove-remote') throw new Error('HTTP 409 {"error":"remote body changed"}')
    return body.action === 'list' ? seeded : { local: seeded.local }
  })
  tree = failedRemote.render()
  remoteDelete(tree, 'paired').props.onClick()
  tree = failedRemote.render()
  await nodes(tree, (node) => node.type === 'Btn' && node.children.includes('确认删除'))[0].props.onClick()
  assert.deepEqual(failedRemote.notices, [['HTTP 409 {"error":"remote body changed"}', 'err']], 'remote failure surfaces status and response body verbatim')
  assert.equal(failedRemote.state[4], false, 'remote failure releases busy state')

  const busyUI = harness(async () => assert.fail('busy UI must not request'), true)
  window.confirm = () => assert.fail('busy UI must not confirm')
  tree = busyUI.render()
  assert.equal(trash(tree, 'paired').props.disabled, true)
  await trash(tree, 'paired').props.onClick()

  for (const operation of ['create', 'overwrite']) {
    calls = []
    const uploader = harness(async (_path, body) => {
      calls.push(body)
      if (body.action === 'push') return { name: 'paired', operation, skipped: ['extra.txt'] }
      return body.action === 'list' ? seeded : { local: seeded.local }
    })
    window.confirm = () => assert.fail('uploads must never confirm')
    await upload(uploader.render(), 'alias-dir').props.onClick()
    assert.deepEqual(calls[0], { action: 'push', dir: '/fixture/alias-dir', name: 'paired' })
    assert.equal(calls.length, 3, 'upload refreshes both lists once')
    assert.deepEqual(uploader.notices, [[`paired：${operation === 'create' ? '已新建上传' : '已覆盖上传'} SKILL.md；1 个附加文件未上传。`, 'ok']])
  }
  for (const action of ['push', 'remove', 'remove-remote']) {
    const failure = 'upstream literal error: permission=denied (原文)'
    const failed = harness(async (_path, body) => {
      if (body.action === action) throw new Error(failure)
      return body.action === 'list' ? seeded : { local: seeded.local }
    })
    window.confirm = () => true
    tree = failed.render()
      if (action === 'push') await upload(tree, 'alias-dir').props.onClick()
      else if (action === 'remove-remote') {
        remoteDelete(tree, 'paired').props.onClick()
        tree = failed.render()
        await nodes(tree, (node) => node.type === 'Btn' && node.children.includes('确认删除'))[0].props.onClick()
      } else await trash(tree, 'paired').props.onClick()
    assert.deepEqual(failed.notices, [[failure, 'err']], `${action} must surface the original error`)
    assert.equal(failed.state[4], false, 'failure must release busy state')
    assert.equal(trash(failed.render(), 'paired').props.disabled, false, 'failed removal keeps local row')
  }
  console.log('skills interaction ok: name matching, trailing trash, cancel/confirm, local refresh, busy/no-copy guards, create/overwrite, raw errors')
}

/* The quota tab with real payloads: ProviderRows only runs on data, so seed it here —
 * this is where `data` leaked out of scope and blanked the page. */
{
  const seeded = {
    ok: true,
    fetchedAt: 1796301416323,
    quotaMode: 'remaining',
    refresh: { mode: 'interval', minutes: 30, time: '09:00' },
    providers: [
      {
        id: 'workbuddy',
        name: 'WorkBuddy',
        kind: 'subscription',
        accounts: 11,
        plans: ['pro'],
        remaining: 93,
        used: 7,
        limit: 56485,
        unit: 'credits',
        remainingAmount: 52535.72,
        usable: 52535.72,
        quotaTotal: 56485,
        display: '52535.72 / 56485 credits',
        icon: 'workbuddy-color',
        limiting: 'Total credits',
        resetsAt: '2026-12-31T00:00:00Z',
        windows: [
          { name: 'Total credits', accounts: 11, remaining: 93, used: 7, limit: 56485, unit: 'credits', remainingAmount: 52535.72, usable: 52535.72, quotaTotal: 56485, display: '52535.72 / 56485 credits', aside: false, resetsAt: null },
        ],
      },
      {
        id: 'codex',
        name: 'ChatGPT',
        kind: 'subscription',
        accounts: 1,
        plans: ['plus'],
        remaining: 95,
        used: 5,
        limiting: '5 hours',
        icon: 'codex-color',
        windows: [
          { name: '5 hours', accounts: 1, remaining: 100, used: 0, aside: false },
          { name: '7 days', accounts: 1, remaining: 95, used: 5, aside: false },
        ],
      },
      {
        id: 'om-200',
        name: 'OM白嫖日200',
        kind: 'balance',
        accounts: 1,
        remaining: null,
        limit: null,
        display: '200',
        balanceOnly: true,
        icon: 'generic',
        windows: [],
      },
    ],
  }
  const head = source.indexOf('function QuotaView(')
  const tail = source.indexOf('function ModelsView(')
  const view = source.slice(head, tail)
  const marker = 'const [data, setData] = useState(null)'
  assert.ok(view.includes(marker), 'QuotaView state moved; update render-check')
  const seededSource = (
    source.slice(0, head) +
    view.replace(marker, `const [data, setData] = useState(${JSON.stringify(seeded)})`) +
    source.slice(tail)
  ).replace("useState('connect')", "useState('quota')")
  delete globalThis[Symbol.for('dsh-magpie-connector.ui-lease')]
  runInThisContext(seededSource)
  const last = globalThis.__loadedAll[globalThis.__loadedAll.length - 1]
  const seededModule = last.factory((id) => {
    if (id === 'react') return React
    throw new Error(`unexpected require(${id})`)
  })
  const seen = new Map()
  seededModule.apply({
    slots: {
      inject: (slot, callback) => callback(),
      register(registration, Component) {
        seen.set(registration.name, Component)
        return () => {}
      },
    },
  })
  const quotaHtml = renderToStaticMarkup(React.createElement(seen.get('settings.section'), {}))
  for (const expected of ['WorkBuddy', '52,535.72 / 56,485', '93%', '11 个账号合计', 'ChatGPT', '5 hours', '7 days', 'OM白嫖日200', 'mgc-bal-cap', 'workbuddy-color']) {
    assert.ok(quotaHtml.includes(expected), `seeded quota tab is missing ${expected}`)
  }
  assert.ok(!quotaHtml.includes('这个页面出错了'), 'the quota tab threw on a real payload')

  const stripHead = source.indexOf('function QuotaStrip(')
  const stripTail = source.indexOf('function ProviderIcon(', stripHead)
  let stripSource = source.slice(stripHead, stripTail)
  stripSource = stripSource.replace('const [state, setState] = useState(null)', "const [state, setState] = useState({ configured: true, showQuota: true })")
  stripSource = stripSource.replace('const [data, setData] = useState(null)', `const [data, setData] = useState(${JSON.stringify(seeded)})`)
  assert.notEqual(stripSource, source.slice(stripHead, stripTail), 'QuotaStrip fixture state was not seeded')
  const seededStripSource = source.slice(0, stripHead) + stripSource + source.slice(stripTail)
  delete globalThis[Symbol.for('dsh-magpie-connector.ui-lease')]
  runInThisContext(seededStripSource)
  const stripDefinition = globalThis.__loadedAll[globalThis.__loadedAll.length - 1]
  const stripModule = stripDefinition.factory((id) => {
    if (id === 'react') return React
    throw new Error(`unexpected require(${id})`)
  })
  const stripComponents = new Map()
  stripModule.apply({ slots: { inject: (_slot, callback) => callback(), register: (registration, Component) => (stripComponents.set(registration.name, Component), () => {}) } })
  const stripHtml = renderToStaticMarkup(React.createElement(stripComponents.get('sidebar.session.action'), { wide: true }))
  for (const expected of ['WorkBuddy', 'ChatGPT', 'OM白嫖日200', '200']) {
    assert.ok(stripHtml.includes(expected), `sidebar supplier card is missing ${expected}`)
  }
  assert.match(stripHtml, /OM白嫖日200[\s\S]*?mgc-quota-a[^>]*>200<\/span>/, 'wallet balance is not alongside its provider name')
  const walletRow = stripHtml.match(/<div class="mgc-quota-row" title="OM白嫖日200[\s\S]*?<\/div><\/div>/)?.[0] || ''
  assert.ok(walletRow && !walletRow.includes('mgc-quota-win'), 'wallet amount wrapped into a second quota row')
}

/* Rules of hooks: hooks must be called before the first `return null`, otherwise the strip
 * renders fine while loading and then blows up on the data render (it vanished once). */
{
  const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  const body = source.slice(source.indexOf('function QuotaStrip('), source.indexOf('function ProviderIcon('))
  const early = body.search(/if \(!state\) return null/)
  assert.ok(early > 0, 'QuotaStrip lost its `if (!state) return null` guard')
  const late = [...body.matchAll(/\buse(?:State|Ref|Effect|Callback|Memo)\(/g)].filter((match) => match.index > early)
  assert.equal(late.length, 0, 'QuotaStrip calls a hook after returning null, so React throws on the data render')
  const total = [...body.matchAll(/\buse(?:State|Ref|Effect|Callback|Memo)\(/g)].length
  assert.ok(total >= 10, `QuotaStrip lost hooks (${total})`)
}

/* A view that reads a state variable it does not own throws on render and blanks the whole
 * settings section (it did: ProviderRows referenced `data`, which lives in QuotaView). */
{
  const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  const rows = source.slice(source.indexOf('function ProviderRows('), source.indexOf('function QuotaView('))
  assert.ok(rows.length > 200, 'ProviderRows body vanished')
  assert.ok(!/[^\w$.]data[?.]/.test(rows), 'ProviderRows reads `data`, which it does not receive — pass it as a prop instead')
  assert.ok(rows.includes('ProviderIcon'), 'ProviderRows stopped rendering the provider icon')
}

console.log(`render-check ok: ${html.length} bytes of markup, ${modelsHtml.length} bytes of models tab, ${styleTags[0].textContent.length} bytes of css`)
