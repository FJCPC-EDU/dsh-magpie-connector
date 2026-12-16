/**
 * magpie 连接器 — host half.
 *
 * DeepSeek Harness talks to a magpie gateway that runs on another machine.
 * magpie only wires the agents installed on its own computer, so everything
 * agent-shaped (artifacts, library skills, MCP servers and their tools) is
 * reached over the gateway's HTTP surface instead:
 *
 *   /api/hello, /api/version        liveness
 *   /v1/models                      model catalog
 *   /v1/magpie/limit                what the gateway key may use
 *   /v1/magpie/mcp                  MCP servers in the Library
 *   /v1/magpie/skills.tar.gz        the Library's skills, as folders
 *   /mcp/magpie/hub/<agent>         one MCP server that fronts the rest
 *   /mcp/magpie/memory              magpie's shared memory server
 *
 * The per-server endpoints stay loopback-only ("answers the agents on this
 * computer alone"), the hub does not, so artifact tools are driven through it.
 * Memory is the exception worth naming: its own endpoint also answers this
 * computer only, which is exactly where we are, so it is called directly.
 *
 * The browser half reads all of this from the same-origin routes below.
 */
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync, rmSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'

export const name = 'magpie-connector'
export const inject = ['webServer', 'mcpManager', 'credentials', 'configEditor', 'commands', 'systemPrompt', 'skills']

const DSH_HOME = process.env.DSH_HOME || join(homedir(), '.dsh')
/* 握手时报的版本号直接取 package.json，避免手写常量和发布版本漂移。 */
const PLUGIN_VERSION = (() => {
  try {
    return JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version || '0.0.0'
  } catch {
    return '0.0.0'
  }
})()
let storedKey = ''
/* magpie Web UI 的密钥与管理端口：只用来取供应商图标 / 推技能到资源库，和网关密钥分开存，
 * 但同样进宿主的凭据库，不落 state.json。 */
let storedWebKey = ''
const STATE_FILE = join(DSH_HOME, 'magpie-connector', 'state.json')
const SKILLS_DIR = join(DSH_HOME, 'skills')
/* magpie keeps one adapter per agent under internal/agent; `dsh` is DeepSeek Harness,
 * and the hub path segment is how it picks that adapter's per-agent tool switch. */
const HUB_AGENT = 'dsh'
const HUB_PATH = `/mcp/magpie/hub/${HUB_AGENT}?tools=on-demand`
/* magpie's memory server: streamable HTTP, loopback-only, four tools. */
const MEMORY_PATH = '/mcp/magpie/memory'
/* How many remembered lines the digest may carry into the prompt. */
const MEMORY_DIGEST_LIMIT = 12
const REMOTE_SKILL_NAME = 'magpie-skills'
const REMOTE_SKILL_PROVIDER = 'magpie-remote'
const REMOTE_SKILL_DESCRIPTION = 'Magpie 远端技能目录：先读本技能定位名称，再通过已连接的 Magpie MCP get_skill 按需读取单个技能。'
const MAX_JSON_BODY_BYTES = 16 * 1024 * 1024
const TIMEOUT_MS = 25_000

/* ---------------------------------------------------------------- state */

function text(value) {
  return typeof value === 'string' ? value.trim() : ''
}

function readRefresh(raw) {
  const mode = raw?.mode === 'off' || raw?.mode === 'daily' ? raw.mode : 'interval'
  const minutes = Number.isFinite(Number(raw?.minutes)) ? Math.min(1440, Math.max(1, Math.round(Number(raw.minutes)))) : 30
  const time = /^([01]\d|2[0-3]):([0-5]\d)$/.test(text(raw?.time)) ? text(raw.time) : '09:00'
  return { mode, minutes, time }
}

function readModelRefresh(raw) {
  const minutes = Number(raw?.minutes)
  return { enabled: raw?.enabled === true, minutes: Number.isFinite(minutes) ? Math.min(1440, Math.max(1, Math.round(minutes))) : 30 }
}

/** The magpie Web UI port; 3430 is magpie's own default. */
function readWebPort(raw) {
  const value = Number(raw)
  return Number.isInteger(value) && value >= 1 && value <= 65535 ? value : 3430
}

function readState() {
  try {
    const parsed = JSON.parse(readFileSync(STATE_FILE, 'utf8'))
    return {
      baseUrl: text(parsed.baseUrl),
      key: text(parsed.key), // read-only migration from older releases
      disconnected: parsed.disconnected === true,
      webPort: readWebPort(parsed.webPort),
      showQuota: parsed.showQuota !== false,
      quotaMode: parsed.quotaMode === 'used' ? 'used' : 'remaining',
      providerName: text(parsed.providerName),
      modelRefresh: readModelRefresh(parsed.modelRefresh),
      defaultModel: text(parsed.defaultModel),
      quotaRefresh: readRefresh(parsed.quotaRefresh),
      memoryDigest: parsed.memoryDigest !== false,
      skillUploads: readSkillUploads(parsed.skillUploads),
    }
  } catch {
    return { baseUrl: '', key: '', disconnected: false, webPort: 3430, showQuota: true, quotaMode: 'remaining', providerName: '', modelRefresh: readModelRefresh(null), defaultModel: '', quotaRefresh: readRefresh(null), memoryDigest: true, skillUploads: {} }
  }
}

function readSkillUploads(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  return Object.fromEntries(Object.entries(raw).filter(([name, row]) =>
    SKILL_NAME.test(name) && row && typeof row === 'object' && /^[a-f0-9]{64}$/.test(row.hash) && Number.isFinite(row.uploadedAt) && typeof row.page === 'string' && /^https?:\/\//.test(row.page),
  ).map(([name, row]) => [name, { hash: row.hash, uploadedAt: row.uploadedAt, page: row.page }]))
}

function skillContentHash(content) {
  return createHash('sha256').update(Buffer.isBuffer(content) ? content : Buffer.from(String(content), 'utf8')).digest('hex')
}

function isSkillUploadedByMe(name, content, records = readState().skillUploads, page = config().webPage) {
  const record = records?.[name]
  return Boolean(record && page && record.page === page && (typeof content === 'string' || Buffer.isBuffer(content)) && skillContentHash(content) === record.hash)
}

function rememberSkillUpload(name, content, page) {
  const state = readState()
  state.skillUploads[name] = { hash: skillContentHash(content), uploadedAt: Date.now(), page }
  writeState(state)
}

function forgetSkillUpload(name) {
  const state = readState()
  delete state.skillUploads[name]
  writeState(state)
}

function writeState(next) {
  mkdirSync(dirname(STATE_FILE), { recursive: true })
  /* 写一半炸掉会留下坏 JSON，下次启动就当成「没配置」——先写临时文件再换名。 */
  const temporary = `${STATE_FILE}.tmp`
  const { key: _legacyKey, ...publicState } = next
  writeFileSync(temporary, `${JSON.stringify(publicState, null, 2)}\n`, 'utf8')
  renameSync(temporary, STATE_FILE)
}

