import {execFile} from 'node:child_process'
import {createHash, randomUUID} from 'node:crypto'
import {constants} from 'node:fs'
import {copyFile, cp, lstat, mkdir, open, realpath, rename, unlink} from 'node:fs/promises'
import {dirname, join, relative, sep} from 'node:path'
import {promisify} from 'node:util'
import {validMemberId} from './teams.mjs'

const exec = promisify(execFile)
const clone = constants.COPYFILE_FICLONE | constants.COPYFILE_EXCL
const applying = new Set()
const skipDir = /^(?:\.git|\.hg|\.svn|node_modules|vendor|\.venv|venv|__pycache__|dist|build|\.build|DerivedData|\.next|\.nuxt|target|coverage|\.cache|\.gradle|Pods|\.swiftpm|\.ssh|\.aws|\.gnupg|\.kube)$/i
const secret = /^(?:\.env(?:\..*)?|\.npmrc|\.netrc|\.pypirc|\.git-credentials|\.DS_Store|id_(?:rsa|dsa|ecdsa|ed25519)|credentials(?:\.json)?|secrets?(?:\..*)?|.*\.(?:pem|key|p12|pfx|jks|keystore))$/i

function excluded(parts) {
  return parts.slice(0,-1).some(p=>skipDir.test(p)) ||
    parts.some(p=>!p || p==='.' || p==='..' || p.toLowerCase()==='.git' || secret.test(p))
}

// Redirect all Git writes to private repositories. Never inherit a caller's index.
const gitEnv = {
  ...Object.fromEntries(Object.entries(process.env).filter(([key])=>!key.startsWith('GIT_'))),
  GIT_OPTIONAL_LOCKS:'0', GIT_TERMINAL_PROMPT:'0', LC_ALL:'C'
}
async function git(cwd,args,{original=false,diff=false}={}) {
  const env = original ? gitEnv : {...gitEnv,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null'}
  try {
    return (await exec('git',['-c','core.hooksPath=/dev/null','-c','core.quotePath=false',...args],
      {cwd,env,maxBuffer:64*1024*1024})).stdout
  } catch(e) {
    if(diff && e.code===1)return e.stdout
    throw e
  }
}

const stat = path => lstat(path).catch(e=>{if(e.code!=='ENOENT')throw e})

async function location({cwd,stateDir,id,agent},create=false) {
  if(!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(id) || typeof id!=='string') throw Error('无效的工作区编号')
  if(agent!==undefined && !validMemberId(agent))throw Error('无效的工作区执行者')
  cwd=await realpath(cwd)
  if(create)await mkdir(stateDir,{recursive:true,mode:0o700})
  const state=await realpath(stateDir)
  const project=createHash('sha256').update(cwd).digest('hex').slice(0,24)
  const root=join(state,'workspaces',project+'-'+id)
  if(create) {
    await mkdir(join(state,'workspaces'),{recursive:true,mode:0o700})
    if(await realpath(join(state,'workspaces'))!==join(state,'workspaces'))throw Error('工作区目录不能是符号链接')
    await mkdir(root,{mode:0o700})
    return {cwd,state,root}
  }
  if(!agent)throw Error('缺少工作区执行者')
  const dir=join(root,agent), base=join(dir,'base'), work=join(dir,'project')
  for(const path of [base,work,join(base,'.git')]) {
    if(await realpath(path)!==path)throw Error('工作区目录不能是符号链接')
  }
  return {cwd,state,dir,base,work}
}

// Inspect every component, including missing parents of newly created files.
async function file(root,name,makeParents=false) {
  const parts=name.split('/')
  if(excluded(parts))throw Error('不允许的文件路径 · '+name)
  let path=root
  for(const part of parts.slice(0,-1)){
    path=join(path,part)
    const s=await stat(path)
    if(s && !s.isDirectory())throw Error('路径冲突，不能穿过文件或符号链接 · '+name)
    if(!s && makeParents)await mkdir(path)
  }
  path=join(root,name)
  const s=await stat(path)
  if(s && !s.isFile())throw Error('仅可处理普通文件，不能写入目录或符号链接 · '+name)
  return {path,s}
}

// Use the real repository for the initial inventory only. For plain folders an
// empty, private Git index gives us the same .gitignore semantics, without git init there.
async function inventory(cwd,base,original=false) {
  const args=['ls-files','-z','--cached','--others','--exclude-standard','--','.']
  let output
  if(original) {
    try { output=await git(cwd,args,{original:true}) }
    catch(e) { if(!e.stderr?.includes('not a git repository'))throw e }
  }
  output??=await git(cwd,['--git-dir='+join(base,'.git'),'--work-tree='+cwd,...args])
  return new Set(output.split('\0').filter(name=>!excluded(name.split('/'))))
}

export async function prepareSpaces({cwd,stateDir,id,agents}) {
  if(!agents?.length || new Set(agents).size!==agents.length ||
      agents.some(a=>!validMemberId(a)))throw Error('请指定不同的团队成员。')
  const {cwd:project,state,root}=await location({cwd,stateDir,id},true)
  const first=join(root,agents[0],'base')
  await mkdir(first,{recursive:true})
  await git(first,['init','-q','--template=','--initial-branch=codecue'])
  const names=await inventory(project,first,true)
  const prefix=(relative(project,state)||'workspaces')+sep
  for(const name of names) {
    if(name.startsWith(prefix))continue
    const src=join(project,name), s=await stat(src)
    if(!s?.isFile())continue // deleted paths, symlinks and Git submodules
    if(await realpath(src)!==src)throw Error('快照不能穿过符号链接 · '+name)
    const dest=join(first,name)
    await mkdir(dirname(dest),{recursive:true})
    await copyFile(src,dest,clone)
  }
  // A local commit gives the CLIs a usable diff even in an unborn or non-Git project.
  await git(first,['add','-f','--all','--','.'])
  await git(first,['-c','user.name=CodeCue','-c','user.email=local@codecue.invalid','commit','-q','--allow-empty','-m','CodeCue snapshot'])
  const result={}
  for(const agent of agents){
    const dir=join(root,agent)
    await mkdir(dir,{recursive:true})
    for(const target of [join(dir,'base'),join(dir,'project')]){
      if(target===first)continue
      // macOS cp -cR uses clonefile(2) where possible, with a regular copy fallback.
      if(process.platform==='darwin')await exec('/bin/cp',['-cR',first,target])
      else await cp(first,target,{recursive:true,mode:clone,errorOnExist:true,force:false})
    }
    result[agent]=join(dir,'project')
  }
  return result
}

async function fingerprint({path,s}) {
  if(!s)return null
  const handle=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW)
  const hash=createHash('sha256')
  for await(const chunk of handle.createReadStream())hash.update(chunk)
  return (s.mode&0o777)+'-'+hash.digest('hex')
}

