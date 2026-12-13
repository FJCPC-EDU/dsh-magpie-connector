#!/usr/bin/env node
/**
 * 源码守卫：防住 2026-12-12 那次「外部写入者」事故的两类痕迹。
 *
 * 事故回顾：index.js 被塞进了第二份 `const FIXED_PROVIDER = 'magpie'`，
 * 是 test/patch-fixed.cjs 这类「用完就丢」的补丁脚本 `push()` 进去的——
 * 它们用字符串拼接改源码，跑一次就留一条重复声明，SyntaxError 直接让插件起不来。
 * 那些脚本已删；这里做静态检查，谁再写同款脚本或回写带 BOM/乱码的文件都会红。
 */
const { readFileSync, readdirSync, statSync } = require('node:fs')
const { join, dirname } = require('node:path')

const root = join(__dirname, '..')
const problems = []

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === '.git' || name === 'node_modules' || name.startsWith('.tmp-')) continue
    const path = join(dir, name)
    if (statSync(path).isDirectory()) walk(path, out)
    else out.push(path)
  }
  return out
}

for (const path of walk(root)) {
  if (!/\.(js|mjs|cjs|json|yml|md)$/.test(path)) continue
  const rel = path.slice(root.length + 1)
  const raw = readFileSync(path, 'utf8')
  if (raw.includes('\uFFFD')) problems.push(`${rel}: 含 U+FFFD 乱码字符（多半是 ANSI 写回弄坏了中文）`)
  if (raw.charCodeAt(0) === 0xfeff) problems.push(`${rel}: 带 BOM`)
  const dups = new Map()
  for (const line of raw.split('\n')) {
    const match = /^(?:export\s+)?const\s+([A-Za-z_$][\w$]*)\s*=/.exec(line)
    if (!match) continue
    const key = match[1]
    dups.set(key, (dups.get(key) || 0) + 1)
  }
  for (const [key, count] of dups) {
    if (count > 1) problems.push(`${rel}: 顶层 const ${key} 声明了 ${count} 次（重复注入痕迹）`)
  }
}

const index = readFileSync(join(root, 'index.js'), 'utf8')
if (/clientInfo:\s*\{[^}]*version:\s*'[0-9]/.test(index)) {
  problems.push("index.js: clientInfo.version 又写成了字面量；应从 package.json 读 PLUGIN_VERSION")
}
if (/\bconst\s+FIXED_PROVIDER\s*=\s*['"]magpie['"]/g.test(index)) {
  const hits = index.match(/\bconst\s+FIXED_PROVIDER\s*=\s*['"]magpie['"]/g) || []
  if (hits.length !== 1) problems.push(`index.js: FIXED_PROVIDER 声明了 ${hits.length} 次`)
}
if (readdirSync(join(root, 'test')).some((name) => /^patch-.*\.c?js$/.test(name))) {
  problems.push('test/: 出现 patch-*.cjs 补丁脚本（字符串拼源码的做法，删掉，直接改源码）')
}

if (problems.length) {
  console.error('source-audit 失败：')
  for (const item of problems) console.error('  - ' + item)
  process.exit(1)
}
console.log(`source-audit ok：扫描 ${walk(root).length} 个文件，无重复声明 / 乱码 / 字面量版本`)
