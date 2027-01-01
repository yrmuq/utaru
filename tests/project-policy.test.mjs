import assert from 'node:assert/strict'
import { test } from 'node:test'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { createConnection } from 'node:net'
import { createInterface } from 'node:readline'
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { State } from '../scripts/state.mjs'
import { ProjectPolicy } from '../scripts/project-policy.mjs'
import { SharedAuth } from '../scripts/shared-auth.mjs'
import { Plugins } from '../scripts/plugins.mjs'
import { filesystemArgs } from '../scripts/sandbox.mjs'

async function setup(t) {
  const root = mkdtempSync(join(tmpdir(),'utaru-policy-'))
  const projects = join(root,'projects')
  const shared = { projects, skills:join(root,'skills'), plugins:join(root,'plugins') }
  for (const dir of Object.values(shared)) mkdirSync(dir)
  const state = new State(root,projects,{shared,metadata:async () => []},{list:() => [],forProject:() => false})
  t.after(() => { state.db.close(); rmSync(root,{recursive:true,force:true}) })
  const profile = state.addProfile('codex','Tester').id
  state.create('old',profile)
  const items = [{name:'first',path:join(shared.skills,'first','SKILL.md')}]
  const skills = { list:async () => items, current:() => items }
  const vault = { github:{connected:true},mcp:[{name:'catalog'}],ssh:[{name:'prod'}],secrets:[{name:'service'}] }
  const integrations = { status:async () => vault, keys:() => ['github','mcp:catalog','ssh:prod','secret:service'] }
  const plugins = new Plugins(state,shared.plugins,root)
  plugins.refresh = async () => {}
  plugins.entries = [{id:'rules',name:'Rules',rules:'POLICY RULE'}]
  const alerts = []
  const policy = shared.policy = new ProjectPolicy(state,integrations,skills,plugins,{notify:async event => alerts.push(event)})
  await policy.initialize()
  state.create('new',profile)
  return { state, vault, skills, shared, plugins, profile, policy, alerts }
}

test('stale settings cannot regrant access on a replacement Home Assistant connection', async t => {
  const { policy, vault } = await setup(t)
  const home = policy.integrations.hass = { generation: 'first' }
  vault.hass = { tools: [{ key: 'hass:devices', name: 'Devices' }] }
  const value = await policy.validate({ tools: ['hass:devices'] })
  const old = policy.revision(policy.read('new'))
  const check = revision => policy.checkRevision('new', value, revision)
  check(old)
  policy.change('new', value)
  const withGrant = policy.revision(policy.read('new'))
  assert.throws(() => check(old), { code:'UTR-713' })
  policy.revoke('hass:devices')
  home.generation = 'second'
  for (const revision of [undefined, old, withGrant]) {
    assert.throws(() => check(revision), { code:'UTR-713' })
  }
  assert.deepEqual(policy.read('new').tools, [])
  check(policy.revision(policy.read('new')))
  policy.checkRevision('new', {tools:['github']})
})

test('existing projects keep only the original catalog and revocation survives rename and recreation',async t => {
  const { state,profile,policy,vault } = await setup(t)
  vault.ssh.push({name:'later'})
  await policy.initialize()
  assert.deepEqual(policy.read('old').tools,['github','mcp:catalog','ssh:prod','secret:service'])
  assert.deepEqual(policy.read('new'),{tools:[],skills:[],plugins:[],skillsWrite:false,pluginsWrite:false})
  await assert.rejects(policy.validate({tools:['mcp:unknown']}),{code:'UTR-646'})
  state.addProjectPermission('old','vault:github','*','GitHub')
  state.addProjectPermission('old','vault:mcp','catalog:*','MCP · catalog')
  policy.change('old',await policy.validate({tools:['ssh:later']}))
  assert.equal(state.hasProjectPermission('old','vault:github','*'),false)
  assert.equal(state.hasProjectPermission('old','vault:mcp','catalog:*'),false)
  await state.mutate('rename','old','renamed')
  assert.deepEqual(policy.read('renamed').tools,['ssh:later'])
  await state.mutate('delete','renamed','renamed')
  state.create('renamed',profile)
  assert.deepEqual(policy.read('renamed').tools,[])
})

