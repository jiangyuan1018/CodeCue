import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,readFile,rm,writeFile,stat} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {ModelCatalogs} from '../engine/catalogs.mjs'
import {catalogFor} from '../engine/session-options.mjs'

const paths={codex:'/bin/codex',claude:'/bin/claude'}
const one={cli:'codex',cwd:'/first',agent:'agent1'}
const two={...one,agent:'agent2'}
const data=id=>({items:[{id,name:id,levels:['low','high']}],configured:id})
async function folder(t){
  const dir=await mkdtemp(join(tmpdir(),'cue-lists-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  return dir
}

test('menu and warmup share a lookup, while project defaults and member selections stay independent',async t=>{
  let count=0
  const lists=new ModelCatalogs(paths,await folder(t),async(_cli,_binary,cwd)=>{count++;return data(cwd)})
  const [first,other]=await Promise.all([lists.warm(one),lists.get(two)])
  assert.equal(count,1)
  assert.equal(other,first)
  const choose=catalogFor('codex',first.data)
  assert.equal(choose({effort:'low'}).effort.value,'low')
  assert.equal(choose().effort.value,'')
  assert.equal((await lists.get({...one,dir:'/worktree'})).data.configured,'/worktree')
  assert.equal(count,2)
  assert.equal((await lists.get(one)).data.configured,'/first')
  await lists.get(two,{force:true})
  assert.equal(count,3)
  assert.equal(lists.supports('missing'),false)
})

test('relaunch uses only the right CLI and project, returns before refresh, then replaces the previous list',async t=>{
  const dir=await folder(t)
  const before=new ModelCatalogs(paths,dir,async()=>data('old'))
  await before.get(one)
  assert.equal((await stat(before.file)).mode&0o077,0)
  const wait=Promise.withResolvers()
  const lists=new ModelCatalogs(paths,dir,()=>wait.promise)
  assert.equal(lists.peek({...one,cwd:'/different'}),undefined)
  assert.equal(new ModelCatalogs({...paths,codex:'/other'},dir).peek(one),undefined)
  const warming=lists.warm(two)
  const old=await lists.get(one)
  assert.equal(old.cached,true)
  assert.equal(old.data.configured,'old')
  wait.resolve(data('updated'))
  await warming
  const current=await lists.get(two)
  assert.equal(current.data.configured,'updated')
  assert.ok(!current.cached)
})

test('expired and malformed files are discarded, a failed refresh cannot erase a good menu',async t=>{
  const dir=await folder(t)
  let value=data('correct')
  const lists=new ModelCatalogs(paths,dir,async()=>value)
  await lists.get(one)
  value={items:[]}
  await assert.rejects(lists.get(one,{force:true}),/模型列表/)
  assert.equal((await lists.get(one)).data.configured,'correct')
  const raw=JSON.parse(await readFile(lists.file,'utf8'))
  raw[0][1].at=Date.now()-25*3600_000
  await writeFile(lists.file,JSON.stringify(raw))
  assert.equal(new ModelCatalogs(paths,dir).peek(one),undefined)
  await writeFile(lists.file,'{')
  assert.equal(new ModelCatalogs(paths,dir).peek(one),undefined)
})

test('a retired provider in an old cache is never queried or written to a new catalog',async t=>{
  const dir=await folder(t)
  const file=join(dir,'model-lists.json')
  const old={cli:'retired',cwd:'/one'}
  const key=JSON.stringify([old.cli,'/bin/retired',''])
  await writeFile(file,JSON.stringify([[key,{data:data('private-model'),at:Date.now()}]]))
  const calls=[]
  const lists=new ModelCatalogs({...paths,retired:'/bin/retired'},dir,async cli=>{calls.push(cli);return data('current')})
  assert.equal(lists.peek(old),undefined)
  await assert.rejects(lists.get(old),/不提供/)
  await lists.get(one)
  assert.deepEqual(calls,['codex'])
  assert.ok(!(await readFile(file,'utf8')).includes('private-model'))
})
