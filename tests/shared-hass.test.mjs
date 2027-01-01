import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHash, randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { createConnection } from 'node:net'
import { readdirSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { promisify } from 'node:util'
import { WebSocketServer } from 'ws'
import { SharedAuth } from '../scripts/shared-auth.mjs'
import { SharedHass, hassTools } from '../scripts/shared-hass.mjs'
import { ProjectPolicy } from '../scripts/project-policy.mjs'
import { State } from '../scripts/state.mjs'

const yes = () => true
const initial = { views: [{ title: 'Kitchen', cards: [{ type: 'entities', entities: ['light.desk'] }] }] }

async function setup(t) {
  const root = mkdtempSync(join(tmpdir(), 'h-'))
  const token = randomUUID()
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0, path: '/api/websocket' })
  const store = { config: initial, requests: [], lost: false }
  t.after(() => {
    store.auth?.close()
    store.state?.db.close()
    for (const socket of server.clients) socket.terminate()
    server.close()
    rmSync(root, { force: true, recursive: true })
  })
  server.on('connection', socket => {
    const send = msg => socket.send(JSON.stringify(msg))
    let authorized = false
    send({ type:'auth_required', ha_version: '2026.1' })
    socket.on('message', raw => {
      const msg = JSON.parse(raw)
      if (!authorized) {
        authorized = msg.type === 'auth' && msg.access_token === token
        return send(authorized ? { type: 'auth_ok' } : { type:'auth_invalid', message: token })
      }
      store.requests.push(msg)
      const reply = result => send({ type:'result', success:true, id:msg.id, result })
      switch (msg.type) {
        case 'get_config': return reply({ location_name:'private', token })
        case 'get_states': return reply([
          { entity_id:'light.desk', state:'on', attributes:{ friendly_name:'Desk', access_token:token, echo:token,
            entity_picture: '/api/camera_proxy/one?token=other-secret', ordinary:'safe' } },
          { entity_id:'automation.sunset', state:'on', attributes:{ friendly_name:'Sunset' } },
        ])
        case 'lovelace/dashboards/list': return reply([{ url_path:'test-panel', mode:'storage', title:'Demo' }])
        case 'lovelace/config': return reply(store.config)
        case 'lovelace/config/save':
          if (store.onSave) store.onSave()
          if (store.rejectSave) break
          store.config = msg.config
          return reply(null)
        case 'call_service':
          if (store.lost) return socket.terminate()
          return reply({ context:{ user_id:'never-forward-this' } })
      }
      send({ type:'result', success:false, id:msg.id, error:{ message:token } })
    })
  })
  await once(server, 'listening')
  const url = 'http://127.0.0.1:' + server.address().port
  const github = { status:async () => ({ connected:false }), close() {} }
  const auth = store.auth = new SharedAuth(join(root,'d'), join(root,'r'), github)
  const hass = auth.hass
  await hass.connect({ url: url + '/', token }, () => {})
  const run = (input, permit = yes) => hass.run(input, yes, permit)
  return { root, url, token, store, auth, hass, run }
}

test('Home Assistant authenticates before saving and never returns credentials in Vault, errors or state data', async t => {
  const { root, url, token, auth, hass, run } = await setup(t)
  const visible = await auth.status()
  assert.equal(visible.hass.connected, true)
  assert.equal(visible.hass.url, url)
  assert.equal(visible.hass.tools.length, 6)
  assert.ok(!JSON.stringify(visible).includes(token))
  assert.equal(statSync(hass.file).mode & 0o777, 0o600)
  for (const path of [auth.catalog,auth.vaultCatalog]) assert.ok(!readFileSync(path, 'utf8').includes(token))
  const other = new SharedHass(join(root,'d'))
  assert.deepEqual(await other.test(), { ok:true })
  other.close()
  for (const bad of [url + '?bad=1', url + '#x', 'ftp://invalid', 'https://me:pass@invalid']) {
    await assert.rejects(hass.connect({ url: bad, token }, assert.fail), { code:'UTR-702' })
  }
  await assert.rejects(hass.connect({ url, token:randomUUID() }, assert.fail), e => e.code === 'UTR-704' && !e.message.includes(token))
  const states = await run({ action:'states', entity:'light.desk' })
  assert.equal(states[0].attributes.ordinary, 'safe')
  assert.ok(!JSON.stringify(states).includes(token))
  assert.ok(!JSON.stringify(states).includes('other-secret'))
  assert.equal((await run({ action:'automations' })).length, 1)
  assert.equal((await run({ action:'dashboards' }))[0].path, 'test-panel')
  hass.disconnect(() => {})
  assert.equal(hass.status().connected, false)
  assert.equal(new SharedHass(join(root,'d')).status().connected, false)
  await assert.rejects(run({action:'restart'}), {code:'UTR-647'})
})