/** A pasted gateway URL often carries a trailing slash or the /v1 suffix. */
function normalizeBase(raw) {
  let url = text(raw)
  if (!url) return ''
  if (!/^https?:\/\//i.test(url)) url = `http://${url}`
  url = url.replace(/\/+$/, '')
  url = url.replace(/\/v1$/i, '')
  return url
}

function config() {
  const saved = readState()
  const baseUrl = normalizeBase(saved.baseUrl)
  return {
    baseUrl,
    key: saved.disconnected ? '' : storedKey || saved.key || text(process.env.MAGPIE_API_KEY),
    keyFromEnv: !saved.disconnected && !storedKey && !saved.key && Boolean(text(process.env.MAGPIE_API_KEY)),
    webPort: saved.webPort,
    webKey: saved.disconnected ? '' : storedWebKey,
    /* 页面地址不再让人手填：主机跟网关地址走，端口就是管理端口。 */
    webPage: pageUrlFor(baseUrl, saved.webPort),
    showQuota: saved.showQuota,
    quotaMode: saved.quotaMode,
    providerName: saved.providerName,
    modelRefresh: saved.modelRefresh,
    defaultModel: saved.defaultModel,
    quotaRefresh: saved.quotaRefresh,
    memoryDigest: saved.memoryDigest,
  }
}

/** `http://<gateway host>:<port>` — the magpie Web UI sits on the gateway's host. */
function pageUrlFor(baseUrl, port) {
  if (!baseUrl) return ''
  try {
    const origin = new URL(baseUrl)
    return `${origin.protocol}//${origin.hostname}:${readWebPort(port)}`
  } catch {
    return ''
  }
}

function maskKey(key) {
  if (!key) return ''
  if (key.length <= 8) return '****'
  return `${key.slice(0, 4)}****${key.slice(-4)}`
}

/* ----------------------------------------------------------------- http */

async function gateway(cfg, pathname, init = {}) {
  if (!cfg.baseUrl) throw new Error('还没配置 magpie 网关地址')
  if (!cfg.key) throw new Error('还没配置网关密钥')
  const headers = { authorization: `Bearer ${cfg.key}`, ...(init.headers || {}) }
  const url = `${cfg.baseUrl}${pathname}`
  let res
  try {
    res = await fetch(url, {
      ...init,
      headers,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
  } catch (error) {
    const cause = error?.cause?.code || error?.cause?.message || error?.message || '网络错误'
    const timeout = error?.name === 'TimeoutError' ? '（25 秒超时）' : ''
    throw new Error(`连不上 ${cfg.baseUrl}${timeout}：${cause}`)
  }
  if (!res.ok) {
    const body = await res.text().catch(() => '')
    const hint = res.status === 401 ? '（网关密钥无效或未授权这台机器）' : ''
    throw new Error(`${pathname} → HTTP ${res.status}${hint} ${body.slice(0, 200)}`.trim())
  }
  return res
}

async function gatewayJson(cfg, pathname) {
  return (await gateway(cfg, pathname)).json()
}

async function gatewayText(cfg, pathname) {
  return (await gateway(cfg, pathname)).text()
}


/* ------------------------------------------------------------------ hub */

const sessions = new Map()
/* The memory server keeps its own MCP session, separate from the hub's. */
const memorySessions = new Map()
/** Connection changes: the hub registration and the shared credential follow the panel. */
const listeners = new Set()
let connectionEpoch = 0
let digestEpoch = 0
/* Serialize connection intent, including async credential writes. A later disconnect
 * must stay last even when an earlier health probe finishes after it. Recover the
 * queue after errors so one unreachable gateway cannot block future operations. */
let connectionWrites = Promise.resolve()
function withConnectionWrite(operation) {
  const result = connectionWrites.then(operation)
  connectionWrites = result.catch(() => {})
  return result
}
function changed() {
  connectionEpoch += 1
  digestEpoch += 1
  sessions.clear()
  memorySessions.clear()
  quotaCache = { at: 0, accounts: 0, providers: [] }
  libraryCache = { key: '', at: 0, files: null }
  modelsCache = { at: 0, rows: [], error: '' }
  digestCache.text = ''
  digestCache.at = 0
  digestCache.error = ''
  for (const listener of listeners) listener()
}

/** Quota is cached: the page reads the cache, a timer or the refresh button refills it. */
let quotaCache = { at: 0, accounts: 0, providers: [] }
const quotaListeners = new Set()
function quotaChanged() {
  for (const listener of quotaListeners) listener()
}

async function refreshQuota() {
  const cfg = config()
  const epoch = connectionEpoch
  /* /quotas carries the numbers, /quotas/cards carries the provider icons; the two lists
   * differ in order and length, so the icon is merged by provider id. Icons are a nicety —
   * a failure there must not cost the numbers. */
  const [answer, cards] = await Promise.all([
    gatewayJson(cfg, '/v1/magpie/quotas'),
    gatewayJson(cfg, '/v1/magpie/quotas/cards').catch(() => null),
  ])
  const entries = Array.isArray(answer?.data) ? answer.data : []
  const icons = {}
  for (const card of Array.isArray(cards?.data) ? cards.data : []) {
    const id = text(card?.provider)
    if (id && icons[id] === undefined) icons[id] = text(card?.icon)
  }
  if (epoch === connectionEpoch) quotaCache = { at: Date.now(), accounts: entries.length, providers: aggregateQuota(entries, icons) }
  return quotaCache
}

/* magpie names its icons. Built-in names (`codex-color`) ship with the plugin; an icon the user
 * drew on magpie arrives as `file:<hash>.<ext>`, whose bytes only exist on magpie's own disk —
 * those get served once someone drops the file in through the settings page. */
const ICON_NAME = /^[a-z0-9][a-z0-9-]{0,40}$/
const ICON_FILE = /^file:([a-z0-9][a-z0-9-]{0,63})\.(svg|png|webp|jpg|jpeg)$/i
const ICON_EXTS = ['svg', 'png', 'webp', 'jpg', 'jpeg']

/** `codex-color` → {key:'codex-color', ext:'svg'}; `file:33fd….png` → {key:'33fd…', ext:'png'}. */
function iconTarget(rawName) {
  const name = text(rawName)
  const file = ICON_FILE.exec(name)
  if (file) return { key: file[1].toLowerCase(), ext: file[2].toLowerCase() }
  if (ICON_NAME.test(name)) return { key: name, ext: 'svg' }
  return null
}

/** The extension this icon actually exists under, if any. */
function iconExtension(target) {
  if (!target) return ''
  for (const ext of [target.ext, ...ICON_EXTS]) {
    if (iconPath(target.key, ext)) return ext
  }
  return ''
}

/**
 * Which icon the browser can actually paint: the name magpie gave us when that file is here,
 * otherwise whatever was dropped in for this provider id (`file:<id>.<ext>`), otherwise the
 * original name so the client can fall back to a monogram.
 */
function resolveIcon(icon, id) {
  const given = iconTarget(icon)
  const ext = iconExtension(given)
  if (ext) return ext === given.ext ? text(icon) : `file:${given.key}.${ext}`
  const own = iconTarget(`file:${text(id).toLowerCase()}.png`)
  const ownExt = iconExtension(own)
  return ownExt ? `file:${own.key}.${ownExt}` : text(icon)
}

/** Where pictures given to providers are kept: pulled ones live with the state, the
 *  bundled set keeps shipping with the package (a reinstall must not wipe what was pulled). */
const USER_ICON_DIR = join(DSH_HOME, 'magpie-connector', 'icons')
const BUNDLED_ICON_DIR = fileURLToPath(new URL('./icons/', import.meta.url))

function iconDirs() {
  return [USER_ICON_DIR, BUNDLED_ICON_DIR]
}

/** Absolute path of an icon if it exists, looking in the pulled set first. */
function iconPath(key, ext) {
  for (const dir of iconDirs()) {
    const candidate = join(dir, `${key}.${ext}`)
    if (existsSync(candidate)) return candidate
  }
  return ''
}

/**
 * Pull the pictures given to providers out of magpie's Web UI.
 *
 * The gateway has no route for them: `/api/icons/<name>` belongs to the settings page, and the
 * page only answers a browser that signed in. `?k=<web key>` does that and sets a cookie, so both
 * requests go through the same pair of calls the page itself makes.
 */
async function webSession(cfg, webKey, webUrl) {
  let origin
  try {
    origin = new URL(cfg.baseUrl)
  } catch {
    throw new Error(`网关地址不是合法 URL：${cfg.baseUrl || '（空）'}；到「设置 → Magpie连接器 → 连接」改成 http://主机:端口`)
  }
  const page = text(webUrl) ? normalizeBase(webUrl) : (text(cfg.webPage) || `http://${origin.hostname}:${readWebPort(cfg.webPort)}`)
  let pageUrl
  try {
    pageUrl = new URL(page)
  } catch {
    throw new Error('Web UI 地址不是合法 URL')
  }
  if (!['http:', 'https:'].includes(pageUrl.protocol) || pageUrl.hostname !== origin.hostname || pageUrl.username || pageUrl['pass' + 'word']) {
    throw new Error('Web UI 地址必须使用 magpie 网关同一主机的 HTTP(S) 地址')
  }
  const signIn = await fetch(`${pageUrl.origin}/?k=${encodeURIComponent(webKey)}`, { redirect: 'manual', signal: AbortSignal.timeout(15000) })
  const headers = typeof signIn.headers.getSetCookie === 'function' ? signIn.headers.getSetCookie() : [signIn.headers.get('set-cookie') ?? '']
  const cookie = headers.filter(Boolean).map((value) => String(value).split(';')[0]).join('; ')
  if (!cookie) {
    const why = await signIn.text().catch(() => '')
    throw new Error(`Web UI 没接受这个密钥（HTTP ${signIn.status}）：${text(why).slice(0, 120)}`)
  }
  return { page: pageUrl.origin, cookie }
}

async function pullIcons(cfg, webKey, webUrl) {
  const { page, cookie } = await webSession(cfg, webKey, webUrl)
  const cards = await gatewayJson(cfg, '/v1/magpie/quotas/cards')
  const names = new Set()
  for (const card of Array.isArray(cards?.data) ? cards.data : []) {
    const icon = text(card?.icon)
    if (icon.startsWith('file:')) names.add(icon.slice(5))
  }
  const saved = []
  const failed = []
  mkdirSync(USER_ICON_DIR, { recursive: true })
  for (const name of names) {
    if (!/^[0-9a-f]{16}\.(png|jpg|jpeg|gif|webp|ico|svg)$/i.test(name)) {
      failed.push(`${name}（文件名不是 magpie 存的样子）`)
      continue
    }
    try {
      const res = await fetch(`${page}/api/icons/${encodeURIComponent(name)}`, { headers: { cookie }, signal: AbortSignal.timeout(15000) })
      if (!res.ok) {
        failed.push(`${name} → HTTP ${res.status}`)
        continue
      }
      const bytes = Buffer.from(await res.arrayBuffer())
      if (!bytes.length || bytes.length > 1024 * 1024) {
        failed.push(`${name} → ${bytes.length} 字节`)
        continue
      }
      writeFileSync(join(USER_ICON_DIR, name), bytes)
      saved.push(name)
    } catch (err) {
      failed.push(`${name} → ${err.message}`)
    }
  }
  return { page, saved, failed, total: names.size }
}

/**
 * 后台自动取一次图标：连上/保存后调用，失败就安静放弃（图标只是装饰，首字母占位照常显示）。
 * 返回一句给面板看的结果，或 null 表示没条件（缺 Web 密钥）。
 */
let lastIconPull = 0
async function autoPullIcons(cfg = config(), force = false) {
  if (!cfg.baseUrl || !cfg.webKey) return null
  /* 保存和「连接已变更」会前后脚各叫一次，5 秒内只跑一次。 */
  if (!force && Date.now() - lastIconPull < 5000) return null
  lastIconPull = Date.now()
  try {
    const result = await pullIcons(cfg, cfg.webKey, cfg.webPage)
    return { ok: true, saved: result.saved.length, failed: result.failed.length, total: result.total, at: Date.now() }
  } catch (error) {
    return { ok: false, saved: 0, failed: 0, error: error instanceof Error ? error.message : String(error), at: Date.now() }
  }
}

/** Minutes from now to the next HH:MM local time. */
function msUntil(time) {
  const [hour, minute] = text(time).split(':').map(Number)
  const now = new Date()
  const target = new Date(now)
  target.setHours(hour || 0, minute || 0, 0, 0)
  if (target.getTime() <= now.getTime()) target.setDate(target.getDate() + 1)
  return target.getTime() - now.getTime()
}

/** Credential name shared with the llm provider and the MCP header template. */
const CREDENTIAL = 'MAGPIE_API_KEY'
/** magpie Web UI 的密钥单独一把，只在取图标 / 推技能时用。 */
const WEB_CREDENTIAL = 'MAGPIE_WEB_KEY'
let rpcId = 0

async function rpc(cfg, message, sessionId, pathname = HUB_PATH) {
  const headers = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
  }
  if (sessionId) headers['mcp-session-id'] = sessionId
  const res = await gateway(cfg, pathname, {
    method: 'POST',
    headers,
    body: JSON.stringify(message),
  })
  const nextSession = res.headers.get('mcp-session-id') || sessionId
  const type = res.headers.get('content-type') || ''
  let payload = null
  if (type.includes('text/event-stream')) {
    const raw = await res.text()
    for (const line of raw.split(/\r?\n/)) {
      const match = /^data:(.*)$/.exec(line)
      if (!match) continue
      const chunk = match[1].trim()
      if (!chunk || chunk === '[DONE]') continue
      try {
        const parsed = JSON.parse(chunk)
        if (parsed && (parsed.id !== undefined || parsed.result || parsed.error)) payload = parsed
      } catch {
        /* a notification we cannot read is not fatal */
      }
    }
  } else {
    const raw = await res.text()
    if (raw.trim()) {
      try {
        payload = JSON.parse(raw)
      } catch {
        payload = null
      }
    }
  }
  return { payload, sessionId: nextSession }
}

/** One handshake per endpoint; the store remembers which session belongs to which base URL. */
function sessionKey(cfg) {
  return `${cfg.baseUrl}\u0000${cfg.key}`
}

async function openSession(cfg, pathname, store, label) {
  const key = sessionKey(cfg)
  const cached = store.get(key)
  if (cached) return cached
  const handshake = await rpc(
    cfg,
    {
      jsonrpc: '2.0',
      id: ++rpcId,
      method: 'initialize',
      params: {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'dsh-magpie-connector', version: PLUGIN_VERSION },
      },
    },
    undefined,
    pathname,
  )
  if (!handshake.payload?.result || handshake.payload?.error) throw new Error(`${label} initialize 失败：响应缺少 result`)
  if (!handshake.sessionId) throw new Error(`${label} 没有回 Mcp-Session-Id`)
  await rpc(cfg, { jsonrpc: '2.0', method: 'notifications/initialized' }, handshake.sessionId, pathname)
  store.set(key, handshake.sessionId)
  return handshake.sessionId
}

async function mcpRpc(cfg, pathname, store, label, method, params) {
  const key = sessionKey(cfg)
  const sessionId = await openSession(cfg, pathname, store, label)
  let answer
  try {
    answer = await rpc(cfg, { jsonrpc: '2.0', id: ++rpcId, method, params: params || {} }, sessionId, pathname)
  } catch (error) {
    store.delete(key)
    throw error
  }
  if (answer.payload?.error) {
    store.delete(key)
    throw new Error(answer.payload.error.message || `${label} ${method} 失败`)
  }
  if (!answer.payload || !Object.hasOwn(answer.payload, 'result')) {
    store.delete(key)
    throw new Error(`${label} ${method} 响应缺少 result`)
  }
  return answer.payload.result
}

async function hubSession(cfg) {
  return openSession(cfg, HUB_PATH, sessions, 'hub')
}

async function hubRpc(cfg, method, params) {
  return mcpRpc(cfg, HUB_PATH, sessions, 'hub', method, params)
}

/** MCP answers carry text blocks; hand back the text and, when it is JSON, the value. */
function flatten(result) {
  const blocks = Array.isArray(result?.content) ? result.content : []
  const textOut = blocks
    .filter((block) => block && block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('\n')
  let data
  try {
    data = textOut ? JSON.parse(textOut) : undefined
  } catch {
    data = undefined
  }
  return { text: textOut, data, isError: Boolean(result?.isError) }
}

async function hubTool(cfg, toolName, args) {
  const result = await hubRpc(cfg, 'tools/call', { name: toolName, arguments: args || {} })
  const flat = flatten(result)
  return { tool: toolName, ...flat }
}

function remoteSkillRows(raw) {
  const rows = []
  const seen = new Set()
  for (const line of String(raw || '').split(/\r?\n/)) {
    const match = /^\s*[-*•]\s*`?([a-z0-9]+(?:-[a-z0-9]+)*)`?\s*(?:—|-|:|：)\s*(.+?)\s*$/.exec(line)
    if (!match || seen.has(match[1])) continue
    seen.add(match[1])
    rows.push({ name: match[1], description: match[2].replace(/\s+/g, ' ').trim() })
  }
  return rows
}

async function remoteSkillCatalog(options = {}) {
  const cfg = config()
  if (!cfg.baseUrl || !cfg.key) return { rows: [], text: '' }
  const result = await hubTool(cfg, 'get_skill', {})
  if (result.isError) throw new Error(text(result.text) || 'Magpie 技能目录读取失败')
  return { rows: remoteSkillRows(result.text), text: result.text }
}

function remoteSkillBody(catalog) {
  const lines = catalog.rows.length
    ? catalog.rows.map(({ name, description }) => `- ${name} — ${description} — 取用：调用已连接的 Magpie MCP 工具 \`get_skill\`，参数 \`{"name":"${name}"}\``)
    : ['- 当前网关没有返回可用技能；连接恢复后重新读取本技能即可刷新目录。']
  return [
    '# magpie-skills',
    '',
    '这是 Magpie 远端技能的单技能路由。下面只列名称、用途和取用方式；技能正文及其附属文件留在远端，不预先下载到本机。',
    '',
    ...lines,
    '',
    '使用某项技能时，先按上面的名称调用已连接 Magpie MCP 的 `get_skill`；传 `name` 读取该技能的 SKILL.md，传 `name` 与 `file` 读取其附属文件。',
  ].join('\n')
}

function registerRemoteSkillProvider(ctx, onInvalidate = () => {}) {
  if (!ctx.skills?.registerProvider) return () => {}
  return ctx.skills.registerProvider((control) => {
    onInvalidate(() => control.invalidate())
    return {
    name: REMOTE_SKILL_PROVIDER,
    async list() {
      const catalog = await remoteSkillCatalog()
      return [{
        name: REMOTE_SKILL_NAME,
        description: REMOTE_SKILL_DESCRIPTION,
        invocation: { modelInvocable: true, userInvocable: false },
        source: 'custom',
        provider: REMOTE_SKILL_PROVIDER,
        rank: 500,
        locator: catalog,
        resourceBase: { kind: 'opaque', description: 'Magpie MCP hub get_skill' },
      }]
    },
    async get(candidate) {
      if (candidate.name !== REMOTE_SKILL_NAME) return undefined
      const catalog = candidate.locator?.rows ? candidate.locator : await remoteSkillCatalog()
      return {
        name: REMOTE_SKILL_NAME,
        description: REMOTE_SKILL_DESCRIPTION,
        invocation: { modelInvocable: true, userInvocable: false },
        source: 'custom',
        provider: REMOTE_SKILL_PROVIDER,
        content: remoteSkillBody(catalog),
        resourceBase: { kind: 'opaque', description: 'Magpie MCP hub get_skill' },
      }
    },
    }
  })
}

async function memoryTool(cfg, toolName, args) {
  if (!cfg.baseUrl) throw new Error('还没连接 magpie 网关')
  const result = await mcpRpc(cfg, MEMORY_PATH, memorySessions, 'memory', 'tools/call', { name: toolName, arguments: args || {} })
  const flat = flatten(result)
  if (flat.isError) throw new Error(text(flat.text) || `magpie 拒绝了 ${toolName}`)
  return flat
}

/* -------------------------------------------------------------- memory */

/**
 * magpie's memory tools answer in prose, one `[id] kind, scope, #tags, time: text`
 * line per memory plus a trailing `(looked in: …)` note. The prompt digest keeps
 * the lines and drops the note.
 */
function digestLines(raw, limit = MEMORY_DIGEST_LIMIT) {
  return String(raw || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('(looked in:'))
    .slice(0, limit)
    .map((line) => '- ' + line.replace(/^\[[^\]]*\]\s*/, ''))
}

/** The panel wants the id for 「忘记」, so the same lines are also split into fields. */
function memoryRows(raw, limit = 20) {
  const rows = []
  for (const line of String(raw || '').split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('(looked in:')) continue
    const hit = /^\[([^\]]+)\]\s*([^,]*),\s*([^,]*),\s*(.*)$/.exec(trimmed)
    if (hit) {
      const rest = hit[4]
      const cut = rest.indexOf(': ')
      rows.push({
        id: hit[1].trim(),
        kind: hit[2].trim(),
        scope: hit[3].trim(),
        meta: cut === -1 ? rest.trim() : rest.slice(0, cut).trim(),
        text: cut === -1 ? '' : rest.slice(cut + 2).trim(),
      })
    } else {
      rows.push({ id: '', kind: '', scope: '', meta: '', text: trimmed })
    }
    if (rows.length >= limit) break
  }
  return rows
}

