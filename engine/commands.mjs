import { defaultTeam } from './teams.mjs'
import { providers as catalog } from './providers.mjs'

export const names = {codex:'Codex',claude:'Claude Code',kimi:'Kimi Code'}
const cliNames = {
  codex:['Codex CLI','Codex','Code X','科德克斯','科得克斯','科迪克斯','科戴克斯','扣德克斯','扣得克斯','扣戴克斯','扣迪克斯','扣的克斯','扣的 X','扣得 X','扣德 X'],
  claude:['Claude Code','Claude','克劳德','克洛德','Cloud Code'],
  kimi:['Kimi Code','Kimi CLI','Kimi','基米'],
  doubao:['豆包 CLI','豆包','Doubao CLI','Doubao'],
  gemini:['Gemini CLI','Gemini','杰米尼'],
  opencode:['Open Code','OpenCode CLI','OpenCode'],
  dsh:['dsh','DeepSeek Harness','DeepSeek','深度求索'],
  trae:['TRAE CLI','TRAE','特雷'],
  cursor:['Cursor Agent','Cursor CLI','Cursor'],
  // Desktop products are not aliases of their vendors' coding CLIs.
  doubaowork:['豆包工作','Doubao Work'],
  kimiwork:['Kimi Work']
}
const digits = '零一二三四五六七八九'
const unavailable = label => '当前没有可用的 '+label+' 接口，请在团队设置中查看已接入的 CLI。'
const key = value => value.normalize('NFKC').toLowerCase().replace(/\s+/g,'')
const escape = s => s.replace(/[.*+?^$()|[\]\\]/g,'\\$&').replace(/\s+/g,'\\s*')
const alternatives = labels => [...new Set(labels)].filter(Boolean).sort((a,b)=>b.length-a.length).map(escape).join('|')
const trim = s => s.trim().replace(/^[，,。:\s：、]+|[，,。！？!?\s]+$/g,'')
const clarify = text => ({action:'clarify',text})
const aliases = (id,name) => [name,id,...(cliNames[id]||[])].filter(Boolean)

export function resolveCLI(raw,providers) {
  const label=key(raw)
  return providers?.find(p=>aliases(p.id,p.name).some(a=>key(a)===label))?.id
}

function nicknames({name,cli}) {
  const match = /^(.*?)(?:\s*)([1-9])$/.exec(name)
  if(!match)return [name]
  const [,base,n] = match
  const roots = (cliNames[cli] || []).some(a=>key(a)===key(base)) ? [base,...cliNames[cli]] : [base]
  return [name,...roots.flatMap(root=>[root+' '+n+'号',root+' '+digits[n]+'号',root+' '+digits[n]])]
}

// Resolve an address only inside the speech snapshot. A bare provider name
// cannot stand for the original member once there are multiple instances.
export function resolveAgent(raw,team=defaultTeam) {
  const label = raw.trim().replace(/^[@＠]\s*/,'')
  if(!label)return {agent:''}
  const word = key(label)
  let found=team.filter(m=>key(m.name)===word || (m.id.startsWith('agent-') && m.id===label))
  const provider=Object.keys(cliNames).find(id=>aliases(id).some(a=>key(a)===word))
  const instances=team.filter(m=>m.cli===provider)
  if(!found.length || (key(provider||'')===word && instances.length>1)){
    found=team.filter(m=>nicknames(m).some(name=>key(name)===word))
    if(instances.length)found=instances
  }
  if(found.length===1)return {agent:found[0].id}
  if(found.length>1)return {error:'请点名具体成员，'+label+' 有多个会话，分别是 '+found.map(m=>m.name).join('、')+'。'}
  if(provider==='doubaowork'||provider==='kimiwork')return {error:unavailable(label)}
  return {error:'当前团队没有名为「'+label+'」的成员，请先添加或核对名称。'}
}

