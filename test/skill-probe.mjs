import { readFileSync } from 'node:fs'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
if (process.env.MGC_SKILL_PROBE !== '1' || !process.env.DSH_HOME) {
  console.log('skill-probe skipped: set MGC_SKILL_PROBE=1 and DSH_HOME to an isolated profile')
  process.exit(0)
}
const statePath = join(process.env.DSH_HOME, 'magpie-connector/state.json')
if (!existsSync(statePath)) throw new Error(`fixture state missing: ${statePath}`)
const cfg = JSON.parse(readFileSync(statePath, 'utf8'))
const key = process.env.MGC_KEY || process.env.MAGPIE_API_KEY
if (!key) throw new Error('set MGC_KEY from the credential service for this opt-in probe; state.json contains no key')
for (const agent of ['dsh', 'claude']) {
  const url = cfg.baseUrl.replace(/\/$/, '') + '/mcp/magpie/hub/' + agent + '?tools=on-demand'
  let session
  async function rpc(method, params) {
    const r = await fetch(url, {method:'POST', headers:{authorization:'Bearer '+key, accept:'application/json, text/event-stream','content-type':'application/json', ...(session?{'mcp-session-id':session}:{})}, body:JSON.stringify({jsonrpc:'2.0',id:1,method,params}),signal:AbortSignal.timeout(25000)})
    session=r.headers.get('mcp-session-id') || session
    const raw=await r.text()
    if(!r.ok) return {status:r.status,body:raw}
    try{return JSON.parse(raw)}catch{return raw}
  }
  console.log('AGENT',agent)
  console.log('INIT', JSON.stringify(await rpc('initialize',{protocolVersion:'2025-03-26',capabilities:{},clientInfo:{name:'dsh-magpie-connector',version:'0.9.1'}})))
  console.log('TOOLS',JSON.stringify(await rpc('tools/list',{})))
  console.log('RESOURCES',JSON.stringify(await rpc('resources/list',{})))
  console.log('PROMPTS',JSON.stringify(await rpc('prompts/list',{})))
}
