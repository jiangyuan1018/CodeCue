'use strict'
// Secondary controls live in the account sheet or the selected session.
const authNames={in:'已登录',out:'未登录',expired:'登录已过期',missing:'未安装',unsupported:'未提供登录查询',manual:'点击检查',unknown:'状态未知'}
const levels={default:'默认',off:'关闭',none:'关闭',minimal:'极低',low:'低',medium:'中',high:'高',xhigh:'很高',max:'Max',ultra:'Ultra'}
const account=cli=>S.accounts?.[cli]||{}
const installed=cli=>S.cli[cli]?.path
const needsLogin=a=>['out','expired'].includes(a.state)
const unavailable=r=>S.cli[r.cli]?.path===''||needsLogin(account(r.cli))
const accountName=cli=>{
  const a=account(cli)
  if(S.cli[cli]?.path==='')return '未安装'
  if(a.usageRejected)return '本地已登录，额度验证失败'
  if(a.lastIssue?.kind==='expired'&&a.state==='in')return '上次登录失效'
  if(cli==='trae'&&a.state==='in'&&!a.rows?.length)return '本地已登录'
  if(['unsupported','manual'].includes(a.state)&&a.lastSuccess)return '最近执行成功'
  return authNames[a.state]||(a.checking?'检查中':'待检查')
}
function authPill(cli){
  const a=account(cli),tone=needsLogin(a)||a.usageRejected||a.lastIssue||S.cli[cli]?.path===''?'issue':a.state==='in'?'good':''
  return `<span class="authTag ${tone}"><i class="bullet"></i>${esc(accountName(cli))}</span>`
}
// The catalog and ACP can give the same model different display names.
// Keep its raw ID for filtering and all CLI commands.
function modelTitle(r,item){
  if(item.id==='default'||item.name==='Default (recommended)')return '默认模型'
  const name=item.name||item.id
  if(r.cli!=='codex')return name
  const full=/^gpt-\d/i.test(item.id)&&/^\d/.test(name)?'GPT-'+name:name
  return full.replace(/^GPT[- ](\d+(?:\.\d+)?)[- ]/i,'GPT-$1 ')
}
function currentModel(r){
  const m=r.options?.model
  if(m?.value)return modelTitle(r,m.choices?.find(o=>o.id===m.value)||{id:m.value})
  return '选择模型'
}
const effortName=o=>Object.hasOwn(levels,o.id)?levels[o.id]:o.name||o.id
function sessionParts(r){
  if(r.unconfirmed||r.configError)return ['核对设置']
  const {model,effort}=r.options||{}
  if(model?.value){
    const strength=effort?.value&&effort.value!=='default'?effortName(effort.choices?.find(o=>o.id===effort.value)||{id:effort.value}):''
    return [currentModel(r),strength]
  }
  if(r.choiceLabel)return ['预选 · '+r.choiceLabel]
  return [r.configuring?'读取中…':'选择模型']
}
function sessionLabel(r){
  const [model,strength]=sessionParts(r)
  return strength?model+' · '+strength:model
}
function modelButton(r){
  const [model,strength]=sessionParts(r)
  const scope=r.options?.catalog?'预选，派单前核对':r.group?'当前工作区':'本项目'
  const label=displayName(r)+' · '+sessionLabel(r)+'，选择模型与推理强度（'+scope+'）'
  const power=strength?`<span class="modelPower">${esc(strength)}</span>`:''
  return `<button class="modelButton" data-act="configure" ${slot(r.agent)} aria-haspopup="dialog" aria-expanded="false" title="${esc(label)}">${r.configuring?'<i class="spin"></i>':''}<span class="modelName">${esc(model)}</span>${power}${I('down',13)}</button>`
}
function idleRow(r){
  const detail=displayName(r)!==provider(r.cli)?[provider(r.cli),r.role].filter(Boolean).join(' · '):r.role
  return `<button class="person" data-act="talk" ${slot(r.agent)} title="单独发给 ${esc(displayName(r))}">
    ${mark(r.cli,25)}<div class="memberTitle"><b>${esc(displayName(r))}</b>${detail?'<small>'+esc(detail)+'</small>':''}</div></button>
    <button class="authLink" data-act="account" ${slot(r.agent)} title="查看登录与额度">${authPill(r.cli)}</button>
    ${modelButton(r)}${icon('memberOptions','dots','管理 '+displayName(r),r.agent)}`
}
function displayIdle(reset){
  const key='idle-'+lanes.map(r=>r.agent).join()
  if(reset||board.dataset.order!==key){
    board.classList.remove('many')
    board.dataset.order=key
    board.innerHTML=lanes.map(r=>`<div class="lane rosterEntry" id="lane-${esc(r.agent)}"></div>`).join('')||'<div class="rosterEmpty"></div>'
  }
  if(!lanes.length){
    const complete=Object.keys(S.cli).length===S.providers.length
    $('.rosterEmpty').textContent=complete&&!Object.values(S.cli).some(c=>c.path)?
      '没有发现可用的编程 CLI。请先安装 Codex、Claude Code 等支持的 CLI，登录后重新启动 CodeCue。':
      '还没有成员。添加一位，或用语音说「创建一个 Codex」。'
  }
  for(const r of lanes){
    const el=document.getElementById('lane-'+r.agent), html=idleRow(r)
    if(el.lastHTML!==html){el.innerHTML=html;el.lastHTML=html}
    el.classList.toggle('chosen',r.agent===single)
  }
  scrollState()
}
function refreshHeader(){
  const installedCount=Object.values(S.cli).filter(c=>c.path).length
  const problemCount=new Set(lanes.filter(unavailable).map(r=>r.cli)).size
  $('#service').innerHTML=I('account',16)+(S.ready?'账号与额度':'未连接')+(problemCount?'<span class="attention">'+problemCount+'</span>':'')
  $('#service').title='检测到 '+installedCount+' 个本机 CLI，检查登录和额度'
  const welcome=!S.cwd
  const idle=!welcome&&!S.group&&!lanes.some(r=>r.task||r.messages?.some(m=>m.role!=='notice'))
  $('.work').classList.toggle('start',idle)
  $('.work').classList.toggle('welcome',welcome)
  $('#title').textContent=S.group&&lanes.length?titleFor(lanes[0]):idle?'分配任务':'工作台'
  $('#roster-label').textContent='项目成员 · '+S.team.length
  $('.switcher').hidden=welcome||idle||!lanes.length
  $('#add-member').hidden=!!S.group||welcome
  $('#add-here').disabled=!S.ready||S.preparing
  $('.origin').hidden=!S.group
  if(S.group)$('#source').textContent=lanes[0]?.source||''
  $('#source').title=$('#source').textContent
}
const dateTime=ms=>ms?new Date(ms).toLocaleString('zh-CN',{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false}):''
let accountCLI='',returnPicker=null,parkedPlan=null
function openAccounts(cli='',from=null){
  returnPicker=from
  closePicker()
  // Only the account sheet replaces the plan. The picker stays on the plan.
  if(modal.open&&dialog==='plan'){
    parkedPlan={cwd:S.cwd,group:S.group,scroll:$('.dialogbody').scrollTop,nodes:[...modal.childNodes]}
  }
  accountCLI=cli||direct()?.cli||S.providers.find(p=>installed(p.id))?.id||''
  show('accounts',I('account',20)+'账号与额度','<div class="accountGrid"><div id="cliList" class="scroll"></div><div id="cliDetails" class="scroll"></div></div>','',true)
  cmd('accounts')
  if(accountCLI)cmd('accounts',{cli:accountCLI})
  refreshAccounts()
}
function accountRow(id){
  const a=account(id)
  return `<button data-act="accountTab" data-cli="${esc(id)}" class="${accountCLI===id?'selected':''}">${mark(id,21)}
    <span class="memberTitle"><b>${esc(provider(id))}</b><small>${esc(accountName(id))}</small></span>
    ${a.checking?'<i class="spin"></i>':accountCLI===id?I('next',13):''}</button>`
}
function quotaBars(a,cli){
  if(a.checking&&!a.usageAt)return '<p class="reading"><i class="spin"></i>正在向本机 CLI 查询…</p>'
  if(!installed(cli))return '<p>没有找到本机程序。安装完成后重新启动 CodeCue。</p>'
  if(needsLogin(a))return '<p>登录后点击刷新，再查看额度。</p>'
  if(!a.rows?.length)return '<p>'+esc(a.reason||'暂时没有读到额度，请刷新重试。')+'</p>'
  return a.rows.map(row=>{
    const reset=row.resetAt&&row.resetAt<Date.now()?'已到重置时间，请刷新':row.resetAt?dateTime(row.resetAt)+' 重置':'未返回重置时间'
    return `<div class="quotaLine"><div><b>${esc(row.label)}</b><strong>剩余 ${esc(row.remaining)}%</strong></div>
      <div class="track"><i class="${row.remaining<=10?'low':''}" style="width:${Number(row.remaining)}%"></i></div>
      <small>${esc(reset)}</small></div>`
  }).join('')
}
function updateHTML(el,html){
  if(el.lastHTML===html)return
  const top=el.scrollTop
  el.innerHTML=html;el.lastHTML=html;el.scrollTop=top
}
function refreshAccounts(){
  if(!$('#cliDetails'))return
  const cli=accountCLI,a=account(cli),info=S.cli[cli]
  const ids=S.providers.filter(p=>installed(p.id)||p.id===cli||S.team.some(m=>m.cli===p.id)).map(p=>p.id)
  updateHTML($('#cliList'),ids.map(accountRow).join('')||'<p>未检测到 CLI</p>')
  if(!cli){$('#cliDetails').innerHTML='<p>安装本机 CLI 后重新启动 CodeCue。</p>';return}
  const problem=({expired:'最近一次任务提示凭证已过期。请重新登录并刷新。',out:'最近一次任务未通过身份验证。',limit:'最近一次任务提示用量受限。请核对额度。'})[a.lastIssue?.kind]
  const recovery=needsLogin(a)||a.usageRejected||a.lastIssue?.kind==='expired'||a.lastIssue?.kind==='out'
  const copy=a.login&&recovery?`<div class="loginHelp"><p>在终端完成登录，然后刷新。</p>
    <button data-act="copyLogin" title="复制命令"><code>${esc(a.login)}</code>${I('copy',14)}</button></div>`:''
  const path=info?.path?.replace(/^\/Users\/[^/]+\//,'~/')
  const last=a.checkedAt?'检查于 '+time(a.checkedAt):'等待检查'
  updateHTML($('#cliDetails'),`
    <div class="accountHead">${mark(cli,28)}<div class="memberTitle"><b>${esc(provider(cli))}</b><small>${esc(info?.version||'')}</small></div>
      <button data-act="refreshAccount" class="sub" ${a.checking?'disabled':''}>${a.checking?'<i class="spin"></i>':I('replay',14)}刷新</button></div>
    <div class="authPair">${authPill(cli)}<small>${last}</small></div>
    ${a.source?'<div class="originText">'+esc(a.source)+'</div>':''}
    ${problem?'<p class="accountWarn">'+esc(problem)+'</p>':''}${copy}
    ${a.lastSuccess?'<p class="previousSuccess">最近执行成功 · '+esc(dateTime(a.lastSuccess))+'</p>':''}
    <div class="quotaHead"><b>可用额度</b>${a.usageAt?'<small>'+time(a.usageAt)+' 查询</small>':''}</div>
    ${a.usageSource?'<div class="originText">'+esc(a.usageSource)+'</div>':''}
    ${quotaBars(a,cli)}
    ${path?'<p class="binaryPath" title="'+esc(path)+'">'+I('terminal',13)+esc(path)+'</p>':''}
    ${returnPicker?'<button class="sub" data-act="backSettings">'+I('back',14)+'返回模型选择</button>':''}`)
}
const planRoom=id=>{
  const m=member(id)
  return m&&{...defaultRoom(id),...S.rooms.find(r=>r.cwd===S.cwd&&!r.group&&r.agent===id),...m}
}
function resumePlan(){
  const saved=parkedPlan
  parkedPlan=null
  if(!saved||!current(saved))return
  dialog=modal.dataset.page='plan'
  modal.classList.remove('wide')
  modal.replaceChildren(...saved.nodes)
  modal.action=null
  if(!modal.open)modal.showModal()
  refreshPlan()
  $('.dialogbody').scrollTop=saved.scroll
}
document.querySelector('#modal').addEventListener('close',()=>{
  if(modal.open)return
  if(picker?.source==='plan')closePicker()
  resumePlan()
})
function backToPicker(){
  const from=returnPicker
  if(parkedPlan)resumePlan()
  else modal.close()
  if(from&&current(from))openSettings(from.agent,from.source,false)
}
function refreshPlan(){
  for(const el of $$('.planOption')){
    const r=planRoom(el.dataset.a)
    if(!r){el.disabled=true;el.textContent='成员已移出';continue}
    const missing=unavailable(r)
    const choice=r.choiceLabel||r.options?.model?.value||r.configError?sessionLabel(r):'跟随 CLI'
    const name=missing?accountName(r.cli):r.configuring?'确认中…':r.unconfirmed?'请核对设置':choice
    el.title=displayName(r)+' · '+name+'，点开调整'
    el.disabled=S.preparing
    el.classList.toggle('warning',missing||!!r.unconfirmed)
    updateHTML(el,'<span>'+esc(name)+'</span>'+I('down',11))
  }
  if($('#launch')){
    const pending=$$('[data-job]').some(el=>el.value.trim()&&saving(planRoom(el.dataset.job)))
    $('#launch').disabled=S.preparing||pending
    $('#launch').textContent=S.preparing?'正在准备工作区…':pending?'正在确认设置…':'确认分派'
  }
}
function briefQuota(r){
  const a=account(r.cli)
  if(unavailable(r)||a.usageRejected)return accountName(r.cli)
  if(a.checking)return '查询中…'
  if(a.state==='unsupported')return '未提供额度'
  if(a.state==='in'&&a.usageAt&&a.reason&&!a.rows?.length)return '额度未返回'
  const first=a.rows?.[0]
  if(!first||(first.resetAt&&first.resetAt<=Date.now())||Date.now()-a.usageAt>=60000)return ''
  return first.label+' · 剩余 '+first.remaining+'%'
}
function targetQuota(r){
  return '<button data-act="account" class="targetQuota" '+slot(r.agent)+' title="查看账号与额度">'+esc(briefQuota(r)||'查看额度')+I('next',12)+'</button>'
}
function handleControl(act,b,r){
  switch(act){
    case 'accounts':return openAccounts()
    case 'account':return openAccounts(r.cli)
    case 'accountTab':
      accountCLI=b.dataset.cli
      $('#cliDetails').scrollTop=0
      cmd('accounts',{cli:accountCLI});refreshAccounts();return
    case 'refreshAccount':return cmd('accounts',{cli:accountCLI,force:true})
    case 'copyLogin':send('copy',{text:account(accountCLI).login});return toast('已复制登录命令')
    case 'planSettings':case 'configure':{
      if(picker&&pickerAnchor()===b)return closePicker(true)
      const source=act==='planSettings'?'plan':b.closest('#composer')?'composer':'board'
      return withProject(()=>openSettings(b.dataset.a,source))
    }
    case 'backSettings':return backToPicker()
    default:return false
  }
}