export function addresses(source,team=defaultTeam) {
  const labels=alternatives([...team.flatMap(nicknames),...Object.values(cliNames).flat()])
  const matches = new RegExp('(?<![\\w./-])([@＠]\\s*)?('+labels+')(?![\\w./-])','gi')
  return Array.from(source.matchAll(matches),m=>({
    index:m.index,end:m.index+m[0].length,explicit:!!m[1],name:m[2],
    ...resolveAgent(m[2],team)
  }))
}

const createHead=/^(?:(?:麻烦你?|请你?|再|先|帮我|给我|帮忙|为我|同时|另外|并且)\s*)*(?:多开|新开|创建|新建|添加|新增|增加|加上|开设|启动|建|开|加)\s*(?:(\d+|[一二两三四五六七八九十])\s*)?(?:个|位|名|路|台|组|条|份)?\s*(?:新的?)?\s*/i
const kind=/^(?:编程助手|智能体|成员|同事|助手|agents?|实例|会话|窗口|分身|进程)\s*/i
const ordinal=/^(?:另(?:外)?一个|(?:另)?(?:第)?[一二两三四五六七八九十\d]+(?:个|位|名|号))\s*/
const naming=/^(?:名叫|叫做?|命名为|名字(?:是|叫)|取名(?:为)?|称为)\s*/
const role=/^(?:角色|职责|身份)(?:是|为|作为|设为)?\s*[:：]?\s*/
const splitName=/(?=负责|专门|角色|职责|帮我|来做|去做|做|去查|去写|去改|[，,；;。:：])/
const countOf=n=>!n?1:n==='两'?2:n==='十'?10:Number(n)||digits.indexOf(n)
const addError='没听清成员名称或分工，请说「创建两个 Codex，一个叫前端负责页面，一个叫后端负责接口」。'
const providerName=alternatives(Object.values(cliNames).flat())
const byType = new RegExp('^(?:'+providerName+')(?![\\w./-])','i')
const beforeType = new RegExp('^(.+?)的\\s*(?='+providerName+')','i')

function memberDetails(member,phrase) {
  let text=trim(phrase.replace(/^(?:让它|让他|让她|让这个助手|它|他|她)\s*/,''))
  if(naming.test(text)){
    text=text.replace(naming,'')
    const split=text.slice(1).search(splitName)
    member.name=trim(split<0?text:text.slice(0,split+1))
    if(!member.name)return false
    text=split<0?'':trim(text.slice(split+1))
  }
  if(role.test(text))member.role=text.replace(role,'')
  else if(text)member.text=[member.text,text].filter(Boolean).join('，')
  return true
}