test('Only scoped project sessions can act, approval is rechecked and denied commands never reach HA', async t => {
  const { root, auth, store, token } = await setup(t)
  const projects = join(root, 'projects')
  mkdirSync(projects)
  const state = store.state = new State(root, projects, { shared:{ projects } }, { list:()=>[] })
  const profile = state.addProfile('grok','test').id
  state.create('one',profile)
  const policy = new ProjectPolicy(state, auth, {list:async()=>[],current:()=>[]},
    {refresh:async()=>{},resolve:()=>[]}, {notify:async()=>{}})
  await policy.initialize()
  assert.deepEqual(policy.read('one').tools, [])
  const info = { id:'sample', profile, project:'one' }
  let decide = () => true
  const scope = { info, ask:r => decide(r), stop(){} }
  auth.setAuthorizer(r => policy.authorize(r.chat === info.id ? scope : null, r))
  auth.mayDiscover = (ctx,key) => ctx.chat === info.id && policy.allowed(info,key)
  await auth.listen()
  const { socketPath } = auth.openBoundSocket(info.id)
  async function call(input, path = socketPath) {
    const socket = createConnection(path)
    socket.write('hass ' + JSON.stringify(input) + '\n')
    let raw = ''
    for await (const chunk of socket) raw += chunk
    assert.ok(!raw.includes(token))
    return JSON.parse(raw)
  }
  const change = async tools => policy.change('one', await policy.validate({ tools }))
  await change(['hass:states'])
  assert.match((await call({ action:'states' }, auth.socketPath)).error, /UTR-647/)
  assert.match((await call({ action:'restart' })).error, /UTR-647/)
  assert.equal(store.requests.length, 1)
  assert.deepEqual((await call({ action:'permissions' })).result.map(i=>i.key), ['hass:states'])
  const { stdout } = await promisify(execFile)(process.execPath, ['scripts/shared-cli.mjs','hass','states','light.desk'],
    { env: { UTARU_SHARED_AUTH_SOCK:socketPath, UTARU_SHARED_AUTH_CHAT:'1', PATH:'/usr/bin:/bin' } })
  assert.equal(JSON.parse(stdout)[0].state,'on')
  assert.ok(!stdout.includes(token))
  info.restrictions = []
  assert.match((await call({ action:'states' })).error,/UTR-647/)
  delete info.restrictions
  await change(['hass:devices'])
  decide = async request => {
    assert.equal(request.title,'Home Assistant · devices')
    assert.match(request.text,/light.desk/)
    await change([])
    return true
  }
  assert.match((await call({action:'device', entity:'light.desk', service:'turn_off'})).error,/UTR-647/)
  assert.ok(!store.requests.some(x => x.type === 'call_service'))
  assert.ok(!JSON.stringify(policy.journal({})).includes(token))
  await change(['hass:states'])
  state.addProjectPermission('one','vault:hass','states:states','Home Assistant · states')
  auth.hass.disconnect(() => hassTools.forEach(({ key })=> policy.revoke(key)))
  assert.deepEqual(policy.read('one').tools, [])
  assert.equal(state.hasProjectPermission('one','vault:hass','states:states'), false)
})