test('security limits combine denied tools per chat, redact details, group alerts and preserve unseen records',async t => {
  const { policy,profile,alerts,state } = await setup(t)
  assert.deepEqual(policy.settings(),{retention:90,notify:false,stop:false,attempts:3,minutes:10})
  assert.throws(() => policy.configure({attempts:-1}))
  policy.configure({notify:true,stop:true})
  const info = { id:'first',profile,project:'new',chat:'chat' }
  let stopped = 0, prompts = 0
  const scope = { info, stop:() => stopped++, ask:() => { prompts++;return true } }
  const gh = {kind:'vault:github',signature:'pr view',title:'GitHub',text:'private'}
  const ssh = {kind:'vault:ssh',signature:'prod password',title:'SSH · prod',text:'private'}
  const other = { ...scope,info:{...info,chat:'another'} }
  assert.equal(await policy.authorize(scope,gh),false)
  assert.equal(await policy.authorize(other,ssh),false)
  assert.equal(await policy.authorize(scope,gh),false)
  assert.equal(alerts.length,2)
  assert.equal(stopped,0)
  assert.equal(await policy.authorize(scope,ssh),false)
  assert.equal(stopped,1)
  assert.equal(alerts.at(-1).stopped,true)
  assert.equal(prompts,0)
  assert.equal(policy.unread(),5)
  const data = policy.journal({})
  assert.doesNotMatch(JSON.stringify(data),/private|password/)
  assert.equal(data.events[0].stopped,1)
  assert.equal(policy.journal({tool:'github'}).events.length,2)
  await policy.authorize(other,gh)
  policy.journal({action:'read',through:data.latest})
  assert.equal(policy.unread(),1)
  policy.journal({action:'clear',through:data.latest})
  assert.equal(policy.journal({}).events.length,1)
  state.db.exec('UPDATE security_events SET at=1')
  policy.prune()
  assert.equal(policy.unread(),0)
  const allowed = { ...scope,info:{...info,project:'old',stopped:false} }
  assert.equal(await policy.authorize(allowed,gh),true)
  assert.equal(prompts,1)
  assert.equal(await policy.authorize({ ...allowed, ask:() => { policy.revoke('github');return true } },gh),false)
})