// Parse only explicit requests to open assistants. Creation never starts a CLI
// task directly: the desk creates members and offers the jobs as a draft.
function creation(source,team,providers) {
  if(!createHead.test(source))return null
  const members=[], jobs={}
  let batch=[],next=0,current,constraint=''
  const pieces=source.replace(/[，,。;；]\s*(?:请|麻烦你?)?(?:现在|马上|立即)就?(?:创建|开好|添加)(?:吧)?$/,'')
    .replace(/(?<![开建加增启新另再外])(?=一个(?:叫|做|负责|名叫|命名))/g,'，')
    .replace(/(?:再|然后|另外)(?=(?:创建|开|新开|添加|叫|让))/g,'，$&')
    .replace(/(?=(?:另(?:外)?一个|第[一二三四五六七八九十\d]+个))/g,'，')
    .split(/[，,。;；\n]+/).map(trim).filter(Boolean)
  for(let piece of pieces){
    const head=createHead.exec(piece)
    if(head){
      let tail=piece.slice(head[0].length).replace(kind,'')
      const before=beforeType.exec(tail)
      const name=before?trim(before[1].replace(naming,'')):''
      if(before)tail=tail.slice(before[0].length)
      const type=byType.exec(tail)?.[0]
      if(!type){
        if(!members.length)return /(?:智能体|助手|agent|成员)/i.test(piece)?clarify(addError):null
        if(!current)return clarify(addError)
      }else{
        const cli=resolveCLI(type,providers)
        if(!cli)return clarify(unavailable(type))
        const count=countOf(head[1])
        if(count<1||count>32||!Number.isInteger(count)||(name&&count!==1))return clarify(addError)
        batch=Array.from({length:count},()=>({name,cli,role:''}))
        members.push(...batch)
        current=count===1?batch[0]:null
        next=0
        piece=trim(tail.slice(type.length)).replace(kind,'')
        if(!piece)continue
      }
    }
    if(!members.length)return null
    if(/^(?:共同|统一|通用)(?:要求|限制|约束)/.test(piece)){
      constraint=trim(piece.slice(4))
      continue
    }
    if(constraint){constraint+='，'+piece;continue}
    if((members.length>1||Object.keys(jobs).length) && /^(?:请|先|暂时)?(?:只读|不许|不得|禁止|只看不改|(?:不要|别|不)(?:动|更改|改|写|删|提交|推送|修改|执行|运行))/.test(piece)){
      constraint=piece
      continue
    }
    // A user can name both new teammates first and assign them afterwards.
    // Use temporary indexes only for resolution; the desk assigns actual IDs.
    const handoff=/^(?:(?:再|然后|另外|同时)(?:叫|让|请|交给)|让|请|交给)\s*/.exec(piece)?.[0]||''
    if(!naming.test(piece) && !ordinal.test(piece) && !role.test(piece)){
      const target=piece.slice(handoff.length)
      const fresh=members.flatMap((m,i)=>m.name?[{...m,id:'new-'+i}]:[])
      const first=addresses(target,[...team,...fresh])[0]
      if(first?.index===0 && trim(target.slice(first.end))){
        if(first.error)return clarify(first.error)
        const task=trim(target.slice(first.end))
        if(first.agent.startsWith('new-')){
          current=members[Number(first.agent.slice(4))]
          memberDetails(current,task)
        }else{
          current=null
          jobs[first.agent]=[jobs[first.agent],task].filter(Boolean).join('，')
        }
        continue
      }
      if(handoff && !/^(?:让它|让他|让她|让这个助手|请)/.test(piece))return clarify(addError)
    }
    if(/^分别(?:叫|命名为|取名)/.test(piece)){
      const labels=piece.slice(2).replace(naming,'').split(/[、和与]/).map(trim)
      if(labels.length!==batch.length||labels.some(l=>!l))return clarify(addError)
      batch.forEach((m,i)=>m.name=labels[i])
      continue
    }
    if(ordinal.test(piece)){
      const marker=piece.match(ordinal)[0]
      current=batch[next++]
      if(/^第/.test(marker)&&countOf(marker.slice(1,-1))!==next)return clarify(addError)
      piece=trim(piece.slice(marker.length))
    }
    if(!current||!memberDetails(current,piece))return clarify(addError)
  }
  if(!members.length)return null
  return {action:'create',members,text:source,...(Object.keys(jobs).length?{jobs}:{}),...(constraint?{constraint}:{})}
}