test('Home Assistant scopes reject service and target overrides and never replay an ambiguous action', async t => {
  const {run,store} = await setup(t)
  for (const input of [
    {action:'device',entity:'light.desk',service:'turn_on',data:{entity_id:'all'}},
    {action:'device',entity:'light.desk',service:'turn_on',data:{area_id:'everywhere'}},
    {action:'device',entity:'light.all',service:'turn_off'},
    {action:'device',entity:'automation.one',service:'trigger'},
    {action:'device',entity:'homeassistant.core',service:'restart'},
    {action:'automation',entity:'script.demo',service:'turn_on',data:{variables:{}}},
    {action:'restart',type:'anything'},
    {action:'__proto__'}, {action:'dashboard',path:'../../x'},
  ]) await assert.rejects(run(input),{code:'UTR-702'})
  const devices = key => key === 'hass:devices'
  await assert.rejects(run({action:'restart'}, devices),{code:'UTR-647'})
  assert.equal(store.requests.length, 1)
  assert.deepEqual(await run({action:'device',entity:'light.desk',service:'turn_on',data:{brightness_pct:45}}, devices),{ok:true})
  const request = store.requests.at(-1)
  assert.deepEqual(request.target,{entity_id:'light.desk'})
  assert.deepEqual(request.service_data,{brightness_pct:45})
  await run({action:'automation',entity:'automation.sunset',service:'trigger'})
  assert.equal(store.requests.at(-1).service_data.skip_condition,false)
  store.lost = true
  await assert.rejects(run({action:'restart'}),{code:'UTR-707'})
  assert.equal(store.requests.filter(x => x.service === 'restart').length,1)
  assert.equal((await run({action:'states'})).length,2)
})

test('Dashboard changes preserve private copies, reject stale writes and back up restores', async t => {
  const {run,store,hass} = await setup(t)
  const path = 'test-panel'
  const view = await run({action:'dashboard',path})
  const config = {views:[{title:'Updated'}]}
  const save = {action:'save',path,revision:view.revision,config}
  await assert.rejects(run(save, key => key === 'hass:dashboards'), {code:'UTR-647'})
  const backups = () => run({action:'backups',path})
  let savedBeforeSend = false
  store.onSave = () => {
    savedBeforeSend = (statSync(hass.dir).mode & 0o777) === 0o700 && readdirSync(hass.dir).some(name => {
      if (!/^[a-f0-9]{64}\.json$/.test(name)) return false
      const file = join(hass.dir, name)
      return (statSync(file).mode & 0o777) === 0o600 && JSON.parse(readFileSync(file, 'utf8'))[0]?.config?.views?.length > 0
    })
  }
  const out = await run(save)
  assert.ok(savedBeforeSend)
  assert.deepEqual(store.config,config)
  assert.equal((await backups())[0].id,out.backup)
  await assert.rejects(run(save), {code:'UTR-705'})
  await assert.rejects(run({action:'restore',path:'other',revision:out.revision,backup:out.backup}),{code:'UTR-702'})
  await run({action:'restore',path,revision:out.revision,backup:out.backup})
  assert.deepEqual(store.config,initial)
  assert.equal((await backups()).length,2)
  store.rejectSave = true
  await assert.rejects(run(save),{code:'UTR-704'})
  assert.deepEqual(store.config,initial)
  store.rejectSave = false
  const race = await Promise.allSettled([run(save),run(save)])
  assert.equal(race.filter(row => row.status === 'fulfilled').length,1)
  assert.equal((await run({action:'dashboard',path}, key=>key==='hass:edit')).revision, out.revision)
})

test('Dashboard history is bounded, supports strategies, and a damaged backup blocks the write', async t => {
  const {run,store,hass,url} = await setup(t)
  const path = 'lovelace'
  store.config = { strategy:{ type:'original-states' } }
  let { revision } = await run({action:'dashboard',path})
  assert.equal(store.requests.at(-1).url_path, null)
  for (let i=0; i<12; ++i) {
    const next = await run({action:'save', path, revision, config:{views:[{title:String(i)}]}})
    revision = next.revision
  }
  assert.equal((await run({action:'backups',path})).length,10)
  const other = 'other-test'
  const hash = createHash('sha256').update(JSON.stringify([url,other])).digest('hex')
  mkdirSync(join(hass.dir,hash + '.json'))
  await assert.rejects(run({action:'save',path:other,revision,config:initial}), {code:'UTR-706'})
  assert.equal(store.requests.filter(r => r.type === 'lovelace/config/save').length,12)
})

test('Closing the connection while approval is pending invalidates the action', async t => {
  const { hass, store } = await setup(t)
  let allow
  const result = hass.run({action:'restart'}, () => new Promise(resolve => { allow = resolve }), yes)
  hass.disconnect(() => {})
  allow(true)
  await assert.rejects(result, {code:'UTR-647'})
  assert.equal(store.requests.length,1)
})
