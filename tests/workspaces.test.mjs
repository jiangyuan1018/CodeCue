import {test} from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {applySpace, inspectSpace, prepareSpaces} from '../engine/workspaces.mjs'

async function fixture(t) {
  const root=await realpath(await mkdtemp(join(tmpdir(),'codecue-spaces-')))
  t.after(()=>rm(root,{recursive:true,force:true}))
  const cwd=join(root,'source'), stateDir=join(root,'state')
  await mkdir(cwd)
  const git=(...args)=>execFileSync('git',['-c','core.hooksPath=/dev/null','-c','commit.gpgSign=false',
    '-c','user.name=Test','-c','user.email=test@example.invalid',...args],{cwd,encoding:'utf8'})
  return {cwd,git,root,opts:{cwd,stateDir,id:'round-1',agents:['kimi','codex','claude']}}
}
const read=(dir,name)=>readFile(join(dir,name),'utf8')
const write=(dir,name,data)=>writeFile(join(dir,name),data)
const missing=(dir,name)=>assert.rejects(read(dir,name),{code:'ENOENT'})

test('snapshot keeps unstaged edits and new files without changing Git or sharing the copies',async t=>{
  const {cwd,opts,git}=await fixture(t)
  git('init','-q','--template=')
  await write(cwd,'tracked','committed')
  await write(cwd,'deleted','removed locally')
  git('add','.')
  git('commit','-qm','base')
  await write(cwd,'tracked','staged')
  git('add','tracked')
  await write(cwd,'tracked','unstaged')
  await rm(join(cwd,'deleted'))
  await write(cwd,'new 文件','untracked')
  await write(cwd,'.gitignore','ignored.log\n')
  await write(cwd,'ignored.log','hidden')
  const head=git('rev-parse','HEAD'), index=await readFile(join(cwd,'.git','index'))
  const spaces=await prepareSpaces(opts)
  for(const work of Object.values(spaces)){
    assert.equal(await read(work,'tracked'),'unstaged')
    assert.equal(await read(work,'new 文件'),'untracked')
    await missing(work,'deleted')
    await missing(work,'ignored.log')
  }
  await write(spaces.codex,'tracked','codex')
  assert.equal(await read(spaces.kimi,'tracked'),'unstaged')
  assert.equal(await read(cwd,'tracked'),'unstaged')
  const change=await inspectSpace({...opts,agent:'codex'})
  assert.deepEqual(change.files,['tracked'])
  assert.match(change.diff,/-unstaged/)
  assert.match(change.diff,/\+codex/)
  await applySpace({...opts,agent:'codex'})
  assert.equal(await read(cwd,'tracked'),'codex')
  assert.equal(git('rev-parse','HEAD'),head)
  assert.deepEqual(await readFile(join(cwd,'.git','index')),index)
  await write(spaces.claude,'tracked','claude')
  await assert.rejects(applySpace({...opts,agent:'claude'}),/冲突/)
  assert.equal(await read(cwd,'tracked'),'codex')
})

test('plain folder supports new, edited and deleted files, then another submission',async t=>{
  const {cwd,opts}=await fixture(t)
  for(const d of ['node_modules','build','dist']){
    await mkdir(join(cwd,d))
    await write(cwd,d+'/junk','skip')
  }
  for(const file of ['.env.local','.npmrc','id_rsa','secret.key'])await write(cwd,file,'skip')
  await write(cwd,'remove','old file\n')
  await write(cwd,'edit','original\n')
  const {kimi}=await prepareSpaces(opts)
  for(const file of ['node_modules/junk','build/junk','dist/junk','.env.local','.npmrc','id_rsa','secret.key'])await missing(kimi,file)
  const task={...opts,agent:'kimi'}
  await rm(join(kimi,'remove'))
  await write(kimi,'edit','v1\n')
  await mkdir(join(kimi,'sub'))
  await write(kimi,'sub/new','hello\n')
  assert.deepEqual((await applySpace(task)).files,['edit','remove','sub/new'])
  await missing(cwd,'remove')
  assert.equal(await read(cwd,'sub/new'),'hello\n')
  assert.deepEqual(await inspectSpace(task),{files:[],diff:''})
  await assert.rejects(applySpace(task),/没有可应用/)
  await write(kimi,'edit','v2\n')
  assert.deepEqual((await applySpace(task)).files,['edit'])
  assert.equal(await read(cwd,'edit'),'v2\n')
  await missing(cwd,'.git/HEAD')
})

test('unborn Git works, user conflict prevents all changes',async t=>{
  const {cwd,opts,git}=await fixture(t)
  git('init','-q','--template=')
  await write(cwd,'a','before')
  git('add','a')
  await write(cwd,'z','before')
  const {claude}=await prepareSpaces(opts)
  await write(claude,'a','first')
  await write(claude,'z','second')
  await write(cwd,'z','user')
  await assert.rejects(applySpace({...opts,agent:'claude'}),/冲突.*z/)
  assert.equal(await read(cwd,'a'),'before')
  assert.equal(await read(cwd,'z'),'user')
})

test('reject traversal, symlink destinations and symlink sources',async t=>{
  const {cwd,opts,root}=await fixture(t)
  await assert.rejects(prepareSpaces({...opts,id:'../escape'}),/无效/)
  const {codex}=await prepareSpaces(opts)
  const task={...opts,agent:'codex'}
  await assert.rejects(applySpace({...task,agent:'../kimi'}),/无效/)
  await write(root,'target','original')
  await mkdir(join(codex,'sub'))
  await write(codex,'sub/target','agent')
  await symlink(root,join(cwd,'sub'))
  await assert.rejects(applySpace(task),/符号链接/)
  assert.equal(await read(root,'target'),'original')
  await symlink(join(root,'target'),join(codex,'agent-link'))
  await assert.rejects(inspectSpace(task),/符号链接/)
})

test('approval covers reviewed bytes and refuses a new file created independently',async t=>{
  const {cwd,opts}=await fixture(t)
  const {kimi}=await prepareSpaces(opts)
  const task={...opts,agent:'kimi'}
  await write(kimi,'new.bin',Buffer.from([0,1,2]))
  const expected=await inspectSpace(task)
  await write(kimi,'new.bin',Buffer.from([0,1,23]))
  await assert.rejects(applySpace({...task,expected}),/重新查看/)
  await missing(cwd,'new.bin')
  await write(cwd,'new.bin','created by user')
  await assert.rejects(applySpace(task),/冲突/)
  assert.equal(await read(cwd,'new.bin'),'created by user')
})

test('a later lane can apply disjoint files, preserving the first lane and user edits',async t=>{
  const {cwd,opts}=await fixture(t)
  await write(cwd,'same','before')
  const {codex,claude}=await prepareSpaces(opts)
  await write(codex,'a','one')
  await write(claude,'b','two')
  await write(cwd,'same','user edits')
  for(const agent of ['codex','claude']){
    const expected=await inspectSpace({...opts,agent})
    assert.deepEqual(await applySpace({...opts,agent,expected}),expected)
  }
  assert.equal(await read(cwd,'a'),'one')
  assert.equal(await read(cwd,'b'),'two')
  assert.equal(await read(cwd,'same'),'user edits')
})