export const topics=['quota','login','model','effort','settings','overview','pending','running','blocked']
export function inspection(raw,team=defaultTeam){
  // Keep these phrases narrow. "修复登录状态" and "改进模型选择界面"
  // are coding tasks. Exact queries must never reach a coding prompt.
  let text=trim(raw.replace(/^\s*(?:小\s*[qQ]|Code\s*Cue)[，,\s]*/i,''))
  if(!text||text.length>125)return null
  const shorten=s=>trim(s).replace(/^(?:(?:请问|请你?|帮我|给我|麻烦你?|现在|目前|看一下|看看|看下|查一下|查下|查询|查看|查查|汇报一下|汇报|说说|报告一下|告诉我|问一下|问问|问|打开|设置一下|把|将|给|的)[，,。:：\s]*)+/,'')
  text=shorten(text)
  const a=addresses(text,team).find(m=>!m.index)
  if(a)text=shorten(text.slice(a.end))
  text=text.replace(/\s+/g,'').replace(/(?:一下|了|吗|呢|啊|呀|吧|啦|么)+$/,'')
  function result(field){
    return a?.error?clarify(a.error):{action:'inspect',field,agent:a?.agent||''}
  }
  if(!a){
    text=text.replace(/^有(?=哪些|谁)/,'')
    if(/^(?:大家|所有人|全部|所有助手|所有成员)(?:都)?(?:停一下|停止|停|暂停|取消任务)$/.test(text))
      return clarify('还没有中断任何任务。请点名要停止的成员，或在工作台确认「全部中断」。')
    if(/^(?:谁|哪些(?:人|成员|助手|任务|Agent)?|有没有(?:人|任务)?)(?:还|现在|正在|在|需要|正|等待|等着|等|待)*(?:我|我的|我来)?(?:确认|批准|审批|回复|处理|操作|授权)?$|^(?:待确认|待审批|需要我确认的)(?:任务|请求|列表)?$/i.test(text)&&/等|审批|确认|待|回复|授权/.test(text))return result('pending')
    if(/^(?:谁|哪些(?:任务|人|助手|成员|Agent)?|有没有(?:人|任务)?)(?:还|正在|在|被|又|是|已经)*(?:卡住|卡着|阻塞|卡|堵住|出错|出问题|失败|遇到问题|需要处理)(?:了|的)?$/i.test(text))return result('blocked')
    if(/^(?:谁|哪些(?:任务|人|助手|成员|Agent)?)(?:还|正在|在|是|有)*(?:跑|执行|运行|工作|忙|没跑完|没有完成|没完成)(?:中|着|任务|的)?$|^(?:运行|执行|进行)中的任务$/i.test(text))return result('running')
    if(/^(?:当前|所有|全部|大家|所有人|全体|各个|各位|每个|团队|项目|成员|助手|任务|整体|总|的|都|最新)+(?:进度|进展|状态|怎么样|做得怎么样|在做什么|到哪了|情况|完成情况)(?:如何|怎么样)?$/.test(text))return result('overview')
  }
  if(/^(?:我|还|剩下|剩余|剩|有|多少|可用|当前|账号|账户|用量|本周|可使用|的)*(?:额度|配额|余量|余额|剩余量|限额|用量|quota)(?:还|有|是|剩|剩余|剩下|能用|可用|够|几|多少|多久|什么时候|何时|重置|恢复|用完|没|没有|百分之|的|了|怎么样|如何)*$/i.test(text))return result('quota')
  if(/^(?:账号|账户|当前|是否|已|已经|有没有|还能|成功|本机|我|的)*(?:登录|登陆)(?:了|没|没有|成功|过期|状态|了吗|正常|情况|有效|失效|如何|怎么样|是否|还在)*$/.test(text))return result('login')
  if(/^(?:当前|在|你|正|使用|用|跑|着|的|什么|哪个|哪一个|哪款|是|哪种|现在|了)*(?:模型|模型名称|模型版本|model)(?:是|什么|啥|哪个|哪一个|哪款|叫什么|名字|名称|版本|在用|多少)*$/i.test(text))return result('model')
  if(/^(?:当前|在用|用的|现在|你|使用|的|什么|哪个|多大)*(?:推理强度|推理等级|推理档位|思考强度|思考深度|effort)(?:是|多大|多少|什么|啥|哪个|哪一|哪|几|档位|等级|档|高|低|怎么样)*$/i.test(text))return result('effort')
  if(/^(?:(?:切换|切|换|调|改|调整|设置|选择|更换)(?:一下|个)?(?:模型|推理强度|思考强度|推理档位)|(?:模型|推理强度|推理档位|思考强度)(?:切换|换|调|改|设|选择|选|设置|切|调整))/.test(text)&&!/(界面|功能|组件|逻辑|文件|页面|代码|实现|接口|报错|控件|按钮|样式)/.test(text))return result('settings')
  return null
}