/** What the prompt context reads. Refilled by a timer, by the panel, and after a save. */
const digestCache = { text: '', at: 0, error: '' }
const DIGEST_TTL_MS = 10 * 60_000

async function refreshMemoryDigest(force = false) {
  const cfg = config()
  const epoch = digestEpoch
  if (!cfg.memoryDigest || !cfg.baseUrl || !cfg.key) {
    digestCache.text = ''
    digestCache.at = Date.now()
    return digestCache
  }
  if (!force && Date.now() - digestCache.at < DIGEST_TTL_MS) return digestCache
  let text_ = ''
  let error_ = ''
  try {
    const out = await memoryTool(cfg, 'memory_search', { limit: MEMORY_DIGEST_LIMIT })
    text_ = digestLines(out.text).join('\n')
  } catch (error) {
    error_ = error instanceof Error ? error.message : String(error)
  }
  if (epoch === digestEpoch) {
    digestCache.text = text_
    digestCache.error = error_
    digestCache.at = Date.now()
  }
  return digestCache
}

/** The prompt contribution: empty when nothing is remembered, so the section just disappears. */
function memoryPromptText() {
  if (!config().memoryDigest) return ''
  if (!digestCache.text) return ''
  return `## magpie 记忆（这台电脑上的 magpie 记着的，和当前项目有关的）\n${digestCache.text}`
}

/** Same call, but a refusal from magpie surfaces as an error instead of a success. */
async function artifactTool(cfg, toolName, args) {
  const out = await hubTool(cfg, toolName, args)
  if (out?.isError === true) throw new Error(text(out.text) || 'magpie 拒绝了这次 artifact 操作')
  return out
}

/* -------------------------------------------------------------- skills */

/** Reject archive paths that could escape the skills directory on POSIX or Windows. */
function safeArchivePath(path) {
  return Boolean(path) && !path.startsWith('/') && !path.includes('\\') && !path.includes(':') && path.split('/').every((part) => part && part !== '.' && part !== '..')
}