async function compare(space) {
  const {dir,base,work}=space
  const before=await inventory(base,base)
  const after=await inventory(work,base)
  const changes=[]
  for(const name of [...new Set([...before,...after])].sort()){
    const old=await file(base,name),next=await file(work,name)
    const [was,now]=await Promise.all([fingerprint(old),fingerprint(next)])
    if(was===now)continue
    const patch=await git(dir,['diff','--no-index','--no-ext-diff','--no-textconv','--full-index','--',
      was?'base/'+name:'/dev/null',now?'project/'+name:'/dev/null'],{diff:true}) ||
      name+' · 权限 '+(old.s.mode&0o777).toString(8)+' → '+(next.s.mode&0o777).toString(8)+'\n'
    changes.push({name,was,now,patch:patch.replace(/^(diff --git |--- |\+\+\+ ).*$/gm,
      line=>line.replace(/([ab])\/(?:base|project)\//g,'$1/'))})
  }
  return changes
}

function report(changes){
  return {files:changes.map(c=>c.name),diff:changes.map(c=>c.patch).join('')}
}

export async function inspectSpace(options) {
  return report(await compare(await location(options)))
}

async function check(space,change) {
  const current=await file(space.cwd,change.name)
  if(await fingerprint(current)!==change.was)throw Error('原项目有冲突，未覆盖 · '+change.name)
}

async function install(space,change) {
  const {name,now}=change
  await check(space,change)
  const dest=await file(space.cwd,name,!!now), base=await file(space.base,name,!!now)
  if(!now){
    await unlink(dest.path)
    await unlink(base.path)
    return
  }
  const src=await file(space.work,name)
  const tmp=join(dirname(dest.path),'.codecue-'+randomUUID())
  const saved=join(space.dir,'.codecue-'+randomUUID())
  await copyFile(src.path,tmp,clone)
  try {
    if(await fingerprint({path:tmp,s:await stat(tmp)})!==now)throw Error('工作区有新改动，请重新查看 · '+name)
    // Advance only this lane's baseline, using the exact bytes reviewed here.
    await copyFile(tmp,saved,clone)
    await check(space,change)
    if(change.was)await rename(tmp,dest.path)
    else await copyFile(tmp,dest.path,clone)
    await rename(saved,base.path)
  } finally {
    for(const path of [tmp,saved])await unlink(path).catch(e=>{if(e.code!=='ENOENT')throw e})
  }
}

export async function applySpace(options) {
  const space=await location(options)
  if(applying.has(space.cwd))throw Error('该项目正在应用另一组改动')
  applying.add(space.cwd)
  try {
    const changes=await compare(space)
    if(!changes.length)throw Error('没有可应用的改动')
    const result=report(changes), {expected}=options
    if(expected && (expected.diff!==result.diff || JSON.stringify(expected.files)!==JSON.stringify(result.files)))
      throw Error('工作区内容已变化，请重新查看差异。')
    // Check every destination first, so an existing conflict never partially applies.
    for(const change of changes)await check(space,change)
    for(const change of changes)await install(space,change)
    return result
  } finally { applying.delete(space.cwd) }
}
