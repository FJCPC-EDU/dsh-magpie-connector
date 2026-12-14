/**
 * Read-only check for residue from the earlier adversarial probe.
 * Requires DSH_HOME to point to a disposable OS-temporary profile.
 */
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const home = process.env.DSH_HOME
if (!home) {
  console.log('cleanup-audit skipped: set DSH_HOME to a disposable test profile')
  process.exit(0)
}
const target = path.resolve(home)
const tempRoot = path.resolve(os.tmpdir()) + path.sep
if (!target.startsWith(tempRoot)) throw new Error('DSH_HOME must be inside the OS temporary directory')
const profiles = path.join(target, 'profiles')
for (const entry of fs.existsSync(profiles) ? fs.readdirSync(profiles, { withFileTypes: true }) : []) {
  if (!entry.isDirectory()) continue
  const patch = path.join(profiles, entry.name, 'cordis.patch.yml')
  if (fs.existsSync(patch) && /^ {6}constructor:/m.test(fs.readFileSync(patch, 'utf8'))) {
    throw new Error('isolated profile contains the old prototype-key probe')
  }
}
const statePath = path.join(target, 'magpie-connector', 'state.json')
if (fs.existsSync(statePath)) {
  const state = JSON.parse(fs.readFileSync(statePath, 'utf8'))
  if (String(state.providerName || '').length > 64) throw new Error('isolated state contains an overlong provider name')
}
console.log('cleanup-audit ok: isolated profile has no known probe residue; no files changed')