/** Minimal ustar reader: enough for magpie's skills archive. */
function tarFiles(buffer) {
  const files = new Map()
  let offset = 0
  /* 远端给的 tar 不可全信：单个文件、总文件数都设上限，免得内存被吃干。 */
  const MAX_FILE = 8 * 1024 * 1024
  const MAX_FILES = 5000
  const field = (block, start, length) => {
    const slice = block.subarray(start, start + length)
    const end = slice.indexOf(0)
    return (end === -1 ? slice : slice.subarray(0, end)).toString('utf8').trim()
  }
  while (offset < buffer.length) {
    if (offset + 512 > buffer.length) {
      if (buffer.subarray(offset).some((byte) => byte !== 0)) throw new Error('技能归档的 tar 头被截断')
      break
    }
    const header = buffer.subarray(offset, offset + 512)
    if (header.every((byte) => byte === 0)) break
    const name = field(header, 0, 100)
    const prefix = field(header, 345, 155)
    const path = prefix ? `${prefix}/${name}` : name
    const rawSize = field(header, 124, 12)
    if (!/^[0-7]+$/.test(rawSize)) throw new Error('技能归档包含无效文件长度')
    const size = Number.parseInt(rawSize, 8)
    const flag = String.fromCharCode(header[156] || 0x30)
    const start = offset + 512
    const end = start + size
    if (end > buffer.length) throw new Error('技能归档的文件内容被截断')
    const safePath = path.replace(/^\.\//, '')
    if (safeArchivePath(safePath) && flag === '0' && size <= MAX_FILE && files.size < MAX_FILES) {
      files.set(safePath, buffer.subarray(start, end))
    }
    offset = start + Math.ceil(size / 512) * 512
  }
  return files
}

const SKILL_NAME = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/

/** The Library's skills, as `<name>/SKILL.md` folders inside the tar. */
function readLibrary(files) {
  const names = new Set()
  for (const path of files.keys()) {
    const parts = path.split('/')
    if (parts.length >= 2 && parts[1] === 'SKILL.md' && SKILL_NAME.test(parts[0])) names.add(parts[0])
  }
  return [...names].sort()
}

/* ------------------------------------------------- 本地技能（同步用） */

/** YAML front matter 里的 name / description；没有就不猜。 */
function readFrontMatter(raw) {
  const found = /^---\r?\n([\s\S]*?)\r?\n---/.exec(raw)
  if (!found) return {}
  const pick = (key) => {
    const line = new RegExp(`^${key}:\\s*(.+)$`, 'm').exec(found[1])
    return line ? line[1].trim().replace(/^["']|["']$/g, '') : ''
  }
  return { name: pick('name'), description: pick('description') }
}

function countFiles(dir) {
  let total = 0
  try {
    for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) if (entry.isFile()) total += 1
  } catch {
    return 0
  }
  return total
}

/** $DSH_HOME/skills 下的每个文件夹，按名字排好。 */
function localSkills() {
  if (!existsSync(SKILLS_DIR)) return []
  const out = []
  for (const entry of readdirSync(SKILLS_DIR, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.') || entry.name.includes('.bak-')) continue
    const dir = join(SKILLS_DIR, entry.name)
    const manifest = join(dir, 'SKILL.md')
    if (!lstatSync(manifest, { throwIfNoEntry: false })?.isFile()) continue
    let meta = {}
    try {
      meta = readFrontMatter(readFileSync(join(dir, 'SKILL.md'), 'utf8'))
    } catch {
      meta = {}
    }
    out.push({
      dir: entry.name,
      name: text(meta.name) || entry.name,
      description: text(meta.description).slice(0, 140),
      files: countFiles(dir),
      pulled: existsSync(join(dir, '.magpie-pulled')),
      path: dir,
    })
  }
  return out.sort((a, b) => a.dir.localeCompare(b.dir))
}

/**
 * 把资源库里的一个技能下载到本地。只往下走：
 * - 本机没有同名文件夹：直接写；
 * - 本机那份是资源库下载的（有 .magpie-pulled）：先把旧文件夹改名备份，再整套重写；
 * - 本机那份是自己原有的：拒绝，绝不覆盖、不移动。
 */
function installSkill(cfg, files, skill, skillsDir = SKILLS_DIR) {
  const target = join(skillsDir, skill)
  const entries = [...files.keys()].filter((path) => path.startsWith(`${skill}/`))
  if (!entries.includes(`${skill}/SKILL.md`)) throw new Error(`资源库里没有 ${skill}/SKILL.md`)
  if (entries.some((path) => !safeArchivePath(path))) throw new Error('技能目录包含不安全的文件路径')
  const present = existsSync(target)
  if (present && !existsSync(join(target, '.magpie-pulled'))) {
    throw new Error(`本机已有同名技能 ${skill}（不是从资源库下载的），没有覆盖它`)
  }
  let backup = ''
  if (present) {
    backup = `${target}.bak-${new Date().toISOString().replace(/[:.]/g, '-')}`
    renameSync(target, backup)
  }
  try {
    for (const path of entries) {
      const destination = join(skillsDir, path)
      mkdirSync(dirname(destination), { recursive: true })
      writeFileSync(destination, files.get(path))
    }
    writeFileSync(join(target, '.magpie-pulled'), `from=${cfg.baseUrl}\nskill=${skill}\n`, 'utf8')
  } catch (error) {
    rmSync(target, { recursive: true, force: true })
    if (backup) renameSync(backup, target)
    throw error
  }
  return { ok: true, name: skill, path: target, files: entries.length, written: entries.length, backup }
}

/* 模型目录也缓存：点开模型页立刻有东西，5 分钟内不重复问网关。 */
const MODELS_TTL_MS = 5 * 60_000
let modelsCache = { at: 0, rows: [], error: '' }

/* 资源库整包只下一遍：装第 2、3 个技能时命中缓存，不再重复拉几 MB。 */
let libraryCache = { key: '', at: 0, files: null }

async function libraryFiles(cfg, fresh = false) {
  const key = `${cfg.baseUrl}\u0000${cfg.key}`
  if (!fresh && libraryCache.files && libraryCache.key === key && Date.now() - libraryCache.at < 60_000) {
    return libraryCache.files
  }
  const res = await gateway(cfg, '/v1/magpie/skills.tar.gz')
  const bytes = Buffer.from(await res.arrayBuffer())
  if (bytes.length > 64 * 1024 * 1024) throw new Error('资源库的 skills 包超过 64 MB，先到 magpie 里清一清')
  /* maxOutputLength 挡住解压炸弹：gzip 40 倍膨胀也不至于打爆内存。 */
  const files = tarFiles(gunzipSync(bytes, { maxOutputLength: 128 * 1024 * 1024 }))
  libraryCache = { key, at: Date.now(), files }
  return files
}

/** 技能文件夹里的相对路径（POSIX 风格），只用来报告没上传的文件。 */
function walkFiles(root, prefix = '') {
  const out = []
  for (const entry of readdirSync(join(root, prefix), { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) out.push(...walkFiles(root, rel))
    else if (entry.isFile()) out.push(rel)
  }
  return out
}

/**
 * 把一个含 SKILL.md 的本地技能文件夹写进远端 magpie 资源库。
 *
 * Gateway 的 /v1/magpie/library 只读，所以写走远端 magpie Web UI 的接口（需 web key，
 * 与取回图标同一套 ?k= 登录）。网页端「新建技能」就是这两步：
 *   POST {page}/api/library/skills/create  {name, description, agents}  生成带 front matter 的 SKILL.md
 *   POST {page}/api/library/skills/save    {name, file:"SKILL.md", text, was}  写入正文
 * save 的 was 是乐观锁，必须等于文件当前内容，所以先 GET /api/library/skill 拿当前 text；
 * 拿不到（技能还不存在）就先 create 再 GET。已有条目直接覆盖，不增加确认/改名分支。
 *
 * 已知上限（ponytail）：网页端的 save 只能改「已存在」的文件、不能新增文件，所以本版只
 * 上传 SKILL.md；技能里其它文件列进 skipped 如实回报。要整套文件夹需 magpie 端加新建文件
 * 的端点，或在 magpie 本机用 `magpie library skill update`。
 */
async function pushSkillToLibrary(cfg, webKey, webUrl, dir, opts = {}) {
  const skill = prepareLibrarySkill(dir, opts)
  const names = readLibrary(await libraryFiles(cfg, true))
  const session = await librarySession(cfg, webKey, webUrl)
  return saveLibrarySkill(session, skill, names.includes(skill.name))
}

function prepareLibrarySkill(dir, opts) {
  const root = text(dir)
  if (!root) throw new Error('缺少本地技能文件夹路径')
  let raw
  try {
    raw = readFileSync(join(root, 'SKILL.md'), 'utf8')
  } catch {
    throw new Error(`${root} 里没有 SKILL.md，不是技能文件夹`)
  }
  const meta = readFrontMatter(raw)
  const name = text(opts.name) || text(meta.name) || root.replace(/[\\/]+$/, '').split(/[\\/]/).pop()
  if (!SKILL_NAME.test(name)) throw new Error(`技能名不合法：${name}（字母数字开头，只含字母数字 . _ -）`)
  const description = (text(opts.description) || text(meta.description) || `本地技能 ${name}`).replace(/\s+/g, ' ').trim().slice(0, 1024)
  const agents = Array.isArray(opts.agents) ? opts.agents.map(text).filter(Boolean) : []
  const skipped = walkFiles(root).filter((rel) => rel !== 'SKILL.md' && !rel.startsWith('.') && !/(^|\/)(node_modules|\.git)\//.test(rel))
  return { name, description, agents, raw, skipped }
}

async function librarySession(cfg, webKey, webUrl) {
  const { page, cookie } = await webSession(cfg, webKey, webUrl)
  const headers = { 'content-type': 'application/json', cookie }
  const call = async (path, method, payload) => {
    let res
    try {
      res = await fetch(`${page}${path}`, {
        method,
        headers,
        redirect: 'error',
        ...(payload ? { body: JSON.stringify(payload) } : {}),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      })
    } catch (error) {
      throw new Error(`${path} → 请求失败：${failureText(error)}（Web UI ${page} 没响应，确认地址和网络）`)
    }
    const rawBody = await res.text().catch(() => '')
    let answer = null
    try {
      answer = rawBody ? JSON.parse(rawBody) : null
    } catch {
      answer = null
    }
    const message = text(answer?.error || answer?.message)
    if (method === 'GET' && (res.status === 404 || (res.status === 400 && /no such file or directory/i.test(message || rawBody)))) return null
    if (!res.ok || !answer || answer.error || answer.ok === false) {
      // 报远端真实说法：状态码 + 原文（不是 JSON 时贴响应体，别笼统写 404）。
      const detail = String(rawBody || message)
      throw new Error(`${path} → HTTP ${res.status}${detail ? ` ${detail}` : '（空响应）'}`)
    }
    return answer
  }
  return { page, call }
}

async function saveLibrarySkill({ page, call }, { name, description, agents, raw, skipped }, listedExisting = false) {
  const filePath = `/api/library/skill?name=${encodeURIComponent(name)}&file=SKILL.md`
  let current = await call(filePath, 'GET')
  const operation = current !== null || listedExisting ? 'overwrite' : 'create'
  const owned = operation === 'create' || (typeof current?.text === 'string' && isSkillUploadedByMe(name, current.text, readState().skillUploads, page))
  if (current === null) {
    await call('/api/library/skills/create', 'POST', { name, description, agents })
    current = await call(filePath, 'GET')
  }
  if (typeof current?.text !== 'string') throw new Error('未取得远端 SKILL.md 正文，已停止保存')
  await call('/api/library/skills/save', 'POST', { name, file: 'SKILL.md', text: raw, was: current.text })
  if (owned) rememberSkillUpload(name, raw, page)
  else forgetSkillUpload(name)
  libraryCache = { key: '', at: 0, files: null }
  return { ok: true, name, description, page, operation, uploaded: ['SKILL.md'], skipped }
}

async function removeUploadedLibrarySkill({ page, call }, name, { keepBackup = true } = {}) {
  if (!SKILL_NAME.test(name)) throw new Error('技能名不合法')
  const record = readState().skillUploads[name]
  if (!record || !page || record.page !== page) throw new Error(`${name} 没有当前资源库的本机上传记录，已停止删除`)
  const current = await call(`/api/library/skill?name=${encodeURIComponent(name)}&file=SKILL.md`, 'GET')
  if (typeof current?.text !== 'string' || skillContentHash(current.text) !== record.hash) {
    throw new Error(`${name} 的远端内容与本机上传记录不一致，可能已被他人修改，已停止删除`)
  }
  await call('/api/library/skills/remove', 'POST', { name, ...(!keepBackup ? { noBackup: true } : {}) })
  forgetSkillUpload(name)
  libraryCache = { key: '', at: 0, files: null }
  return { ok: true, name, keepBackup }
}

/** Remove only a skill installed from the remote library; never call the remote delete API. */
function uninstallPulledSkill(name, skillsDir = SKILLS_DIR) {
  if (!SKILL_NAME.test(name)) throw new Error('技能名不合法')
  const target = join(skillsDir, name)
  const root = lstatSync(skillsDir, { throwIfNoEntry: false })
  const folder = lstatSync(target, { throwIfNoEntry: false })
  const marker = lstatSync(join(target, '.magpie-pulled'), { throwIfNoEntry: false })
  if (!root?.isDirectory() || root.isSymbolicLink() || !folder?.isDirectory() || folder.isSymbolicLink() || !marker?.isFile() || marker.isSymbolicLink()) {
    throw new Error(`${name} 不是普通的资源库下载目录，未删除`)
  }
  rmSync(target, { recursive: true, force: true })
  return { ok: true, name, localOnly: true }
}

// 单项上传和移除互斥，失败也让下一次读取绕过旧缓存。
let libraryWriteBusy = false
async function withLibraryWrite(operation) {
  if (libraryWriteBusy) throw new Error('资源库正在写入，请等待完成')
  libraryWriteBusy = true
  try {
    return await operation()
  } finally {
    libraryCache = { key: '', at: 0, files: null }
    libraryWriteBusy = false
  }
}

/* --------------------------------------------------------------- routes */

function writeJson(res, status, body) {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'referrer-policy': 'no-referrer',
  })
  res.end(payload)
}

async function readJsonBody(req, maxBytes = MAX_JSON_BODY_BYTES) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > maxBytes) throw new Error('请求体超过大小上限')
    chunks.push(chunk)
  }
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('invalid object')
    return parsed
  } catch {
    throw new Error('请求体必须是 JSON 对象')
  }
}

function jsonRoute(pathname, handler) {
  return {
    kind: 'exact',
    path: pathname,
    auth: 'required',
    handler: async (req, res) => {
      try {
        const readOnly = pathname === `${BASE}/state` || pathname === `${BASE}/models` || pathname === `${BASE}/quota` || pathname === `${BASE}/routes`
        if (req.method !== 'POST' && !(readOnly && req.method === 'GET')) throw new Error('此操作需要 POST 请求')
        const body = req.method === 'POST' ? await readJsonBody(req) : undefined
        const result = await handler({ req, body: body || {} })
        writeJson(res, 200, result)
      } catch (error) {
        writeJson(res, 200, { ok: false, error: error instanceof Error ? error.message : String(error) })
      }
    },
  }
}

const BASE = '/api/magpie-connector'

async function health(cfg) {
  const hello = await gatewayJson(cfg, '/api/hello')
  const report = {
    ok: true,
    gateway: typeof hello?.version === 'string' ? hello.version : 'magpie',
    version: '',
    keyName: '',
    full: false,
    limited: false,
    models: 0,
    servers: 0,
  }
  const inParallel = [
    gatewayJson(cfg, '/api/version').then((value) => {
      report.version = text(value?.version)
    }),
    gatewayJson(cfg, '/v1/magpie/limit').then((value) => {
      report.keyName = text(value?.key)
      report.full = value?.full === true
      report.limited = value?.limited === true
    }),
    gatewayText(cfg, '/v1/models?format=text').then((value) => {
      report.models = value.split(/\r?\n/).filter((line) => line.trim()).length
    }),
    gatewayJson(cfg, '/v1/magpie/mcp').then((value) => {
      report.servers = Array.isArray(value?.servers) ? value.servers.length : 0
    }),
  ]
  await Promise.allSettled(inParallel)
  return report
}

/* --------------------------------------------------- quota and routes */

function percent(value) {
  const number = typeof value === 'number' ? value : Number.parseFloat(text(value))
  return Number.isFinite(number) ? Math.round(Math.max(0, Math.min(100, number)) * 10) / 10 : null
}

function round1(value) {
  return Math.round(value * 10) / 10
}

function round2(value) {
  return Math.round((value + Number.EPSILON) * 100) / 100
}

function plain(value) {
  return Number.isInteger(value) ? String(value) : String(Math.round(value * 100) / 100)
}

/** Some credit windows carry no `limit` — only `display: "1585.16 credits"`. */
function parseAmount(display) {
  return balanceParts(display).amount
}

function balanceParts(display) {
  const match = /^([$€£¥￥]?)\s*([+-]?\d[\d,]*(?:\.\d+)?)\s*([^/\d]*)/.exec(text(display).split('/')[0])
  if (!match) return { amount: null, unit: '' }
  const amount = Number(match[2].replace(/,/g, ''))
  return { amount: Number.isFinite(amount) ? amount : null, unit: match[1] || match[3].trim() }
}

function optionalNumber(value) {
  return value === null || value === undefined || value === '' || typeof value === 'boolean' || !Number.isFinite(Number(value)) ? null : Number(value)
}

/**
 * One row per provider, every account of that provider summed together.
 * A window that carries a limit is added up in absolute units, so its percent is
 * total remaining / total limit — never the single tightest account. Windows that
 * only carry a percent (hourly / daily caps) have no amount to add, so they average.
 */
