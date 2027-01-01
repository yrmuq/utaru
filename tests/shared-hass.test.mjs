import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHash, randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { createConnection } from 'node:net'
import { readdirSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as sleep } from 'node:timers/promises'
import { promisify } from 'node:util'
import { WebSocketServer } from 'ws'
import { Bots } from '../scripts/bots.mjs'
import { taskConfig } from '../scripts/bot-tasks.mjs'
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
  const store = { config: initial, requests: [], lost: false, token }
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
        authorized = msg.type === 'auth' && msg.access_token === store.token
        return send(authorized ? { type: 'auth_ok' } : { type:'auth_invalid', message: token })
      }
      store.requests.push(msg)
      const reply = result => send({ type:'result', success:true, id:msg.id, result })
      if (store.error) return send({ type:'result', success:false, id:msg.id, error:{ code:store.error, message:token } })
      switch (msg.type) {
        case 'get_config': return reply({ location_name:'private', token })
        case 'subscribe_entities': {
          reply(null)
          if (msg.include?.entity_globs) {
            return send({type:'event', id:msg.id, event:{a:{
              'light.desk':{s:'on', lc:1, a:{friendly_name:'Desk', password:token}},
              'script.dusk':{s:'off', lc:2, a:{friendly_name:'Dusk'}},
            }}})
          }
          const a = msg.entity_ids?.includes('light.desk') ? {
            'light.desk': { s:'on', lc:1, lu:2, a:{ friendly_name:'Desk', access_token:token, echo:token,
              entity_picture:'/api/camera_proxy/one?token=other-secret', ordinary:'safe' } }
          } : {}
          return send({ type:'event', id:msg.id, event:{a} })
        }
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
          if (store.lost) return socket.terminate()
          return reply(null)
        case 'call_service':
          store.onService?.()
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
  const { root, url, token, auth, hass, run, store } = await setup(t)
  const visible = await auth.status()
  assert.equal(visible.hass.connected, true)
  assert.equal(visible.hass.url, url)
  assert.equal(visible.hass.tools.length, 6)
  assert.ok(!JSON.stringify(visible).includes(token))
  assert.equal(statSync(hass.file).mode & 0o777, 0o600)
  for (const path of [auth.catalog,auth.vaultCatalog]) assert.ok(!readFileSync(path, 'utf8').includes(token))
  const other = new SharedHass(join(root,'d'))
  assert.equal(visible.hass.generation, other.generation)
  assert.deepEqual(await other.test(), { ok:true })
  other.close()
  for (const bad of [url + '?bad=1', url + '#x', 'ftp://invalid', 'https://me:pass@invalid']) {
    await assert.rejects(hass.connect({ url: bad, token }, assert.fail), { code:'UTR-702' })
  }
  await assert.rejects(hass.connect({ url, token:randomUUID() }, assert.fail), e => e.code === 'UTR-704' && !e.message.includes(token))
  const states = await run({ action:'states', entity:'light.desk' })
  assert.deepEqual(store.requests.at(-1).entity_ids, ['light.desk'])
  assert.equal(states[0].last_changed, '1970-01-01T00:00:01.000Z')
  assert.equal(states[0].last_updated, '1970-01-01T00:00:02.000Z')
  assert.deepEqual(await run({ action:'states', entity:'light.absent' }), [])
  const group = await run({action:'states', prefix:'light.de'})
  assert.deepEqual(store.requests.at(-1).include, {entity_globs:['light.de*']})
  assert.deepEqual(group, [{entity_id:'light.desk', state:'on', name:'Desk', last_changed:'1970-01-01T00:00:01.000Z'}])
  const automation = await run({action:'automations', prefix:'script.'}, key => key === 'hass:automations')
  assert.deepEqual(automation.map(row => row.entity_id), ['script.dusk'])
  await assert.rejects(run({action:'states', prefix:'*'}), {code:'UTR-702'})
  await assert.rejects(run({action:'automations', prefix:'light.'}), {code:'UTR-702'})
  await assert.rejects(run({action:'states', prefix:'light.', entity:'light.desk'}), {code:'UTR-702'})
  assert.equal(store.requests.some(row => row.type === 'get_states'), false)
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
  const group = await promisify(execFile)(process.execPath, ['scripts/shared-cli.mjs','hass','states','--prefix','light.'],
    { env: { UTARU_SHARED_AUTH_SOCK:socketPath, UTARU_SHARED_AUTH_CHAT:'1', PATH:'/usr/bin:/bin' } })
  assert.equal(JSON.parse(group.stdout)[0].name, 'Desk')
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
  const {run,store,hass} = await setup(t)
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
  const hash = createHash('sha256').update(JSON.stringify([hass.generation,other])).digest('hex')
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

test('Home Assistant distinguishes unavailable targets, bad parameters, denied access and unconfirmed writes', async t => {
  const { store, run, token } = await setup(t)
  const device = {action:'device', entity:'light.desk', service:'turn_on'}
  for (const [code, expected] of [
    ['not_found','UTR-710'], ['service_validation_error','UTR-711'], ['invalid_format','UTR-711'],
    ['unauthorized','UTR-704'], ['timeout','UTR-707']
  ]) {
    store.error = code
    await assert.rejects(run(device), e => e.code === expected && !e.message.includes(token))
  }
  store.error = null
  let allowed = true
  store.onService = () => { allowed = false }
  await assert.rejects(run(device, () => allowed), {code:'UTR-707'})
  await assert.rejects(run(device, () => allowed), {code:'UTR-647'})
  assert.equal(store.requests.filter(row => row.type === 'call_service').length, 6)
  allowed = true
  const path = 'test-panel'
  const { revision } = await run({action:'dashboard', path})
  store.onSave = store.onService
  await assert.rejects(run({ action:'save', path, revision, config:{views:[]} }, () => allowed), {code:'UTR-707'})
  assert.deepEqual(store.config, {views:[]})
})

test('Rejected saves preserve all ten confirmed dashboard copies and an interrupted save remains recoverable', async t => {
  const {run, store, root} = await setup(t)
  const path = 'test-panel'
  let {revision} = await run({action:'dashboard', path})
  const save = title => ({ action:'save', path, revision, config:{views:[{title}]} })
  const list = {action:'backups', path}
  for (let n = 0; n < 10; n++) revision = (await run(save(String(n)))).revision
  const good = await run(list)
  store.rejectSave = true
  for (let n = 0; n < 12; n++) await assert.rejects(run(save('rejected')), { code:'UTR-704' })
  assert.deepEqual(await run(list), good)
  store.rejectSave = false
  store.lost = true
  await assert.rejects(run(save('uncertain')), { code:'UTR-707' })
  const reopened = new SharedHass(join(root,'d'))
  t.after(() => reopened.close())
  const [pending, ...confirmed] = await reopened.run(list, yes, yes)
  assert.equal(pending.pending, true)
  assert.deepEqual(confirmed, good)
  store.lost = false
  const current = await run({action:'dashboard', path})
  await run({action:'restore', path, revision:current.revision, backup:pending.id})
  assert.equal(store.config.views[0].title, '9')
  assert.equal((await run(list)).length, 10)
})

test('Read and export redacted backups with edit access even if the current panel is unreadable', async t => {
  const { run, store, token } = await setup(t)
  const path = 'test-panel'
  store.config = {views:[{title:'First', password: token}]}
  const {revision} = await run({action:'dashboard', path})
  const {backup} = await run({action:'save', path, revision, config:{views:[]}})
  store.config = {}
  const list = {action:'backups', path}
  const request = {action:'backup', path, backup}
  const readOnly = key => key === 'hass:dashboards'
  await assert.rejects(run(request, readOnly), {code:'UTR-647'})
  await assert.rejects(run(list, readOnly), {code:'UTR-647'})
  await assert.rejects(run({action:'dashboard', path}), {code:'UTR-704'})
  assert.equal((await run(list))[0].id, backup)
  assert.deepEqual((await run(request)).config.views[0], {title:'First', password:'[redacted]'})
  await assert.rejects(run({...request, path:'other'}), {code:'UTR-710'})
  store.token = randomUUID()
  await assert.rejects(run(request), {code:'UTR-704'})
})

test('Masked fields survive unrelated edits, approvals show changes and a stale approval cannot overwrite a newer panel', async t => {
  const { hass, run, store, token } = await setup(t)
  const path = 'test-panel'
  const camera = '/image?token=' + randomUUID()
  const original = {views:[{title:'Old', cards:[{type:'picture', image:camera, password:token}]}]}
  store.config = original
  const {revision, config} = await run({action:'dashboard', path})
  config.views[0].title = 'New'
  const save = {action:'save', path, revision, config}
  const prompts = []
  const approve = request => { prompts.push(request.text); return true }
  const bad = structuredClone(save)
  bad.config.views[0].cards[0].image = '/other?token=[redacted]'
  await assert.rejects(hass.run(bad, approve, yes), {code:'UTR-702'})
  const moved = structuredClone(save)
  moved.config.views[0].cards.unshift({})
  await assert.rejects(hass.run(moved, approve, yes), {code:'UTR-702'})
  assert.equal(prompts.length, 0)
  await assert.rejects(hass.run(save, () => {
    store.config = {views:[{title:'external'}]}
    return true
  }, yes), {code:'UTR-705'})
  assert.equal(store.config.views[0].title, 'external')
  store.config = original
  const out = await hass.run(save, approve, yes)
  assert.equal(store.config.views[0].title, 'New')
  assert.deepEqual(store.config.views[0].cards, original.views[0].cards)
  await hass.run({action:'restore', path, revision:out.revision, backup:out.backup}, approve, yes)
  await hass.run({...save, config:{views:[]}}, approve, yes)
  assert.match(prompts[0], /views\[0\]\.title/)
  assert.match(prompts[1], /restore/)
  assert.match(prompts[2], /Removed 1/)
  assert.ok(!prompts.some(text => text.includes(camera) || text.includes(token)))
})

test('A legacy connection keeps its own history on upgrade while a replacement at the same address starts separately', async t => {
  const { root, url, store, token, hass } = await setup(t)
  const path = 'test-panel'
  const hash = createHash('sha256').update(JSON.stringify([url,path])).digest('hex')
  const copy = {id: randomUUID(), at:'2027-01-01', config:initial}
  writeFileSync(join(hass.dir, hash + '.json'), JSON.stringify([copy]), {mode:0o600, flag:'wx'})
  writeFileSync(hass.file, JSON.stringify({url, token}))
  const old = new SharedHass(join(root,'d'))
  const list = { action:'backups', path }
  const generation = old.generation
  assert.equal((await old.run(list, yes, yes))[0].id, copy.id)
  old.close()
  const current = new SharedHass(join(root,'d'))
  t.after(() => current.close())
  assert.equal(current.generation, generation)
  await current.connect({url,token}, assert.fail)
  assert.equal((await current.run(list, yes, yes))[0].id, copy.id)
  store.token = randomUUID()
  await current.connect({url,token:store.token}, () => {})
  assert.notEqual(current.generation, generation)
  assert.deepEqual(await current.run(list, yes, yes), [])
  const context = current.generation
  current.disconnect(() => {})
  assert.notEqual(current.generation, context)
  await assert.rejects(current.connect({url,token}, assert.fail), {code:'UTR-704'})
  await current.connect({url,token:store.token}, () => {})
  assert.notEqual(current.generation, context)
  assert.deepEqual(await current.run(list,yes,yes), [])
})

test('Bot quota failover is safe after reading HA but never replays a sent device command', async t => {
  const { root, store, auth } = await setup(t)
  const projects = join(root, 'projects')
  mkdirSync(projects)
  const sandbox = { metadata: async () => [] }
  const sessions = { list: () => [], forProject: () => false, prepare: async () => {} }
  const state = store.state = new State(root, projects, sandbox, sessions)
  const first = state.addProfile('codex','A')
  const spare = state.addProfile('codex','B')
  state.create('one', first.id)
  const usage = { read: async () => ({windows:[{label:'1w',remaining:80}]}) }
  const calls = []
  const responses = []
  const runner = async (_, bot, job, profile) => {
    calls.push(profile.id)
    const chat = 'bot-' + job.id
    const { socketPath } = auth.openBoundSocket(chat)
    try {
      const request = job.message === 'read' ? {action:'states', entity:'light.desk'}
        : {action:'device', entity:'light.desk', service:'toggle'}
      const socket = createConnection(socketPath)
      socket.write('hass ' + JSON.stringify(request) + '\n')
      let raw = ''
      for await (const chunk of socket) raw += chunk
      responses.push(JSON.parse(raw))
    } finally { auth.closeChatSocket(chat) }
    return profile.id === first.id ? {error:'usage_limit_exceeded'} : {response:'done'}
  }
  const bots = new Bots({state, sessions, sandbox, usage, runner})
  t.after(() => bots.close())
  const id = bots.save({name:'Test', alias:'tester', accounts:[spare.id], grants:['hass:states','hass:devices']})
  const bot = bots.effective(id, bots.addTask(id, taskConfig({name:'Test', project:'one', trigger:'webhook'})))
  auth.mayDiscover = ctx => 'bot-' + bots.running('one')?.id === ctx.chat
  auth.setAuthorizer(request => bots.authorize(request))
  auth.onHassWrite = ctx => {
    const active = bots.running('one')
    if ('bot-' + active.id === ctx.chat) active.hassWrite = true
  }
  async function execute(message) {
    const {jobId} = bots.enqueue(bot, message, 'user')
    for (let i = 0; i < 200; i++) {
      const job = state.db.prepare('SELECT * FROM bot_jobs WHERE id=?').get(jobId)
      if (job.finished && !bots.active.size) return job
      await sleep(10)
    }
    assert.fail('Expected the bot job to finish')
  }
  assert.equal((await execute('read')).status, 'succeeded')
  assert.deepEqual(calls, [first.id, spare.id])
  assert.equal(responses[0].result[0].state, 'on')
  for (const lost of [false,true]) {
    store.lost = lost
    calls.length = 0
    const job = await execute('toggle')
    assert.equal(job.status, 'failed')
    assert.match(job.error, /^UTR-712/)
    assert.deepEqual(calls, [first.id])
  }
  assert.equal(responses[2].result.ok, true)
  assert.match(responses[3].error, /^UTR-707/)
  assert.equal(store.requests.filter(row => row.type === 'call_service').length, 2)
})