export function parseCommand(raw,team=defaultTeam,providers=catalog) {
  let text = trim(raw.replace(/^\s*(?:小\s*[qQ]|Code\s*Cue)[，,\s]*/i,''))
  const check=inspection(text,team)
  if(check)return check
  const add=creation(text,team,providers)
  if(add)return add
  const remove=/^(?:(?:请|帮我|麻烦|从团队中)\s*)*(?:删除|移除|踢出|删掉|移走|解散)\s*(.+)$/i.exec(text)
  if(remove && (/^(?:成员|助手|智能体|agent)/i.test(remove[1]) || resolveAgent(remove[1],team).agent))
    return clarify('请在「管理团队」中选择要移除的成员。')
  const head = /^(?:(?:只|麻烦|请|帮我|再)?(?:让|叫|用|交给|问问|问一下|问|切到|切换到|切回|转到|给|请)|取消|停止|中断|查一下|查看)/.exec(text)?.[0] ?? ''
  const rest = trim(text.slice(head.length))
  const match=addresses(rest,team)[0]
  let agent = ''
  if (match?.index===0) {
    if(match.error)return clarify(match.error)
    agent=match.agent
    text = trim(rest.slice(match.end)).replace(/^(?:的|帮我)/,'')
    if(/^(?:\d+|[一二三四五六七八九]号)/.test(text) && !/^\s*[，,。:：]/.test(rest.slice(match.end)))
      return clarify('没有找到该编号的成员，请核对名称。')
    text = trim(text.replace(/^(?:插话|补充(?:一下)?)[，,:：\s]+/,''))
    if (/^(?:取消|停止|中断)/.test(head) && /^(?:(?:当前|这个|正在运行的)?任务)?$/.test(text)) text = '取消任务'
    if (!text) return {action:'switch',agent}
  } else if(/^[@＠]/.test(rest) || /(?:让|交给|切回|转到|切到|切换到)$/.test(head))
    return clarify('没有找到点名的成员，请检查名称。')
  if (/^(?:别说了|安静|停止播报|暂停播报|停一下|先停一下|静音|闭嘴)$/.test(text)) return {action:'silence',agent}
  if (/^(?:现在|目前|查一下|查|看看|汇报一下|报告一下|汇报|播报|任务|最新|查看)*(?:进度|进展|状态|做到哪|查到哪|到哪|做完|好了|干到哪|完成|怎么样)(?:儿|里|了|如何|怎么样|吗|没有|没|啦|呢)*$/.test(text)) return {action:'progress',agent}
  if (/^(?:(?:请|先|立即|马上|帮我)?(?:取消|终止|停止|停掉|中断)(?:当前|这个|本轮|这轮)?(?:的)?(?:任务|执行|操作|运行|工作)?|(?:先)?(?:别|不要|停止)(?:再)?(?:写|改|修改|写入)(?:代码|文件)?(?:了)?)$/.test(text)) return {action:'cancel',agent}
  if(/^(?:先)?(?:别|不要)(?:再)?(?:写|改|修改|写入)(?:代码|文件)?(?:了)?[，,。\s]+.+/.test(text)) return {action:'redirect',agent,text}
  const redirect = /^(?:(?:先|马上|立即)?(?:停掉这轮|停止当前任务|中断当前任务|先别改了|别改了|别写了|停掉当前任务)|改为|现在改成)[，,。:：\s]*(.+)$/.exec(text)
  if(redirect) return {action:'redirect',agent,text:/别[改写]/.test(text)?text:trim(redirect[1])}
  const queue = /^(?:做完后|做完再|等这轮结束后|下一轮|排队)[，,。:：\s]*(.+)$/.exec(text)
  if(queue) return {action:'queue',agent,text:trim(queue[1])}
  return {action:'send',agent,text}
}

export function speakable(text,limit=125) {
  return String(text ?? '').replace(/```[\s\S]*?(?:```|$)/g,' 代码见屏幕。')
    .replace(/https?:\/\/\S+/g,'链接见屏幕').replace(/(?:bearer\s+|(?:token|password|api[_-]?key|secret)\s*[=:]\s*)\S+/gi,'已隐藏')
    .replace(/[a-zA-Z0-9_\-+=/]{28,}/g,'').replace(/[#*~>|`]/g,'').replace(/\s+/g,' ').trim().slice(0,limit)
}