function aggregateQuota(entries, icons = {}) {
  const providers = new Map()
  for (const entry of entries) {
    const id = text(entry?.provider)
    if (!id) continue
    let group = providers.get(id)
    if (!group) {
      group = {
        id,
        name: text(entry?.name) || id,
        kind: text(entry?.kind),
        plans: new Set(),
        accounts: 0,
        windows: new Map(),
        balances: [],
      }
      providers.set(id, group)
    }
    group.accounts += 1
    if (entry?.plan) group.plans.add(text(entry.plan))
    const balance = text(entry?.balance)
    if (balance) group.balances.push(balance)
    for (const window of Array.isArray(entry?.windows) ? entry.windows : []) {
      const remaining = percent(window?.remaining)
      const statedBalance = optionalNumber(window?.balance)
      const statedSpent = optionalNumber(window?.spent)
      const displayParts = balanceParts(window?.display)
      const amount = statedBalance ?? displayParts.amount
      if (remaining === null && amount === null && !text(window?.display)) continue
      const name = text(window?.name) || '额度'
      if (!group.windows.has(name)) group.windows.set(name, [])
      const stated = optionalNumber(window?.limit)
      /* QwenWork states a balance and what it has spent, no ceiling: the two together are the
       * ceiling, which is what makes a percentage — and a percentage is what the card shows. */
      const limit = stated !== null && stated > 0 ? stated : amount !== null && statedSpent !== null && amount + statedSpent > 0 ? round2(amount + statedSpent) : null
      /* When the ceiling came from balance + spent, the window's own percent is a placeholder. */
      const derivedShare = stated === null && limit !== null && amount !== null
      group.windows.get(name).push({
        name,
        remaining: derivedShare ? round1((amount / limit) * 100) : remaining,
        used: derivedShare && statedSpent !== null ? round1((statedSpent / limit) * 100) : percent(window?.used),
        limit,
        unit: text(window?.unit) || displayParts.unit,
        display: text(window?.display),
        amount: limit === null ? amount : null,
        aside: window?.aside === true,
        resetsAt: window?.resetsAt ?? null,
      })
    }
  }
  return [...providers.values()]
    .map((group) => {
      const windows = [...group.windows.values()].map((samples) => {
        const base = samples[0]
        const units = new Set(samples.map((sample) => sample.unit))
        const unit = units.size === 1 ? [...units][0] : ''
        const sized = samples.filter((sample) => sample.limit !== null)
        const credited = samples.filter((sample) => sample.limit === null && typeof sample.amount === 'number')
        let remainingAmount = null
        let usedAmount = null
        let limit = null
        let remaining
        let used
        if (units.size === 1 && sized.length === samples.length && samples.every((sample) => sample.remaining !== null)) {
          limit = sized.reduce((sum, sample) => sum + sample.limit, 0)
          remainingAmount = samples.reduce((sum, sample) => sum + (sample.limit * sample.remaining) / 100, 0)
          usedAmount = samples.reduce((sum, sample) => sum + (sample.limit * (sample.used ?? 100 - sample.remaining)) / 100, 0)
          remaining = limit > 0 ? round1((remainingAmount / limit) * 100) : null
          used = limit > 0 ? round1((usedAmount / limit) * 100) : null
        } else {
          const average = (values) => values.length ? round1(values.reduce((sum, value) => sum + value, 0) / values.length) : null
          remaining = average(samples.map((sample) => sample.remaining).filter(Number.isFinite))
          used = average(samples.map((sample) => sample.used ?? (sample.remaining === null ? null : 100 - sample.remaining)).filter(Number.isFinite))
          /* Credits with no ceiling still add up across accounts — show the total, keep percent as the average. */
          if (units.size === 1 && credited.length === samples.length) remainingAmount = round2(credited.reduce((sum, sample) => sum + sample.amount, 0))
        }
        return {
          name: base.name,
          accounts: samples.length,
          remaining,
          used,
          limit,
          remainingAmount,
          usedAmount,
          unit,
          display: limit !== null ? plain(round2(remainingAmount)) + ' / ' + plain(limit) : typeof remainingAmount === 'number' ? plain(round2(remainingAmount)) + (unit ? ' ' + unit : '') : credited.length === samples.length && units.size > 1 ? samples.map((sample) => sample.display || plain(sample.amount) + (sample.unit ? ' ' + sample.unit : '')).join(' + ') : base.display,
          averaged: limit === null && samples.length > 1,
          aside: samples.every((sample) => sample.aside),
          resetsAt: samples.map((sample) => sample.resetsAt).filter(Boolean).sort()[0] ?? null,
        }
      })
      windows.sort((a, b) => (a.remaining ?? 101) - (b.remaining ?? 101))
      const limiting = windows.find((window) => !window.aside) ?? windows[0] ?? null
      const icon = resolveIcon(icons[group.id], group.id)
      /* A wallet-style account ("OM白嫖日200") has no windows at all: the money sits in the
       * entry-level balance string. Show that as the amount and invent no percentage. */
      if (!limiting && (group.balances.length > 0 || group.kind === 'balance')) {
        const amounts = group.balances.map(balanceParts)
        const units = new Set(amounts.map((part) => part.unit))
        const total = amounts.length === group.accounts && units.size === 1 && amounts.every((part) => typeof part.amount === 'number') ? round2(amounts.reduce((sum, part) => sum + part.amount, 0)) : null
        const unit = units.size === 1 ? [...units][0] : ''
        return {
          id: group.id,
          name: group.name,
          kind: group.kind,
          accounts: group.accounts,
          plans: [...group.plans].filter(Boolean),
          remaining: null,
          used: null,
          limit: null,
          remainingAmount: total,
          usedAmount: null,
          unit,
          display: total === null ? group.balances.join(' + ') || '—' : /^[\$€£¥￥]$/.test(unit) ? unit + plain(total) : plain(total) + (unit ? ' ' + unit : ''),
          balanceOnly: true,
          limiting: null,
          resetsAt: null,
          icon,
          windows: [],
        }
      }
      return {
        id: group.id,
        name: group.name,
        kind: group.kind,
        accounts: group.accounts,
        plans: [...group.plans].filter(Boolean),
        remaining: limiting ? limiting.remaining : null,
        used: limiting ? limiting.used : null,
        limit: limiting ? limiting.limit : null,
        remainingAmount: limiting ? limiting.remainingAmount : null,
        usedAmount: limiting ? limiting.usedAmount : null,
        unit: limiting ? limiting.unit : '',
        display: limiting ? limiting.display : '',
        limiting: limiting ? limiting.name : null,
        resetsAt: limiting ? limiting.resetsAt : null,
        icon,
        windows,
      }
    })
    .sort((a, b) => (a.remaining ?? 101) - (b.remaining ?? 101))
}

function routeKindOf(id) {
  if (id.startsWith('group/')) return 'group'
  if (id.startsWith('auto/')) return 'auto'
  if (id.startsWith('agent-router/')) return 'agent'
  return 'direct'
}

const ROUTE_LABELS = {
  group: '自定义路由组',
  agent: '自动选路',
  auto: '自动发现组',
  direct: '直连上游',
}

/** magpie publishes no group-membership endpoint, so the mapping is id prefix → upstream. */
function groupRoutes(models) {
  const buckets = new Map()
  for (const model of models) {
    const id = text(model?.id)
    if (!id) continue
    const kind = routeKindOf(id)
    if (!buckets.has(kind)) buckets.set(kind, [])
    buckets.get(kind).push({
      id,
      displayName: text(model.display_name) || id,
      owner: text(model.owned_by),
      context: Number(model.context_window || model.context_length) || null,
      tools: model.tool_call === true,
      reasoning: model.reasoning === true,
    })
  }
  return ['group', 'agent', 'auto', 'direct']
    .filter((kind) => buckets.has(kind))
    .map((kind) => ({ kind, label: ROUTE_LABELS[kind], models: buckets.get(kind) }))
}

/* ------------------------------------------- model catalog → chat models */

const PROVIDER_ROW = 'llm-pi-ai'
const EFFORT_LEVELS = new Set(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'])
/** 供应商名会写成 providers 的键，也会显示在模型选择器里。 */
const PROVIDER_NAME = /^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,63}$/u
/* 插件自带的固定供应商：chat 默认模型（agent-default-model）指向它。 */
const FIXED_PROVIDER = 'magpie'
/* Object.prototype 上的名字：providers 是普通对象，用它们当键会盖掉原型属性。 */
const RESERVED_NAMES = new Set(Object.getOwnPropertyNames(Object.prototype))

/** The bot's own llm provider row, merged from what the profile sets and what was saved. */
function providerRow(ctx) {
  const editor = ctx.get('configEditor')
  const row = editor
    .configuration()
    .find((item) => item.entry?.patchId === PROVIDER_ROW || item.entry?.id === `include:${PROVIDER_ROW}`)
  if (!row) return { editor, row: null, merged: {}, providers: {} }
  const merged = { ...(row.inherited || {}), ...(row.override || {}) }
  const providers = merged.providers && typeof merged.providers === 'object' ? merged.providers : {}
  return { editor, row, merged, providers }
}

function modelsOf(provider) {
  return Array.isArray(provider?.models) ? provider.models : []
}

/** What the named provider looks like right now — nothing is created by asking. */
function providerSummary(ctx, rawName) {
  const name = text(rawName)
  const { providers } = providerRow(ctx)
  const names = Object.keys(providers)
  if (!name) return { name: '', exists: false, names, models: 0, displayName: '', baseURL: '', apiKeyEnv: '' }
  const provider = Object.hasOwn(providers, name) && typeof providers[name] === 'object' ? providers[name] : null
  return {
    name,
    exists: Boolean(provider),
    names,
    models: provider ? modelsOf(provider).length : 0,
    ids: modelsOf(provider).map((model) => text(model?.id)).filter(Boolean),
    displayName: text(provider?.displayName) || name,
    baseURL: text(provider?.baseURL),
    apiKeyEnv: text(provider?.apiKeyEnv),
  }
}

/** magpie model → the shape the pi-ai provider wants for one picker entry. */
function toProviderModel(model) {
  const id = text(model?.id)
  const out = { id }
  const display = text(model?.display_name)
  if (display && display !== id) out.name = display
  const context = Number(model?.context_window || model?.context_length) || 0
  if (context > 0) out.contextWindow = context
  const maxTokens = Number(model?.max_output_tokens) || 0
  if (maxTokens > 0) out.maxTokens = maxTokens
  const input = Array.isArray(model?.modalities?.input)
    ? model.modalities.input.filter((kind) => kind === 'text' || kind === 'image')
    : []
  if (input.length) out.input = input
  const levels = Array.isArray(model?.reasoning_levels)
    ? model.reasoning_levels.map((level) => text(level)).filter((level) => EFFORT_LEVELS.has(level))
    : []
  // 只有 off 一档会被校验拒绝（offers no level beyond "off"），那就干脆不声明。
  if (levels.some((level) => level !== 'off')) {
    out.reasoningEfforts = Object.fromEntries(levels.map((level) => [level, level]))
  }
  return out
}

/** One row per model: what the gateway advertises, plus whether chat already has it. */
function catalogRows(models, injected) {
  return models
    .map((model) => {
      const id = text(model?.id)
      if (!id) return null
      return {
        id,
        displayName: text(model?.display_name) || id,
        owner: text(model?.owned_by),
        route: routeKindOf(id),
        context: Number(model?.context_window || model?.context_length) || null,
        maxTokens: Number(model?.max_output_tokens) || null,
        input: Array.isArray(model?.modalities?.input) ? model.modalities.input : [],
        tools: model?.tool_call === true,
        reasoning: model?.reasoning === true,
        levels: Array.isArray(model?.reasoning_levels) ? model.reasoning_levels.map((level) => text(level)).filter(Boolean) : [],
        injected: injected.has(id),
      }
    })
    .filter(Boolean)
}

/** 网关当前公布的模型，按 id 索引。 */
async function advertisedModels() {
  const catalog = await gatewayJson(config(), '/v1/models')
  const rows = Array.isArray(catalog?.data) ? catalog.data : []
  const map = new Map()
  for (const model of rows) {
    const id = text(model?.id)
    if (id) map.set(id, model)
  }
  return map
}

/**
 * 把选中的模型写进 providers[<name>]。不存在就新建一个指向本网关的供应商；
 * 已存在就只往它的模型列表后面追加，其余字段一律不动。固定的 magpie 供应商不受影响。
 */
