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

const html = renderToStaticMarkup(React.createElement(section.Component, {}))
for (const expected of ['Magpie连接器', '远端网关', '保存并连接', '额度', '模型', 'Artifact', '技能', 'MCP']) {
  assert.ok(html.includes(expected), `rendered section is missing ${expected}`)
}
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
for (const expected of ['注入到聊天', '供应商名称', '刷新目录', '还没读到模型目录']) {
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
    skills: [{ name: 'uploaded-skill', files: 1 }],
    skillsDir: '/tmp/skills',
    local: [
      { dir: 'uploaded-skill', name: 'uploaded-skill', path: '/tmp/skills/uploaded-skill', files: 1 },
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
  for (const expected of ['资源库存在', '上传到资源库', '移除']) {
    assert.ok(skillsHtml.includes(expected), `seeded skills tab is missing ${expected}`)
  }
  assert.ok(!skillsHtml.includes('勾给哪些 Agent'), 'seeded skills tab still exposes agent assignment')
  assert.equal((skillsHtml.match(/class="mgc-badge mgc-badge-ok">资源库存在/g) || []).length, 1, 'only the real matching skill gets the badge')
}

/* Run the exact UI upload handler: only a live server conflict asks yes/no. */
{
  const start = source.indexOf('async function uploadLocalSkill(')
  const end = source.indexOf('function SkillsView(', start)
  const upload = runInThisContext(`(${source.slice(start, end).trim()})`)
  const entry = { path: '/tmp/local', name: 'demo' }
  for (const choice of [false, true]) {
    const calls = []
    let prompts = 0
    const result = await upload(entry, async (_path, body) => {
      calls.push(body)
      return calls.length === 1 ? { needsConfirmation: true, name: 'demo' } : { name: choice ? 'demo' : 'ds-demo' }
    }, (message) => { prompts++; assert.match(message, /是否覆盖/); return choice })
    assert.equal(prompts, 1)
    assert.equal(calls[1].overwrite, choice)
    assert.equal(result.name, choice ? 'demo' : 'ds-demo')
  }
  let calls = 0
  const result = await upload(entry, async () => { calls++; return { name: 'demo' } }, () => assert.fail('new skill must not prompt'))
  assert.equal(calls, 1)
  assert.equal(result.name, 'demo')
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
