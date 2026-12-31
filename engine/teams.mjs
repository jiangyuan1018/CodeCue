import {randomUUID} from 'node:crypto'
import {existsSync,readFileSync,writeFileSync,renameSync} from 'node:fs'
import {join} from 'node:path'
import {providers} from './providers.mjs'

const catalog=new Map(providers.map(p=>[p.id,p.name]))
// Keep the original IDs so existing sessions, workspaces and approvals keep their identities.
export const defaultTeam=['codex','claude','kimi'].map(cli=>({id:cli,cli,name:catalog.get(cli),role:''}))
export function initialTeam(paths){
  if(!paths)return defaultTeam
  const installed=defaultTeam.filter(m=>paths[m.cli])
  if(installed.length)return installed
  // Start with an available CLI even if none of the usual providers are installed.
  const first=providers.find(p=>paths[p.id])
  return first?[{id:'agent-'+randomUUID(),cli:first.id,name:first.name,role:''}]:[]
}
export const validMemberId=id=>typeof id==='string' &&
  (defaultTeam.some(m=>m.id===id)||/^agent-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id))
export const memberFromState=s=>({id:s.agent,cli:s.cli||s.agent,name:s.name||catalog.get(s.cli||s.agent),role:s.role||''})
export const memberFields=({name,cli,role})=>({name,cli,role})
const canonical=s=>s.normalize('NFKC').toLowerCase().replace(/\s/g,'')
function identity(name,role,team,except){
  name=String(name??'').trim()
  role=String(role??'').trim()
  if(!name||name.length>24||/[\r\n\t]/.test(name))throw Error('请填写 1 到 24 个字符的单行名称。')
  if(role.length>240)throw Error('职责请控制在 240 个字符内。')
  if(team.some(m=>m.id!==except&&canonical(m.name)===canonical(name)))
    throw Error('已有名为「'+name+'」的成员，请换个名字。')
  return {name,role}
}
function nextName(cli,team){
  const full=catalog.get(cli), base=full.replace(/ (CLI|Code)$/,'')
  let n=team.filter(m=>m.cli===cli).length+1
  let name=n===1?full:base+' '+n
  while(team.some(m=>canonical(m.name)===canonical(name))) name=base+' '+(++n)
  return name
}

// One independent roster per canonical project path. Group rooms store their own
// frozen labels and roles so editing a roster never renames an earlier assignment.
export class Teams {
  constructor(dir,paths){
    this.starter=initialTeam(paths)
    this.file=dir&&join(dir,'teams.json')
    this.projects=new Map(this.file&&existsSync(this.file)?JSON.parse(readFileSync(this.file,'utf8')):[])
  }
  forProject(cwd){
    const project=this.projects.get(cwd)
    if(!project)return {team:this.starter,archived:[]}
    // Keep unsupported providers out of the roster and voice routing after upgrades.
    const supported=m=>catalog.has(m.cli)
    const team=project.team.filter(supported)
    return {team,archived:(project.archived||[]).filter(supported)}
  }
  remember(cwd,history){
    if(this.projects.has(cwd))return
    const team=[...this.starter]
    for(const m of history)if(!team.some(o=>o.id===m.id))team.push(m)
    if(team.length)this.store(cwd,{team,archived:[]})
  }
  store(cwd,value){
    const next=new Map(this.projects)
    next.set(cwd,value)
    if(this.file){
      writeFileSync(this.file+'.tmp',JSON.stringify([...next]),{mode:0o600})
      renameSync(this.file+'.tmp',this.file)
    }
    this.projects=next
  }
  update(cwd,cmd,paths){
    if(!cwd)throw Error('请先选择项目文件夹。')
    const previous=this.forProject(cwd)
    const team=[...previous.team], archived=[...previous.archived]
    const index=team.findIndex(m=>m.id===cmd.agent)
    const changed=[]
    function available(cli){
      if(!catalog.has(cli))throw Error('暂不支持这个 CLI。')
      if(paths&&!paths[cli])throw Error('本机未找到 '+catalog.get(cli)+'，请先安装或检查路径。')
    }
    switch(cmd.action){
      case 'add': {
        const items=cmd.members??[cmd]
        if(!Array.isArray(items)||!items.length)throw Error('请选择要创建的 Agent。')
        for(const item of items){
          const cli=item?.cli
          available(cli)
          const name=String(item.name??'').trim()||nextName(cli,team)
          const member={id:'agent-'+randomUUID(),cli,...identity(name,item.role,team)}
          team.push(member)
          changed.push(member)
        }
        break
      }
      case 'edit': {
        if(index<0)throw Error('成员已移除。')
        const old=team[index]
        if(cmd.cli&&cmd.cli!==old.cli)throw Error('更换 CLI 请新建成员。')
        const member={...old,...identity(cmd.name??old.name,cmd.role??old.role,team,old.id)}
        team[index]=member
        changed.push(member)
        break
      }
      case 'remove':
        if(index<0)throw Error('成员已移除。')
        archived.push(...team.splice(index,1))
        break
      case 'restore': {
        const i=archived.findIndex(m=>m.id===cmd.agent)
        if(i<0)throw Error('没有找到该成员的归档。')
        const member=archived[i]
        identity(member.name,member.role,team)
        archived.splice(i,1)
        team.push(member)
        changed.push(member)
        break
      }
      default:throw Error('未识别的团队操作。')
    }
    this.store(cwd,{team,archived})
    return changed
  }
}