async function injectModels(ctx, wanted, rawName, replace = false) {
  const name = text(rawName)
  if (!name) throw new Error('先填供应商名称，再点注入；模型会出现在「设置 → 模型 → 这个名字」里')
  if (!PROVIDER_NAME.test(name)) throw new Error('供应商名称只能用文字、数字、空格和 . _ -，最多 64 个字')
  /* 固定供应商撑着聊天默认模型，写进去会把人家的默认模型搞坏。 */
  if (name === FIXED_PROVIDER) throw new Error(`「${FIXED_PROVIDER}」是插件自带的固定供应商，聊天默认模型还在用它；换一个名字再注入`)
  /* providers 是普通对象：constructor / toString 这种名字会把原型属性盖掉。 */
  if (RESERVED_NAMES.has(name)) throw new Error('这个名称和对象的内部属性重名，换一个')
  const { editor, row } = providerRow(ctx)
  if (!row) throw new Error('没找到模型供应商的配置行（llm-pi-ai）')
  const epoch = connectionEpoch
  const advertised = await advertisedModels()
  if (epoch !== connectionEpoch) throw new Error('连接已变化，请刷新目录后重试')
  if (replace) {
    const missing = wanted.filter((id) => !advertised.has(id))
    if (missing.length) throw new Error(`网关目录已变化，配置保持原样：${missing.join('、')}`)
  }
  const base = `${config().baseUrl}/v1`
  const added = []
  const removed = []
  const missing = []
  let created = false
  let total = 0
  await editor.edit(row.entry, (current, inherited) => {
    const next = { ...(inherited || {}), ...(current || {}) }
    const providers = next.providers && typeof next.providers === 'object' ? { ...next.providers } : {}
    const previous = Object.hasOwn(providers, name) && typeof providers[name] === 'object' ? providers[name] : null
    created = previous === null
    const models = modelsOf(previous)
    /* replace=true 是「一键更新」：以网关当前目录为准整份重建，
       先记下要移除的旧条目，再把列表清空重写——一次 editor.edit 内完成，原子生效。 */
    const list = replace ? [] : [...models]
    const have = new Set(list.map((model) => text(model?.id)))
    removed.length = 0
    if (replace) for (const model of models) removed.push(text(model?.id))
    added.length = 0
    missing.length = 0
    for (const id of wanted) {
      if (have.has(id)) continue
      const model = advertised.get(id)
      if (!model) {
        missing.push(id)
        continue
      }
      list.push(toProviderModel(model))
      have.add(id)
      added.push(id)
    }
    total = list.length
    if (added.length === 0) return current || {}
    const provider = { ...(previous || {}) }
    if (!text(provider.displayName)) provider.displayName = name
    if (!text(provider.api)) provider.api = 'openai-completions'
    if (!text(provider.baseURL)) provider.baseURL = base
    if (!text(provider.apiKeyEnv)) provider.apiKeyEnv = CREDENTIAL
    // 新建的供应商照抄本网关能用的 compat（从 magpie 那行读，只读不写）。
    if (provider.compat === undefined) {
      const known = Object.hasOwn(providers, 'magpie') && typeof providers.magpie === 'object' ? providers.magpie.compat : null
      if (known && typeof known === 'object') provider.compat = { ...known }
    }
    provider.models = list
    providers[name] = provider
    return { ...next, providers }
  })
  return { provider: name, created, added, removed, missing, total }
}

/** 从某个供应商里拿掉模型；清空时需要 dropProvider，否则整行删不掉。 */
async function removeModels(ctx, rawName, ids, drop) {
  const name = text(rawName)
  if (!name) throw new Error('没有指定供应商')
  if (name === FIXED_PROVIDER) throw new Error('固定供应商 magpie 的模型受保护')
  if (!ids.length) throw new Error('没有指定要移除的模型')
  const { editor, row } = providerRow(ctx)
  if (!row) throw new Error('没找到模型供应商的配置行（llm-pi-ai）')
  const removed = []
  let dropped = false
  await editor.edit(row.entry, (current, inherited) => {
    const next = { ...(inherited || {}), ...(current || {}) }
    const providers = next.providers && typeof next.providers === 'object' ? { ...next.providers } : {}
    if (!Object.hasOwn(providers, name) || typeof providers[name] !== 'object') {
      throw new Error(`供应商「${name}」不存在`)
    }
    const provider = { ...providers[name] }
    const models = modelsOf(provider)
    const gone = new Set(ids)
    const list = models.filter((model) => !gone.has(text(model?.id)))
    removed.length = 0
    for (const model of models) {
      const id = text(model?.id)
      if (gone.has(id)) removed.push(id)
    }
    if (removed.length === 0) return current || {}
    if (list.length === 0) {
      if (!drop) throw new Error(`「${name}」只剩这些模型了；清空请到「设置 → 模型」里删掉这个供应商`)
      delete providers[name]
      dropped = true
      return { ...next, providers }
    }
    provider.models = list
    providers[name] = provider
    return { ...next, providers }
  })
  return { provider: name, removed, dropped }
}

async function syncInjectedModels(ctx, name) {
  if (!name || name === FIXED_PROVIDER) return { skipped: true }
  const models = await advertisedModels()
  /* A transient empty catalogue must never erase a working provider. */
  if (!models.size) return { skipped: true, reason: 'empty-catalog' }
  const current = providerSummary(ctx, name).ids || []
  const result = await injectModels(ctx, [...models.keys()], name, true)
  const state = readState()
  const defaultRow = providerRow(ctx).editor.configuration().find((item) =>
    item.entry?.patchId === 'agent-default-model' || item.entry?.id === 'agent-default-model' || item.entry?.id === 'include:agent-default-model',
  )
  const currentModel = defaultRow?.override?.model || defaultRow?.inherited?.model || defaultRow?.override?.value || defaultRow?.inherited?.value || ''
  const currentId = typeof currentModel === 'string' ? currentModel.split('/').pop() : ''
  if (state.defaultModel && models.has(state.defaultModel) && currentId && currentId !== state.defaultModel && !models.has(currentId) && defaultRow) {
    await providerRow(ctx).editor.edit(defaultRow.entry, (current, inherited) => ({ ...(inherited || {}), ...(current || {}), model: `${name}/${state.defaultModel}` }))
  }
  return { ...result, previous: current }
}


