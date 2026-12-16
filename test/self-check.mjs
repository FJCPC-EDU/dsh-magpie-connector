/**
 * Self-check for the part that is easy to get wrong: reading magpie's
 * skills archive. Builds a real .tar.gz with the platform tar, then asserts
 * the ustar reader and the `<name>/SKILL.md` grouping find the right folders.
 *
 *   node test/self-check.mjs
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import assert from 'node:assert/strict'

const { tarFiles, readLibrary, aggregateQuota, parseAmount, safeArchivePath, installSkill, uninstallPulledSkill, pushSkillToLibrary, walkFiles, readModelRefresh } = await import('../index.js').then((module) => module.internals)

assert.deepEqual(readModelRefresh({ enabled: true, minutes: 10.4 }), { enabled: true, minutes: 10 })
assert.deepEqual(readModelRefresh({ enabled: true, minutes: 0 }), { enabled: true, minutes: 1 })
assert.deepEqual(readModelRefresh({ enabled: false, minutes: 5000 }), { enabled: false, minutes: 1440 })

// Archive entries are untrusted: reject traversal, absolute, Windows, and empty path segments.
assert.equal(safeArchivePath('alpha/SKILL.md'), true)
for (const path of ['../outside', 'alpha/../../outside', '/absolute', 'alpha\\..\\outside', 'alpha//file.md', 'C:/outside']) {
  assert.equal(safeArchivePath(path), false, `unsafe archive path accepted: ${path}`)
}
const evilTar = Buffer.alloc(1024)
Buffer.from('alpha/../../outside').copy(evilTar, 0)
Buffer.from('00000000001\0').copy(evilTar, 124)
evilTar[156] = 0x30
evilTar[512] = 0x78
assert.equal(tarFiles(evilTar).size, 0, 'tar reader must discard traversal entries')
const truncatedTar = Buffer.alloc(512)
Buffer.from('alpha/SKILL.md').copy(truncatedTar, 0)
Buffer.from('00000000001\0').copy(truncatedTar, 124)
truncatedTar[156] = 0x30
assert.throws(() => tarFiles(truncatedTar), /文件内容被截断/, 'truncated file data must fail closed')

// Quota: a provider row is the SUM of its accounts, not the tightest one.
const quota = aggregateQuota([
  { provider: 'p', name: 'P', plan: 'pro', windows: [{ name: 'Credits', used: 50, remaining: 50, limit: 100, unit: 'credits' }] },
  { provider: 'p', name: 'P', plan: 'pro', windows: [{ name: 'Credits', used: 0, remaining: 100, limit: 300, unit: 'credits' }] },
  { provider: 'q', name: 'Q', windows: [{ name: '5 hours', used: 20, remaining: 80 }, { name: '5 hours', used: 60, remaining: 40 }] },
])
const summed = quota.find((row) => row.id === 'p')
assert.equal(summed.accounts, 2)
assert.equal(summed.limit, 400)
assert.equal(summed.remainingAmount, 350)
assert.equal(summed.usedAmount, 50)
assert.equal(summed.remaining, 87.5)
assert.equal(summed.used, 12.5)
assert.equal(summed.windows[0].display, '350 / 400')
// Percent-only windows cannot be added in absolute units: they average, and say so.
const averaged = quota.find((row) => row.id === 'q')
assert.equal(averaged.remaining, 60)
assert.equal(averaged.remainingAmount, null)
assert.equal(averaged.windows[0].averaged, true)
assert.deepEqual(aggregateQuota([]), [])

// A credit window with no ceiling still adds up: two accounts, 1585.16 + 900 credits.
const credit = aggregateQuota([
  { provider: 'w', name: 'W', windows: [{ name: 'Credits', used: 0, remaining: 100, display: '1585.16 credits', unit: 'credits' }] },
  { provider: 'w', name: 'W', windows: [{ name: 'Credits', used: 10, remaining: 90, display: '900 credits', unit: 'credits' }] },
]).find((row) => row.id === 'w')
assert.equal(credit.limit, null)
assert.equal(Math.round(credit.remainingAmount * 100) / 100, 2485.16)
assert.equal(credit.display, '2485.16 credits')
// 「5 hours」/「7 days」 keep a readable short form for the narrow sidebar.
assert.equal(parseAmount('300 / 350 · 50 即将过期'), 300)
assert.equal(parseAmount('1,234.5 credits'), 1234.5)
assert.equal(parseAmount(''), null)

// A wallet account has no windows at all: the money lives in the entry-level balance string.
const wallet = aggregateQuota([{ provider: 'om-200', name: 'OM白嫖日200', kind: 'balance', windows: [], balance: '200.00' }])
assert.equal(wallet.length, 1)
assert.equal(wallet[0].balanceOnly, true)
assert.equal(wallet[0].remaining, null)
assert.equal(wallet[0].remainingAmount, 200)
assert.equal(wallet[0].display, '200')

// Icons arrive from /quotas/cards and are merged by provider id, not by list position.
const iconed = aggregateQuota(
  [{ provider: 'codex', name: 'ChatGPT', windows: [{ name: '5 hours', used: 34, remaining: 66 }] }],
  { codex: 'codex-color' },
)
assert.equal(iconed[0].icon, 'codex-color')
assert.equal(aggregateQuota([{ provider: 'x', name: 'X', windows: [{ name: 'd', remaining: 50 }] }])[0].icon, '')

const work = mkdtempSync(join(tmpdir(), 'magpie-connector-'))
try {
  const root = join(work, 'library')
  mkdirSync(join(root, 'alpha', 'refs'), { recursive: true })
  mkdirSync(join(root, 'beta'), { recursive: true })
  writeFileSync(join(root, 'alpha', 'SKILL.md'), '# alpha\n')
  writeFileSync(join(root, 'alpha', 'refs', 'note.md'), 'note\n')
  writeFileSync(join(root, 'beta', 'SKILL.md'), '# beta\n')
  writeFileSync(join(root, '.magpie-skills'), 'alpha\nbeta\n')

  const archive = join(work, 'skills.tar.gz')
  execFileSync('tar', ['-czf', archive, '-C', root, '.'])

  const files = tarFiles(gunzipSync(readFileSync(archive)))
  assert.deepEqual(readLibrary(files), ['alpha', 'beta'])
  assert.equal(files.get('alpha/SKILL.md').toString('utf8'), '# alpha\n')
  assert.equal(files.get('alpha/refs/note.md').toString('utf8'), 'note\n')
  // Directories are not files: the reader must not invent an entry for them.
  assert.equal(files.has('alpha/'), false)

  // Failed reinstall restores the previous skill instead of leaving a half-written folder.
  const skillsDir = join(work, 'skills')
  const target = join(skillsDir, 'demo')
  mkdirSync(target, { recursive: true })
  writeFileSync(join(target, '.magpie-pulled'), 'old')
  writeFileSync(join(target, 'SKILL.md'), 'old skill')
  writeFileSync(join(target, 'conflict'), 'file, not directory')
  const broken = new Map([
    ['demo/SKILL.md', Buffer.from('new skill')],
    ['demo/conflict', Buffer.from('file blocks the next write')],
    ['demo/conflict/child.txt', Buffer.from('cannot be created')],
  ])
  assert.throws(() => installSkill({ baseUrl: 'http://example.test' }, broken, 'demo', skillsDir), /EEXIST|ENOTDIR/)
  assert.equal(readFileSync(join(target, 'SKILL.md'), 'utf8'), 'old skill')
  assert.equal(readFileSync(join(target, 'conflict'), 'utf8'), 'file, not directory')
assert.equal(existsSync(join(target, '.magpie-pulled')), true)
assert.deepEqual(readdirSync(skillsDir), ['demo'])
assert.equal(uninstallPulledSkill('demo', skillsDir).localOnly, true)
assert.equal(existsSync(target), false, 'uninstall removes only the locally pulled directory')

  // An empty Library still decompresses, and yields no skills.
  mkdirSync(join(work, 'empty'))
  const emptyArchive = join(work, 'empty.tar.gz')
  execFileSync('tar', ['-czf', emptyArchive, '-C', join(work, 'empty'), '.'])
  assert.deepEqual(readLibrary(tarFiles(gunzipSync(readFileSync(emptyArchive)))), [])

  console.log('self-check ok: tar reader + skill grouping + quota sums')
} finally {
  rmSync(work, { recursive: true, force: true })
}

// Upload routes: create missing skills, and update existing ones with optimistic-lock `was`.
{
  const { createServer } = await import('node:http')
  const work = mkdtempSync(join(tmpdir(), 'magpie-connector-push-'))
  const skillDir = join(work, 'demo-skill')
  mkdirSync(join(skillDir, 'refs'), { recursive: true })
  const body = '---\nname: demo-skill\ndescription: 演示用技能\n---\n\n# Demo\n做点事。\n'
  writeFileSync(join(skillDir, 'SKILL.md'), body)
  writeFileSync(join(skillDir, 'refs', 'note.md'), 'extra\n')
  assert.deepEqual(walkFiles(skillDir).sort(), ['SKILL.md', 'refs/note.md'])

  const remote = new Map()
  const libraryRoot = join(work, 'library')
  mkdirSync(libraryRoot)
  const seen = { create: 0, save: 0, get: [], was: [], saved: [], agents: null, description: null }
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x')
    const send = (code, obj) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)) }
    if (url.pathname === '/v1/magpie/skills.tar.gz') {
      for (const [name, raw] of remote) {
        mkdirSync(join(libraryRoot, name), { recursive: true })
        writeFileSync(join(libraryRoot, name, 'SKILL.md'), raw)
      }
      const archive = join(work, 'library.tar.gz')
      execFileSync('tar', ['-czf', archive, '-C', libraryRoot, '.'], { stdio: 'ignore' })
      res.writeHead(200, { 'content-type': 'application/gzip' })
      return res.end(readFileSync(archive))
    }
    if (url.pathname === '/' ) { res.writeHead(302, { 'set-cookie': 'magpie_session=ok; Path=/' }); return res.end() }
    if (req.headers.cookie !== 'magpie_session=ok') return send(401, { error: 'no cookie' })
    let text = ''
    for await (const chunk of req) text += chunk
    const input = text ? JSON.parse(text) : {}
    if (url.pathname === '/api/library/skill' && req.method === 'GET') {
      const name = url.searchParams.get('name')
      seen.get.push(name)
      const raw = remote.get(name)
      if (raw === undefined) return send(404, { error: 'no skill' })
      return send(200, { file: 'SKILL.md', text: raw })
    }
    if (url.pathname === '/api/library/skills/create' && req.method === 'POST') {
      seen.create += 1; seen.agents = input.agents; seen.description = input.description
      remote.set(input.name, `---\nname: ${input.name}\ndescription: ${input.description}\n---\n`)
      return send(200, { ok: true, name: input.name })
    }
    if (url.pathname === '/api/library/skills/save' && req.method === 'POST') {
      seen.save += 1; seen.was.push(input.was); seen.saved.push(input.text)
      if (input.was !== remote.get(input.name)) return send(409, { error: 'changed since opened' })
      remote.set(input.name, input.text)
      return send(200, { ok: true, name: input.name })
    }
    return send(404, { error: 'unknown' })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${server.address().port}`
  try {
    const answer = await pushSkillToLibrary({ baseUrl: origin, key: 'fixture-gateway' }, 'k-test', origin, skillDir, { agents: ['dsh'] })
    assert.equal(answer.name, 'demo-skill')
    assert.equal(answer.operation, 'create', 'missing remote skill is created directly')
    assert.equal(answer.description, '演示用技能')
    assert.deepEqual(answer.uploaded, ['SKILL.md'])
    assert.deepEqual(answer.skipped, ['refs/note.md']) // 附加文件如实列出、未上传
    assert.equal(seen.create, 1, 'create once for a new skill')
    assert.equal(seen.save, 1, 'save once')
    assert.equal(remote.get('demo-skill'), body, 'remote SKILL.md now holds the local text')
    assert.equal(seen.was[0], '---\nname: demo-skill\ndescription: 演示用技能\n---\n', 'was = the skeleton create wrote')

    // Existing remote skill takes the overwrite path without asking or creating a second entry.
    const again = await pushSkillToLibrary({ baseUrl: origin, key: 'fixture-gateway' }, 'k-test', origin, skillDir, { agents: ['dsh'] })
    assert.equal(again.operation, 'overwrite')
    assert.equal(seen.create, 1, 'existing entry is not recreated')
    assert.equal(seen.save, 2, 'existing entry is saved directly')
    assert.equal(seen.was[1], body, 'existing body is read as the optimistic lock value')
    remote.set('demo-skill', '# keep original')
    const replaced = await pushSkillToLibrary({ baseUrl: origin, key: 'fixture-gateway' }, 'k-test', origin, skillDir)
    assert.equal(replaced.name, 'demo-skill')
    assert.equal(replaced.operation, 'overwrite')
    assert.equal(remote.get('demo-skill'), body)
    assert.equal(seen.create, 1)
    assert.equal(seen.save, 3)
    assert.equal(seen.get.filter((name) => name === 'demo-skill').length, 4, 'each create/overwrite pass reads the current body')
    console.log('self-check ok: missing skill create, existing skill overwrite, optimistic lock')
  } finally {
    await new Promise((resolve) => server.close(resolve))
    rmSync(work, { recursive: true, force: true })
  }
}
// A failing Web UI must surface the real status plus its raw body, not a generic message.
{
  const work = mkdtempSync(join(tmpdir(), 'mgc-fail-'))
  const dir = join(work, 'demo-skill')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'SKILL.md'), '---\nname: demo-skill\ndescription: d\n---\n\nbody\n')
  const { createServer } = await import('node:http')
  const server = createServer((req, res) => {
    if (req.url.startsWith('/?k=')) {
      res.writeHead(303, { 'set-cookie': 'mgc_test=fail; Path=/' })
      return res.end()
    }
    res.writeHead(500, { 'content-type': 'text/plain' })
    res.end('boom: library db locked\n')
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${server.address().port}`
  try {
    await assert.rejects(
      () => pushSkillToLibrary({ baseUrl: origin, key: 'fixture-gateway' }, 'k-test', origin, dir, {}),
      (error) => {
        assert.match(error.message, /HTTP 500/, 'status must be reported')
        assert.match(error.message, /boom: library db locked/, 'raw body must be reported')
        return true
      },
    )
    console.log('self-check ok: failing Web UI reports status + raw body')
  } finally {
    await new Promise((resolve) => server.close(resolve))
    rmSync(work, { recursive: true, force: true })
  }
}
