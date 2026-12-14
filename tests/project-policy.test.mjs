import assert from 'node:assert/strict'
import { test } from 'node:test'
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { State } from '../scripts/state.mjs'
import { ProjectPolicy } from '../scripts/project-policy.mjs'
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

test('existing projects keep only the original catalog and revocation survives rename and recreation',async t => {
  const { state,profile,policy,vault } = await setup(t)
  vault.ssh.push({name:'later'})
  await policy.initialize()
  assert.deepEqual(policy.read('old').tools,['github','mcp:catalog','ssh:prod','secret:service'])
  assert.deepEqual(policy.read('new'),{tools:[],skills:[],plugins:[]})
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
  assert.equal(policy.allowed({project:'old', restrictions:[]},'github'),false)
  assert.ok(existsSync(allowed))
})