function routes(ctx, modelRefreshChanged = () => {}) {
  return [
    jsonRoute(`${BASE}/state`, async () => {
      const cfg = config()
      const state = {
        ok: true,
        configured: Boolean(cfg.baseUrl && cfg.key),
        baseUrl: cfg.baseUrl,
        hubAgent: HUB_AGENT,
        keyPreview: maskKey(cfg.key),
        keyFromEnv: cfg.keyFromEnv,
        webPort: cfg.webPort,
        webPage: cfg.webPage,
        webKeyPreview: maskKey(cfg.webKey),
        hasWebKey: Boolean(cfg.webKey),
        showQuota: cfg.showQuota,
        quotaMode: cfg.quotaMode,
        providerName: cfg.providerName,
        modelRefresh: cfg.modelRefresh,
        defaultModel: cfg.defaultModel,
        quotaRefresh: cfg.quotaRefresh,
        memoryDigest: cfg.memoryDigest,
        skillsDir: SKILLS_DIR,
        hub: ctx.mcpManager.list().find((server) => server.name === 'magpie') ?? null,
      }
      if (!state.configured) return { ...state, health: null }
      try {
        return { ...state, health: await health(cfg) }
      } catch (error) {
        return { ...state, health: { ok: false, error: error instanceof Error ? error.message : String(error) } }
      }
    }),

    jsonRoute(`${BASE}/connect`, ({ body }) => withConnectionWrite(async () => {
      if (body.key !== undefined && body.key !== null && typeof body.key !== 'string') throw new Error('网关密钥必须是文本')
      if (body.webKey !== undefined && body.webKey !== null && typeof body.webKey !== 'string') throw new Error('Web 密钥必须是文本')
      if (body.webPort !== undefined && body.webPort !== null && body.webPort !== '') {
        const port = Number(body.webPort)
        if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('管理端口要是 1–65535 的整数')
      }
      const previous = readState()
      const webPort = body.webPort === undefined || body.webPort === null || body.webPort === '' ? previous.webPort : readWebPort(body.webPort)
      const next = {
        ...previous,
        baseUrl: normalizeBase(body.baseUrl || previous.baseUrl),
        // 留空就沿用已存的密钥：输入框清空不等于删密钥。
        key: text(body.key) || storedKey || text(process.env.MAGPIE_API_KEY),
        webPort,
        disconnected: false,
      }
      if (!next.baseUrl) throw new Error('请填写网关地址，例如 http://magpie.local:3425')
      const probe = { baseUrl: next.baseUrl, key: next.key || text(process.env.MAGPIE_API_KEY) }
      const report = await health(probe)
      await ctx.credentials.set(CREDENTIAL, probe.key)
      storedKey = probe.key
      /* Web 密钥同样留空即沿用；两把密钥各存各的凭据。 */
      const webKey = text(body.webKey) || storedWebKey
      if (webKey) {
        await ctx.credentials.set(WEB_CREDENTIAL, webKey)
        storedWebKey = webKey
      }
      // Health/credentials yield to UI and library writes; only commit connection
      // fields into the latest state, not the pre-probe snapshot.
      writeState({ ...readState(), baseUrl: next.baseUrl, webPort: next.webPort, disconnected: false })
      changed()
      const cfg = config()
      /* 保存即自动取一次图标；取不到就安静降级，不拦连接。 */
      const icons = await autoPullIcons(cfg, true)
      return { ok: true, baseUrl: next.baseUrl, webPort: next.webPort, webPage: cfg.webPage, hubAgent: HUB_AGENT, keyPreview: maskKey(cfg.key), webKeyPreview: maskKey(storedWebKey), icons, health: report }
    })),

    jsonRoute(`${BASE}/disconnect`, () => withConnectionWrite(async () => {
      const previous = readState()
      writeState({ ...previous, disconnected: true })
      sessions.clear()
      memorySessions.clear()
      digestCache.text = ''
      changed()
      return { ok: true }
    })),

    jsonRoute(`${BASE}/ui`, async ({ body }) => {
      const previous = readState()
      const next = { ...previous }
      if (typeof body.showQuota === 'boolean') next.showQuota = body.showQuota
      if (body.quotaMode === 'used' || body.quotaMode === 'remaining') next.quotaMode = body.quotaMode
      if (typeof body.providerName === 'string') {
        const wanted = text(body.providerName)
        /* 这个名字会当侧边栏标题、也会当注入时的默认供应商名，所以按同一套规则收。 */
        if (wanted && !PROVIDER_NAME.test(wanted)) throw new Error('供应商名称只能用文字、数字、空格和 . _ -，最多 64 个字')
        next.providerName = wanted
      }
      if (body.quotaRefresh && typeof body.quotaRefresh === 'object') {
        next.quotaRefresh = readRefresh({ ...previous.quotaRefresh, ...body.quotaRefresh })
      }
      if (typeof body.memoryDigest === 'boolean') next.memoryDigest = body.memoryDigest
      if (body.modelRefresh && typeof body.modelRefresh === 'object') next.modelRefresh = readModelRefresh({ ...previous.modelRefresh, ...body.modelRefresh })
      if (typeof body.defaultModel === 'string') next.defaultModel = text(body.defaultModel).slice(0, 200)
      writeState(next)
      if (body.quotaRefresh && typeof body.quotaRefresh === 'object') quotaChanged()
      if (next.providerName !== previous.providerName) modelRefreshChanged()
      if (typeof body.memoryDigest === 'boolean') {
        digestEpoch += 1
        /* Persist first: refresh reads the new switch, not the previous value. */
        if (body.memoryDigest) refreshMemoryDigest(true).catch(() => {})
        else digestCache.text = ''
      }
      if (body.modelRefresh && typeof body.modelRefresh === 'object') modelRefreshChanged()
      return { ok: true, showQuota: next.showQuota, quotaMode: next.quotaMode, providerName: next.providerName ?? '', modelRefresh: next.modelRefresh, defaultModel: next.defaultModel, quotaRefresh: next.quotaRefresh, memoryDigest: next.memoryDigest !== false }
    }),

    /* magpie 的记忆服务：四个工具原样转发，前端只负责排版。 */
    jsonRoute(`${BASE}/memory`, async ({ body }) => {
      const cfg = config()
      const action = text(body.action) || 'search'
      if (action === 'search') {
        const args = { limit: Math.min(50, Math.max(1, Math.round(Number(body.limit) || 20))) }
        for (const key of ['query', 'kind', 'project']) if (text(body[key])) args[key] = text(body[key])
        if (body.scope === 'project' || body.scope === 'global' || body.scope === 'all') args.scope = body.scope
        const out = await memoryTool(cfg, 'memory_search', args)
        return { ok: true, text: out.text, rows: memoryRows(out.text, args.limit) }
      }
      if (action === 'save') {
        const note = text(body.text)
        if (!note) throw new Error('记忆内容不能为空')
        const args = { text: note }
        for (const key of ['kind', 'scope', 'why', 'project', 'id']) if (text(body[key])) args[key] = text(body[key])
        const tags = Array.isArray(body.tags) ? body.tags.map(text).filter(Boolean) : []
        if (tags.length) args.tags = tags
        const out = await memoryTool(cfg, 'memory_save', args)
        /* 刚记下的东西下一轮就该在提示词里。 */
        refreshMemoryDigest(true).catch(() => {})
        return { ok: true, text: out.text }
      }
      if (action === 'forget') {
        const id = text(body.id)
        if (!/^m_[0-9a-z]+$/i.test(id)) throw new Error('记忆 id 不合法')
        const out = await memoryTool(cfg, 'memory_forget', { id })
        refreshMemoryDigest(true).catch(() => {})
        return { ok: true, text: out.text }
      }
      if (action === 'context') {
        const out = await memoryTool(cfg, 'memory_context', {})
        return { ok: true, text: out.text }
      }
      if (action === 'digest') {
        const cache = await refreshMemoryDigest(true)
        return { ok: true, text: cache.text, error: cache.error, enabled: cfg.memoryDigest }
      }
      throw new Error(`未知的记忆动作：${action}`)
    }),

    jsonRoute(`${BASE}/models`, async ({ req, body }) => {
      const cfg = config()
      let name = text(body.provider)
      if (!name) {
        try {
          name = text(new URL(req?.url || '/', 'http://localhost').searchParams.get('provider'))
        } catch {
          name = ''
        }
      }
      /* 目录缓存读：打开模型页立刻有内容，5 分钟内不重复问网关；「刷新」传 refresh:true 才真去取。
       * 取失败时保留上次的目录并带上错误，不清空页面。 */
      const fresh = body.refresh === true
      let fetched = false
      if (fresh || modelsCache.at === 0 || Date.now() - modelsCache.at > MODELS_TTL_MS) {
        const epoch = connectionEpoch
        try {
          const rows = [...(await advertisedModels()).values()]
          fetched = true
          if (epoch === connectionEpoch) modelsCache = { at: Date.now(), rows, error: '' }
        } catch (error) {
          if (epoch === connectionEpoch) modelsCache.error = error instanceof Error ? error.message : String(error)
          if (modelsCache.at === 0) throw error
        }
      }
      const models = modelsCache.rows
      const { providers } = providerRow(ctx)
      const picked = name && Object.hasOwn(providers, name) && typeof providers[name] === 'object' ? providers[name] : null
      const injected = new Set(modelsOf(picked).map((model) => text(model?.id)))
      return {
        ok: true,
        models: catalogRows(models, injected),
        groups: groupRoutes(models),
        target: providerSummary(ctx, name),
        gateway: { baseURL: `${cfg.baseUrl}/v1` },
        modelRefresh: cfg.modelRefresh,
        defaultModel: cfg.defaultModel,
        fetchedAt: modelsCache.at,
        cached: !fetched,
        error: modelsCache.error,
      }
    }),

    jsonRoute(`${BASE}/models/inject`, async ({ body }) => {
      const wanted = Array.isArray(body.ids)
        ? body.ids.map((id) => text(id)).filter(Boolean)
        : text(body.id)
          ? [text(body.id)]
          : []
      if (wanted.length === 0) throw new Error('没有指定要注入的模型')
      const result = await injectModels(ctx, wanted, body.provider, body.replace === true)
      const { providers } = providerRow(ctx)
      const picked = Object.hasOwn(providers, result.provider) ? providers[result.provider] : null
      return {
        ok: true,
        ...result,
        target: providerSummary(ctx, result.provider),
        injected: modelsOf(picked).map((model) => text(model?.id)),
      }
    }),

    jsonRoute(`${BASE}/models/remove`, async ({ body }) => {
      const ids = Array.isArray(body.ids) ? body.ids.map((id) => text(id)).filter(Boolean) : []
      const result = await removeModels(ctx, body.provider, ids, body.dropProvider === true)
      return { ok: true, ...result, target: providerSummary(ctx, result.provider) }
    }),

    jsonRoute(`${BASE}/icons/pull`, async ({ body }) => {
      const cfg = config()
      if (!cfg.baseUrl) throw new Error('还没配置 magpie 网关地址')
      /* 面板不再单独问：用「连接」页存下的 Web 密钥；沿用旧调用时仍接受 body.webKey。 */
      const webKey = text(body?.webKey) || storedWebKey
      if (!webKey) throw new Error('先到「连接」页填 magpie Web UI 密钥（启动日志里 k= 后面那串，或 docker 的 MAGPIE_WEB_KEY）')
      return { ok: true, ...(await pullIcons(cfg, webKey, body?.webUrl || cfg.webPage)) }
    }),

    jsonRoute(`${BASE}/quota`, async ({ body }) => {
      const cfg = config()
      if (body?.fresh === true || quotaCache.at === 0) await refreshQuota()
      return {
        ok: true,
        accounts: quotaCache.accounts,
        quotaMode: cfg.quotaMode,
        providers: quotaCache.providers,
        fetchedAt: quotaCache.at,
        refresh: cfg.quotaRefresh,
      }
    }),

    /* Provider icons ship with the plugin (magpie's own set under internal/gui/assets/icons).
     * Same-origin so the browser paints them without any upstream request. */
    {
      kind: 'exact',
      path: `${BASE}/icon`,
      auth: 'required',
      handler: async (req, res) => {
        const target = iconTarget(new URL(req.url || '/', 'http://localhost').searchParams.get('name'))
        if (!target) {
          writeJson(res, 404, { ok: false, error: '图标名不合法' })
          return
        }
        const types = { svg: 'image/svg+xml', png: 'image/png', webp: 'image/webp', jpg: 'image/jpeg', jpeg: 'image/jpeg' }
        /* no-cache: an icon can be dropped in from the settings page at any time. */
        const ext = iconExtension(target)
        if (ext) {
          try {
            const bytes = readFileSync(iconPath(target.key, ext))
            res.writeHead(200, {
              'content-type': `${types[ext]}; charset=utf-8`,
              'cache-control': 'no-cache',
              'referrer-policy': 'no-referrer',
            })
            res.end(bytes)
            return
          } catch {}
        }
        writeJson(res, 404, { ok: false, error: '没有这个图标' })
      },
    },

    /* An icon only magpie has (`file:<hash>`) is put here by hand, once, into this plugin's icons/:
     * `file:<provider id>.png` and the card picks it up (see resolveIcon). Nothing to configure. */
    jsonRoute(`${BASE}/routes`, async () => {
      const answer = await gatewayJson(config(), '/v1/models')
      const models = Array.isArray(answer?.data) ? answer.data : []
      return { ok: true, groups: groupRoutes(models) }
    }),

    jsonRoute(`${BASE}/hub`, async ({ body }) => {
      const cfg = config()
      if (body.action === 'servers') {
        const answer = await gatewayJson(cfg, '/v1/magpie/mcp')
        const servers = Array.isArray(answer?.servers) ? answer.servers : []
        return {
          ok: true,
          servers: servers.map((server) => ({
            name: text(server?.name),
            title: text(server?.title) || text(server?.name),
            path: text(server?.path),
          })),
          signedIn: Array.isArray(answer?.signedIn) ? answer.signedIn : [],
        }
      }
      if (body.action === 'tools') {
        const result = await hubRpc(cfg, 'tools/list', {})
        const tools = Array.isArray(result?.tools) ? result.tools : []
        return {
          ok: true,
          tools: tools.map((tool) => ({
            name: text(tool?.name),
            description: text(tool?.description).slice(0, 400),
            schema: tool?.inputSchema ?? null,
          })),
        }
      }
      if (body.action === 'call') {
        const toolName = text(body.tool)
        if (!toolName) throw new Error('缺少 tool 名称')
        const args = typeof body.arguments === 'string'
          ? (text(body.arguments) ? JSON.parse(body.arguments) : {})
          : (body.arguments || {})
        return { ok: true, ...(await hubTool(cfg, toolName, args)) }
      }
      throw new Error(`未知的 hub 动作：${String(body.action)}`)
    }),

    jsonRoute(`${BASE}/artifacts`, async ({ body }) => {
      const cfg = config()
      const action = text(body.action) || 'list'
      if (action === 'list') {
        return {
          ok: true,
          ...(await artifactTool(cfg, 'magpie-artifacts__list_artifacts', {
            limit: Number(body.limit) || 25,
            ...(text(body.query) ? { query: text(body.query) } : {}),
          })),
        }
      }
      if (action === 'read') {
        if (!text(body.id)) throw new Error('缺少 artifact id')
        return {
          ok: true,
          ...(await artifactTool(cfg, 'magpie-artifacts__read_artifact', {
            id: text(body.id),
            ...(body.version ? { version: Number(body.version) } : {}),
            ...(text(body.path) ? { path: text(body.path) } : {}),
          })),
        }
      }
      if (action === 'publish') {
        if (!text(body.html) && !text(body.file_path)) throw new Error('页面内容为空')
        return {
          ok: true,
          ...(await artifactTool(cfg, 'magpie-artifacts__publish_artifact', {
            ...(text(body.html) ? { html: body.html } : {}),
            ...(text(body.file_path) ? { file_path: text(body.file_path) } : {}),
            ...(text(body.title) ? { title: text(body.title) } : {}),
            ...(text(body.description) ? { description: text(body.description) } : {}),
            ...(text(body.label) ? { label: text(body.label) } : {}),
            ...(text(body.id) ? { id: text(body.id) } : {}),
          })),
        }
      }
      if (action === 'open') {
        const id = text(body.id)
        if (!id) throw new Error('缺少 artifact id')
        /* open_artifact 打开的是 magpie 那台电脑的浏览器：远端调用者只会拿到一句
         * "magpie runs on another computer"。所以「打开」由本机做——给浏览器一个
         * 真能到页面的地址，同时把它作为可复制地址返回。 */
        const url = `${cfg.baseUrl}/a/${encodeURIComponent(id)}/`
        return { ok: true, url, address: url }
      }
      if (action === 'delete') {
        if (!text(body.id)) throw new Error('缺少 artifact id')
        return {
          ok: true,
          ...(await artifactTool(cfg, 'magpie-artifacts__delete_artifact', { id: text(body.id) })),
        }
      }
      throw new Error(`未知的 artifact 动作：${action}`)
    }),

    jsonRoute(`${BASE}/skills`, async ({ body }) => {
      const cfg = config()
      const action = text(body.action) || 'list'
      /* 只在依赖远端清单的动作读取 tar.gz；上传也需要新清单判断同名。 */
      let lib = null
      const load = async () => {
        if (!lib) {
          const files = await libraryFiles(cfg, action === 'list' && body.fresh === true)
          lib = { files, names: readLibrary(files) }
        }
        return lib
      }
      const installed = (skill) => existsSync(join(SKILLS_DIR, skill, '.magpie-pulled'))
      if (action === 'locals') return { ok: true, skillsDir: SKILLS_DIR, local: localSkills() }
      if (action === 'list') {
        const { files, names } = await load()
        const locals = localSkills()
        const uploads = readState().skillUploads
        return {
          ok: true,
          skillsDir: SKILLS_DIR,
          skills: names.map((skill) => ({
            name: skill,
            installed: installed(skill),
            uploadedByMe: isSkillUploadedByMe(skill, files.get(`${skill}/SKILL.md`), uploads, cfg.webPage),
            uploadedAt: uploads[skill]?.page === cfg.webPage ? uploads[skill].uploadedAt : null,
            files: [...files.keys()].filter((path) => path.startsWith(`${skill}/`)).length,
          })),
          local: locals,
        }
      }
      if (action === 'read') {
        const skill = text(body.name)
        if (!SKILL_NAME.test(skill)) throw new Error('技能名不合法')
        const { files } = await load()
        const body_ = files.get(`${skill}/SKILL.md`)
        if (!body_) throw new Error(`资源库里没有 ${skill}`)
        return { ok: true, name: skill, text: body_.toString('utf8') }
      }
      if (action === 'install') {
        const skill = text(body.name)
        if (!SKILL_NAME.test(skill)) throw new Error('技能名不合法')
        const { files } = await load()
        return installSkill(cfg, files, skill)
      }
      if (action === 'uninstall' || action === 'remove') {
        const skill = text(body.name)
        if (body.confirm !== true) throw new Error('从本机移除技能需要显式确认')
        return uninstallPulledSkill(skill)
      }
      if (action === 'sync') {
        const { files, names } = await load()
        const results = []
        for (const skill of names) {
          try {
            const answer = installSkill(cfg, files, skill)
            results.push({
              name: skill,
              state: 'downloaded',
              detail: `${answer.written} 个文件${answer.backup ? `，旧的备份到 ${answer.backup}` : ''}`,
            })
          } catch (error) {
            results.push({ name: skill, state: 'skipped', detail: error instanceof Error ? error.message : String(error) })
          }
        }
        return { ok: true, results }
      }
      if (action === 'push') {
        const webKey = text(body.webKey) || storedWebKey
        if (!webKey) throw new Error('先到「连接」页填 magpie Web UI 密钥（/config 页登录用的 k= 后面那串，或 docker 里的 MAGPIE_WEB_KEY）')
        const dir = text(body.dir) || (text(body.name) ? join(SKILLS_DIR, text(body.name)) : '')
        if (!dir) throw new Error('缺少本地技能文件夹路径')
        return withLibraryWrite(() => pushSkillToLibrary(cfg, webKey, body.webUrl || cfg.webPage, dir, {
          name: text(body.name),
          description: text(body.description),
          agents: Array.isArray(body.agents) ? body.agents : [],
        }))
      }
      if (action === 'remove-remote') {
        if (body.confirm !== true) throw new Error('从资源库删除技能需要显式确认')
        const webKey = text(body.webKey) || storedWebKey
        if (!webKey) throw new Error('先到「连接」页配置 Magpie Web 密钥')
        const session = await librarySession(cfg, webKey, body.webUrl || cfg.webPage)
        return withLibraryWrite(() => removeUploadedLibrarySkill(session, text(body.name), { keepBackup: body.keepBackup !== false }))
      }
      throw new Error(`未知的技能动作：${action}`)
    }),
  ]
}