test('MCP discovery stays visible without counting as a denied call or triggering a stop', { timeout: 5000 }, async t => {
  const { state, policy, profile, alerts } = await setup(t)
  policy.configure({ notify:true, stop:true, attempts:1 })
  const upstream = []
  const server = createServer(async (req, res) => {
    if (req.method !== 'POST') return res.writeHead(405).end()
    let body = ''
    for await (const chunk of req) body += chunk
    const { method, id } = JSON.parse(body)
    upstream.push(method)
    const result = method === 'server/discover'
      ? { serverInfo:{name:'fixture',version:'1'}, capabilities:{tools:{}}, supportedVersions:['2026-07-28'] }
      : { tools:[{ name:'run_workflow', inputSchema:{type:'object'} }] }
    res.writeHead(200, { 'Content-Type':'application/json' }).end(JSON.stringify({ jsonrpc:'2.0', id, result }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const auth = new SharedAuth(join(state.data,'auth'), join(state.data,'r'), { close() {} })
  t.after(() => { auth.close(); server.closeAllConnections(); server.close() })
  auth.add({ name:'fixture', kind:'remote', url:'http://127.0.0.1:' + server.address().port }, 'https://utaru.example')
  const info = { id:'test', profile, project:'new', chat:'chat' }
  let stops = 0
  auth.mayDiscover = (_,key) => policy.allowed(info,key)
  auth.setAuthorizer(request => policy.authorize({ info, stop:() => stops++ },request))
  const socket = createConnection(auth.openBoundSocket(info.id).socketPath)
  const lines = createInterface({input:socket})[Symbol.asyncIterator]()
  socket.write('remote fixture\n')
  async function rpc(id, method, params = {}) {
    socket.write(JSON.stringify({ jsonrpc:'2.0', id, method, params }) + '\n')
    return JSON.parse((await lines.next()).value)
  }
  assert.equal((await rpc(1,'server/discover')).result.serverInfo.name,'fixture')
  assert.equal((await rpc(2,'tools/list')).result.tools[0].name,'run_workflow')
  assert.equal(policy.unread(),0)
  assert.equal(alerts.length,0)
  assert.equal(stops,0)
  assert.match((await rpc(3,'tools/call',{name:'run_workflow'})).error.message,/UTR-647/)
  assert.deepEqual(upstream,['server/discover','tools/list'])
  assert.equal(stops,1)
  assert.equal(alerts.length,1)
  assert.deepEqual(policy.journal({}).events.map(e => [e.tool,e.operation,e.stopped]), [
    ['mcp:fixture','run_workflow',1], ['mcp:fixture','run_workflow',0],
  ])
})

test('sandbox grants individual skill files only, blocks nested skills and limits plugin overrides',async t => {
  const { policy,shared,plugins } = await setup(t)
  const folder = join(shared.skills,'first')
  mkdirSync(join(folder,'nested'),{recursive:true})
  mkdirSync(join(shared.plugins,'rules'))
  for (const f of ['SKILL.md','support','nested/SKILL.md']) writeFileSync(join(folder,f),'stuff')
  symlinkSync(join(folder,'nested/SKILL.md'),join(folder,'alias'))
  const args = project => filesystemArgs({ shared,home:'/private',runtime:'/run',project })
  assert.ok(!args('old').includes(shared.skills))
  assert.ok(!args('new').includes(join(folder,'SKILL.md')))
  assert.ok(args('old').includes(join(folder,'SKILL.md')))
  assert.ok(args('old').includes(join(folder,'support')))
  assert.ok(!args('old').some(path => path?.includes('nested') || path?.endsWith('/alias')))
  assert.ok(!args('new').includes(shared.plugins))
  const allowed = plugins.snapshot('old')
  assert.match(readFileSync(allowed,'utf8'), /POLICY RULE/)
  const blocked = plugins.snapshot('new',{rules:true})
  assert.doesNotMatch(readFileSync(blocked,'utf8'), /POLICY RULE|SKILL\.md/)
  assert.match(readFileSync(blocked,'utf8'), /ssh:prod/)
  assert.match(readFileSync(blocked,'utf8'), /\/shared\/public\/new\/filename/)
  assert.match(readFileSync(blocked,'utf8'), /\/shared\/private\/new/)
  assert.doesNotMatch(policy.instructions('new', { bot: true }), /\/shared\/private/)
  assert.match(policy.instructions('new', { bot: true, privateFiles: true }), /\/shared\/private\/new/)
  assert.equal(policy.allowed({project:'old', restrictions:[]},'github'),false)
  assert.ok(existsSync(allowed))
})

test('project skillsWrite and pluginsWrite grant full directory write access only to interactive writable sessions and preserve skill grants across path changes', async t => {
  const { state, policy, shared, profile } = await setup(t)
  const firstDir = join(shared.skills, 'first')
  mkdirSync(firstDir, { recursive: true })
  writeFileSync(join(firstDir, 'SKILL.md'), '---\nname: first\n---\n')
  mkdirSync(join(shared.plugins, 'rules'), { recursive: true })

  // Enable skillsWrite and pluginsWrite on 'new' project.
  const validated = await policy.validate({ skills: [join(firstDir, 'SKILL.md')], plugins: ['rules'], skillsWrite: true, pluginsWrite: true })
  policy.change('new', validated)
  assert.equal(policy.read('new').skillsWrite, true)
  assert.equal(policy.read('new').pluginsWrite, true)

  // Interactive writable session gets --write on /skills and /plugins.
  const writableArgs = filesystemArgs({ shared, home: '/private', runtime: '/run', project: 'new', writable: true })
  const hasWrite = target => writableArgs.some((arg, i) => arg === '--write' && writableArgs[i + 1] === target)
  assert.equal(hasWrite(shared.skills), true)
  assert.equal(hasWrite(shared.plugins), true)
  assert.match(policy.instructions('new', { writable: true }), /\/skills/)
  assert.match(policy.instructions('new', { writable: true }), /\/plugins/)

  // Read-only sessions and bots never receive write access to /skills or /plugins.
  for (const opts of [{ writable: false }, { writable: true, bot: true }]) {
    const args = filesystemArgs({ shared, home: '/private', runtime: '/run', project: 'new', ...opts })
    assert.equal(args.some((arg, i) => arg === '--write' && (args[i + 1] === shared.skills || args[i + 1] === shared.plugins)), false)
    assert.doesNotMatch(policy.instructions('new', opts), /write access is enabled/)
  }

  // writerUids reports the profile UID bound to 'new'.
  const expectedUid = state.profile(profile).uid
  const writers = policy.writerUids()
  assert.equal(writers.skills.has(expectedUid), true)
  assert.equal(writers.plugins.has(expectedUid), true)

  // Reconcile preserves skill grant when a skill folder is replaced at a different path with the same YAML name.
  rmSync(firstDir, { recursive: true, force: true })
  const movedDir = join(shared.skills, 'first-v2')
  mkdirSync(movedDir, { recursive: true })
  const movedPath = join(movedDir, 'SKILL.md')
  writeFileSync(movedPath, '---\nname: first\n---\n')
  policy.reconcileSkills([{ name: 'first', path: movedPath }])
  assert.deepEqual(policy.read('new').skills, [movedPath])
  assert.deepEqual(policy.read('old').skills, [movedPath])
})
