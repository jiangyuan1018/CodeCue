import {readFileSync,writeFileSync,renameSync} from 'node:fs'
import {join} from 'node:path'
import {readCodexModels} from './codex-options.mjs'
import {readClaudeModels} from './accounts.mjs'

const minute=60_000
const fresh=5*minute, expires=24*60*minute
const valid=data=>Array.isArray(data?.items)&&data.items.length>0&&data.items.every(o=>
  typeof o?.id==='string'&&o.id&&typeof o.name==='string'&&(!o.levels||Array.isArray(o.levels)))

// These are sanitized lists of choices, never account, quota or session
// snapshots. Project defaults come from Codex config/read and stay scoped.
export class ModelCatalogs {
  entries=new Map()
  pending=new Map()
  constructor(paths,stateDir,read=(cli,path,cwd)=>cli==='codex'?readCodexModels(path,cwd):readClaudeModels(path)){
    this.paths=paths
    this.read=read
    this.file=stateDir&&join(stateDir,'model-lists.json')
    if(!this.file)return
    try{
      for(const [key,{data,at}] of JSON.parse(readFileSync(this.file,'utf8'))){
        const age=Date.now()-at
        if(this.supports(JSON.parse(key)[0])&&age>=0&&age<expires&&valid(data))this.entries.set(key,{data,at,cached:true})
      }
    }catch{} // Missing or unreadable caches never prevent a fresh CLI lookup.
  }
  supports(cli){return ['codex','claude'].includes(cli)&&!!this.paths[cli]}
  key({cli,cwd,dir}){return JSON.stringify([cli,this.paths[cli],cli==='codex'?dir||cwd:''])}
  peek(s){
    const entry=this.entries.get(this.key(s))
    return entry&&Date.now()-entry.at<expires?entry:undefined
  }
  // Warm only on a project selection. No polling, no coding sessions.
  warm(s){
    const key=this.key(s),last=this.peek(s)
    if(last&&!last.cached&&Date.now()-last.at<fresh)return Promise.resolve(last)
    return this.refresh(s,key)
  }
  async get(s,{force=false}={}){
    const key=this.key(s),last=this.peek(s)
    if(force||!last)return this.refresh(s,key)
    if(!last.cached&&Date.now()-last.at<fresh)return last
    this.refresh(s,key).catch(()=>{})
    return {...last,cached:true}
  }
  close(){return Promise.allSettled([...this.pending.values()])}
  refresh(s,key){
    if(!this.supports(s.cli))return Promise.reject(Error('该 CLI 不提供预加载模型列表。'))
    if(this.pending.has(key))return this.pending.get(key)
    const task=this.read(s.cli,this.paths[s.cli],s.dir||s.cwd).then(data=>{
      if(!valid(data))throw Error('本机 CLI 没有返回模型列表，请重新读取或连接会话。')
      const entry={data,at:Date.now()}
      this.entries.delete(key)
      this.entries.set(key,entry)
      if(this.entries.size>16)this.entries.delete(this.entries.keys().next().value)
      if(this.file)try{
        writeFileSync(this.file+'.tmp',JSON.stringify([...this.entries]),{mode:0o600})
        renameSync(this.file+'.tmp',this.file)
      }catch{} // Memory is sufficient when the cache directory isn't writable.
      return entry
    }).finally(()=>this.pending.delete(key))
    this.pending.set(key,task)
    return task
  }
}