/* ------------------------------------------------------------ commands */

/**
 * 三个斜杠命令。命令结果只回给对话框，不进模型上下文——那是宿主
 * `/compact` 一类命令的语义，也是这里想要的：状态是给人看的。
 */
function commandText(kind, value) {
  return kind === 'error' ? { kind: 'error', text: value } : { kind: 'success', text: value }
}

function failureText(error) {
  return error instanceof Error ? error.message : String(error)
}

const USAGE_LABELS = [
  ['calls', '调用'],
  ['errors', '错误'],
  ['input', '输入 token'],
  ['output', '输出 token'],
  ['cache_read', '缓存命中'],
  ['reasoning', '推理 token'],
  ['cost', '成本'],
  ['credits', '额度'],
]

function usageNumber(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return ''
  if (Number.isInteger(value)) return value.toLocaleString('en-US')
  return value.toFixed(value < 10 ? 3 : 1)
}

/** Usage answers differ by release; show the totals when they look like totals, else the payload. */
function usageSummary(value, period) {
  const head = `magpie 用量（${period}）`
  const body = value && typeof value === 'object' ? (value.total ?? value.totals ?? value.summary ?? value) : null
  if (body && typeof body === 'object' && !Array.isArray(body)) {
    const known = USAGE_LABELS.filter(([key]) => key in body).map(([key, label]) => `  ${label}: ${usageNumber(body[key]) || text(body[key])}`)
    if (known.length) {
      const since = text(value.since)
      return [head + (since ? ` · 从 ${since}` : ''), ...known].join('\n')
    }
    const rows = Object.entries(body)
      .filter(([, row]) => typeof row === 'number' || typeof row === 'string')
      .slice(0, 8)
      .map(([key, row]) => `  ${key}: ${row}`)
    if (rows.length) return [head, ...rows].join('\n')
  }
  let raw = ''
  try {
    raw = JSON.stringify(value)
  } catch {
    raw = ''
  }
  return [head, raw ? raw.slice(0, 1200) : '（网关没有返回内容）'].join('\n')
}

/** Register `/magpie`, `/magpie-memory` and `/magpie-usage`; disposal follows the plugin's scope. */
function registerCommands(ctx) {
  const disposers = []
  disposers.push(ctx.commands.register({
    definitionId: 'dsh-magpie-connector/status',
    name: 'magpie',
    description: 'magpie 网关状态：版本、密钥、模型数、Library 服务器数',
    handler: async () => {
      const cfg = config()
      if (!cfg.baseUrl) return commandText('error', '还没连接 magpie 网关：到「设置 → Magpie连接器 → 连接」填地址和密钥。')
      try {
        const report = await health(cfg)
        const cached = digestCache.text ? digestCache.text.split(/\r?\n/).filter(Boolean).length : 0
        return commandText(
          'success',
          [
            `magpie 网关 ${cfg.baseUrl}`,
            `版本 ${report.version || report.gateway || '未知'} · 密钥 ${report.keyName || '（未命名）'}${report.limited ? ' · 有额度限制' : ''}`,
            `模型 ${report.models} 个 · Library MCP 服务器 ${report.servers} 个`,
            `记忆摘要 ${cfg.memoryDigest ? '开着' : '关着'}${cached ? `（提示词里 ${cached} 条）` : '（还没有内容）'}`,
          ].join('\n'),
        )
      } catch (error) {
        return commandText('error', `连不上 magpie：${failureText(error)}`)
      }
    },
  }))

  disposers.push(ctx.commands.register({
    definitionId: 'dsh-magpie-connector/memory',
    name: 'magpie-memory',
    description: '搜 magpie 记忆；不带参数就列最近的',
    input: { hint: '查询词，可留空' },
    handler: async (invocation) => {
      const cfg = config()
      if (!cfg.baseUrl) return commandText('error', '还没连接 magpie 网关。')
      const query = text(invocation?.rawInput)
      try {
        const out = await memoryTool(cfg, 'memory_search', query ? { query, limit: 10 } : { limit: 10 })
        const body = text(out.text)
          .split(/\r?\n/)
          .filter((line) => line && !line.startsWith('(looked in:'))
          .join('\n')
        return commandText('success', body || '还没有记下任何东西。')
      } catch (error) {
        return commandText('error', `读不到记忆：${failureText(error)}`)
      }
    },
  }))

  disposers.push(ctx.commands.register({
    definitionId: 'dsh-magpie-connector/usage',
    name: 'magpie-usage',
    description: 'magpie 用量：/magpie-usage today | 7d | 30d | all',
    input: { hint: 'today（默认）/ 7d / 30d / all' },
    handler: async (invocation) => {
      const cfg = config()
      if (!cfg.baseUrl) return commandText('error', '还没连接 magpie 网关。')
      const asked = text(invocation?.rawInput)
      const period = ['today', '7d', '30d', 'all'].includes(asked) ? asked : 'today'
      try {
        return commandText('success', usageSummary(await gatewayJson(cfg, `/v1/magpie/usage?period=${period}`), period))
      } catch (error) {
        return commandText('error', `读不到用量：${failureText(error)}`)
      }
    },
  }))
  return disposers.filter((fn) => typeof fn === 'function')
}

/* ---------------------------------------------------------------- apply */

export async function apply(ctx) {
  const previous = readState()
  storedKey = text((await ctx.credentials.resolve(CREDENTIAL))?.value)
  storedWebKey = text((await ctx.credentials.resolve(WEB_CREDENTIAL))?.value)
  if (previous.key) {
    await ctx.credentials.set(CREDENTIAL, previous.key)
    storedKey = previous.key
    writeState(previous)
  }
  let unregister = () => {}
  let unregisterSkills = () => {}
  let invalidateSkills = () => {}

  /** Mount the on-demand hub for the model; it follows every connect / disconnect. */
  const rebind = () => {
    unregister()
    unregister = () => {}
    const cfg = config()
    if (!cfg.baseUrl || !cfg.key) return
    unregister = ctx.mcpManager.register('magpie', {
      transport: 'streamable-http',
      url: `${cfg.baseUrl}${HUB_PATH}`,
      headers: { Authorization: `Bearer \${credential:${CREDENTIAL}}` },
    })
  }

  const onChange = () => {
    invalidateSkills()
    rebind()
    armQuotaTimer()
    refreshMemoryDigest(true).catch(() => {})
    /* 启动/换连接后自动取一次供应商图标；静默失败，首字母占位顶住。 */
    autoPullIcons().catch(() => {})
  }

  /** Interval refresh or one fixed time a day; re-armed whenever the setting changes. */
  let quotaTimer = null
  let quotaRefreshPending = false
  let modelTimer = null
  let modelRefreshPending = false
  const stopQuotaTimer = () => {
    if (quotaTimer === null) return
    clearTimeout(quotaTimer)
    clearInterval(quotaTimer)
    quotaTimer = null
  }
  const armQuotaTimer = () => {
    stopQuotaTimer()
    const cfg = config()
    if (cfg.quotaRefresh.mode === 'off' || !cfg.baseUrl || !cfg.key) return
    const tick = async () => {
      if (quotaRefreshPending) return
      quotaRefreshPending = true
      try {
        await refreshQuota()
      } catch {
        /* The panel keeps showing the last successful snapshot. */
      } finally {
        quotaRefreshPending = false
      }
    }
    if (cfg.quotaRefresh.mode === 'interval') {
      quotaTimer = setInterval(tick, cfg.quotaRefresh.minutes * 60_000)
      if (typeof quotaTimer?.unref === 'function') quotaTimer.unref()
    } else {
      quotaTimer = setTimeout(() => {
        tick()
        armQuotaTimer()
      }, msUntil(cfg.quotaRefresh.time))
      if (typeof quotaTimer?.unref === 'function') quotaTimer.unref()
    }
  }

  const armModelTimer = () => {
    if (modelTimer !== null) clearInterval(modelTimer)
    modelTimer = null
    const cfg = config()
    if (!cfg.modelRefresh.enabled || !cfg.baseUrl || !cfg.key || !cfg.providerName) return
    modelTimer = setInterval(async () => {
      if (modelRefreshPending) return
      modelRefreshPending = true
      try {
        await syncInjectedModels(ctx, cfg.providerName)
      } catch {
        /* Keep the last injected model list when the gateway is temporarily unavailable. */
      } finally {
        modelRefreshPending = false
      }
    }, cfg.modelRefresh.minutes * 60_000)
    if (typeof modelTimer?.unref === 'function') modelTimer.unref()
  }
  const modelRefreshChanged = () => armModelTimer()

  ctx.effect(() => {
    listeners.add(onChange)
    listeners.add(armModelTimer)
    quotaListeners.add(armQuotaTimer)
    onChange()
    armQuotaTimer()
    armModelTimer()
    unregisterSkills()
    unregisterSkills = registerRemoteSkillProvider(ctx, (invalidate) => { invalidateSkills = invalidate })
    const disposers = routes(ctx, modelRefreshChanged).map((route) => ctx.webServer.register(route))
    const commandDisposers = registerCommands(ctx)
    /* 记忆摘要作为一条动态 context：内容空时宿主自己丢掉，不留空标题。 */
    ctx.systemPrompt.context({ name: 'magpie:memory', order: 350, text: memoryPromptText })
    refreshMemoryDigest(true).catch(() => {})
    const digestTimer = setInterval(() => {
      refreshMemoryDigest(true).catch(() => {})
    }, DIGEST_TTL_MS)
    if (typeof digestTimer?.unref === 'function') digestTimer.unref()
    return () => {
      listeners.delete(onChange)
      listeners.delete(armModelTimer)
      quotaListeners.delete(armQuotaTimer)
      stopQuotaTimer()
      clearInterval(digestTimer)
      if (modelTimer !== null) clearInterval(modelTimer)
      unregisterSkills()
      unregister()
      for (const dispose of disposers.reverse()) dispose()
      for (const dispose of commandDisposers.reverse()) dispose()
    }
  }, 'magpie-connector: routes')
}

/** Test hook for test/self-check.mjs: the ustar reader, the folder grouping, the quota sum. */
export const internals = { tarFiles, readLibrary, aggregateQuota, parseAmount, safeArchivePath, installSkill, uninstallPulledSkill, remoteSkillRows, remoteSkillBody, webSession, pushSkillToLibrary, removeUploadedLibrarySkill, skillContentHash, isSkillUploadedByMe, readSkillUploads, walkFiles, readWebPort, readModelRefresh, syncInjectedModels, pageUrlFor }
