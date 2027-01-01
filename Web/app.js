'use strict'
const $=q=>document.querySelector(q), $$=q=>Array.from(document.querySelectorAll(q))
const modes={system:'系统听写',seeduplex:'豆包实时',minicpm:'MiniCPM-o 5.5'}
const phase={idle:'待命',opening:'连接中',running:'执行中',permission:'待确认',waiting:'排队中',done:'已结束',failed:'失败',cancelling:'中断中',cancelled:'已中断',unknown:'待核实'}
const esc=v=>String(v??'').replace(/[&<>"']/g,t=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[t])
const shorten=(v,n=48)=>v?.length>n?v.slice(0,n)+'…':v
const basename=v=>v.split('/').pop()||v
const time=at=>new Date(at).toLocaleTimeString('zh-CN',{hour12:false})
const busy=r=>['opening','running','permission','waiting','cancelling'].includes(r?.phase)
const mic=$('#voice'), input=$('#input'), modal=$('#modal'), pop=$('#popover'), board=$('#board')
const send=(type,extra={})=>window.webkit.messageHandlers.codecue.postMessage({type,...extra})
const cmd=(op,extra={})=>send('board',{op,cwd:S.cwd,group:S.group,...extra})
const identity=r=>({agent:r.agent,task:r.task,...(r.key&&{key:r.key})})
const active=(op,r,extra={})=>cmd(op,{...identity(r),...extra})
let wantPlan=false, teamIntent, S,audio={},lanes=[],groups=[],mode='parallel',focus='',single='',method='',dialog='',draft,toastTimer
let submission
const room=a=>lanes.find(r=>r.agent===a)
const current=r=>r.cwd===S.cwd&&r.group===S.group
const member=id=>S.team.find(m=>m.id===id)
const provider=id=>S.providers.find(p=>p.id===id)?.name||id
const displayName=r=>r?.name||provider(r?.cli||r?.agent)||''
const nameOf=a=>displayName(room(a)||member(a))
const logo=(a,s)=>mark((room(a)||member(a))?.cli||a,s)
const label=(a,s)=>logo(a,s)+esc(nameOf(a))
const titleTag=r=>[provider(r.cli),r.role].filter(Boolean).join(' · ')
const defaultRoom=agent=>({agent,cwd:S.cwd,group:'',task:'',phase:'idle',messages:[],queue:[]})
const direct=()=>room(single)||room(S.agent)||lanes[0]
const slot=(a='')=>a?`data-a="${esc(a)}"`:''
const icon=(act,i,title,a)=>`<button class="icon" data-act="${act}" ${slot(a)} title="${esc(title)}" aria-label="${esc(title)}">${I(i)}</button>`
function toast(text){
  $('#toast').textContent=text;$('#toast').classList.add('show')
  clearTimeout(toastTimer);toastTimer=setTimeout(()=>$('#toast').classList.remove('show'),Math.min(11000,Math.max(3000,String(text).length*120)))
}
function titleFor(r){
  if(!r.group)return '原项目会话'
  return shorten((r.title||r.jobTitle||r.source||'并行任务').split(/[\n。；]/)[0],36)
}
function indexGroups(){
  const data=new Map()
  for(const r of S.rooms){
    if(!r.group&&!r.started&&!r.permission&&!r.task)continue
    if(!r.group&&r.cwd===S.cwd&&!member(r.agent))continue
    const k=JSON.stringify([r.cwd,r.group])
    const entry=data.get(k)||{...r,active:false,at:0}
    entry.active||=busy(r)
    if(r.permission){entry.permission=r.permission;entry.agent=r.agent}
    entry.at=Math.max(entry.at,r.started||r.created||0)
    if(!entry.title&&r.title)entry.title=r.title
    if(!entry.jobTitle&&r.jobTitle)entry.jobTitle=r.jobTitle
    data.set(k,entry)
  }
  if(S.cwd&&!data.has(JSON.stringify([S.cwd,''])))data.set('base',defaultRoom(S.team[0]?.id||''))
  groups=[...data.values()].sort((a,b)=>(b.at||0)-(a.at||0))
}
function navigation(){
  $('#pending').textContent=S.rooms.filter(r=>r.permission).length||''
  const buttons=arr=>arr.map(g=>`<button class="${current(g)?'selected':''}" data-act="group" data-idx="${groups.indexOf(g)}" title="${esc(g.cwd+'\n'+(g.source||'原项目会话'))}">${g.permission?I('lock',14):g.active?'<i class="spin"></i>':I(g.group?'clock':'folder',15)}<span>${esc(titleFor(g))}</span></button>`).join('')
  const running=groups.filter(g=>g.active), recent=groups.filter(g=>g.group&&!g.active&&g.cwd===S.cwd)
  $('#taskNav').innerHTML=(running.length?`<h4>进行中　${running.length}</h4>${buttons(running)}`:'')+
    (S.cwd?'<h4>当前项目</h4>'+buttons(groups.filter(g=>!g.active&&!g.group&&g.cwd===S.cwd)):'<h4>项目</h4><button data-act="pick">'+I('folder')+'选择项目<kbd>⌘ O</kbd></button>')+
    (recent.length?'<h4>最近任务</h4>'+buttons(recent):'')
}
function duration(r){
  if(!r.started)return ''
  const t=Math.floor(Math.max(0,(r.ended||(busy(r)?Date.now():r.started))-r.started)/1000)
  return [Math.floor(t/60),t%60].map(n=>String(n).padStart(2,'0')).join(':')
}
function status(r){
  const color=({failed:'error',unknown:'error',done:'done',permission:'wait',waiting:'wait',running:'running'})[r.phase]||''
  return `<span class="status ${color}"><i class="bullet"></i>${phase[r.phase]||'待核实'}</span>`
}
function line(m,r){
  const stamp=`<time class="clock">${time(m.at)}</time>`
  if(m.role==='tool'){
    const done=m.status==='已完成', failed=m.status==='失败'
    const original=m.name||m.text
    const dir=r.dir||r.cwd
    const path=original.slice(original.indexOf('/'))
    const label=path.startsWith('/')&&path.length>40&&dir?.startsWith(path)
      ?original.slice(0,original.indexOf('/')).replace(/['"]$/,'')+'工作区路径…'
      :dir?original.replaceAll(dir+'/',''):original
    return `<div class="step">${done?'<span class="ok">'+I('check',14)+'</span>':failed?I('alert',14):I('terminal',14)}<span class="label" title="${esc(original)}">${esc(shorten(label,130))}${m.name&&!done?' · '+esc(m.status):''}</span>${stamp}</div>`
  }
  if(m.role==='notice'||m.role==='error')return `<div class="note ${m.role}">${esc(m.text)}</div>`
  if(m.role==='user')return `<div class="bubble mine"><b>你</b>　${esc(m.text)}</div>`
  const body=esc(m.text).split('```').map((part,i)=>i%2?'<pre class="code">'+part+'</pre>':part.replace(/\*\*([^\n*]+)\*\*/g,'<b>$1</b>').replace(/`([^`\n]+)`/g,'<code>$1</code>')).join('')
  return `<div class="bubble">${body}<div class="rowtools" data-id="${esc(m.id)}">${stamp}${icon('quote','message','引用回复',r.agent)}${icon('copy','copy','复制回复',r.agent)}</div></div>`
}
function emptyLane(r){
  const problem=unavailable(r)
  return `<div class="emptyLane">${problem?I('alert',18):I('message',18)}
    <p>${problem?esc(accountName(r.cli)):esc(shorten(r.role||'还没有任务',60))}</p>
    ${problem?'<button class="sub" data-act="account" '+slot(r.agent)+'>查看账号</button>':''}</div>`
}
function lane(r){
  const a=r.agent, cli=S.cli[r.cli], first=r.messages.find(m=>m.role==='user'), job=r.jobTitle||first?.text
  const title=job?shorten(job,110):!cli?'正在检测本机 CLI':!cli.path?'未找到本机程序':''
  const meta=[duration(r)&&`<span data-time="${esc(a)}">${duration(r)}</span>`,r.group?'独立工作区':S.cwd?'原项目':''].filter(Boolean).join('<span class="sep">·</span>')
  const stream=r.messages.filter(m=>m!==first||!job||!first.text.startsWith(job)).map(m=>line(m,r)).join('')
  const waiting=busy(r)&&!r.permission?`<div class="step"><i class="spin"></i><span class="label">${esc(r.activity)}</span></div>`:''
  const prompt=r.permission?`<div class="approve"><p>${I('lock',15)}${esc(shorten(r.permission.title,45))}</p><button class="primary" data-act="permission" ${slot(a)}>查看请求</button></div>`:''
  const queued=r.queue.length?`<div class="queue">${I('clock',13)}<span title="${esc(r.queue.join('\n'))}">${r.queue.length} 条待发送 · ${esc(r.queue[0])}</span>${icon('unqueue','x','移除第一条',a)}</div>`:''
  const actions=`<div class="actions"><button data-act="talk" ${slot(a)}>${I('message',14)}${busy(r)?'插话':job?'继续':'下达任务'}</button>
    ${r.group&&!busy(r)?`<button data-act="inspect" ${slot(a)}>${I('code',15)}改动</button>`:''}
    <div class="spacer"></div>${busy(r)?icon('cancel','stop','中断本轮',a):!r.group&&job?icon('reset','reset','新建会话',a):''}
    ${job?icon('progress','volume','听取进度',a):''}${icon('expand',focus?'columns':'expand',focus?'返回并排':'展开',a)}</div>`
  const detail=[displayName(r)===provider(r.cli)?'':provider(r.cli),job?r.role:''].filter(Boolean).join(' · ')
  const action=S.cwd&&!S.group?icon('memberOptions','dots','管理 '+displayName(r),a):''
  return `<div class="topline">${logo(a)}<div class="memberTitle" title="${esc([displayName(r),titleTag(r)].filter(Boolean).join(' · '))}"><b>${esc(displayName(r))}</b>${detail?'<small>'+esc(detail)+'</small>':''}</div>${status(r)}${action}</div>
    <div class="sessionRibbon">${modelButton(r)}${unavailable(r)||account(r.cli).lastIssue?`<button class="authLink" data-act="account" ${slot(a)}>查看账号</button>`:''}</div>
    <div class="body scroll">${job||title?`<h3 class="job" title="${esc(job)}">${esc(title)}</h3><div class="meta">${meta}</div>`:emptyLane(r)}
    ${r.phase==='failed'?`<button class="sub retryDraft" data-act="retryDraft" ${slot(a)}>${I('pen',13)}重新编辑任务</button>`:''}
    ${job&&job.length>110?`<details><summary>完整任务</summary>${esc(job)}</details>`:''}
    <div class="stream">${stream}${waiting}</div></div>${prompt}${queued}${actions}`
}
function showLane(id){
  const el=document.getElementById('lane-'+id)
  if(el)el.scrollIntoView({block:'nearest',inline:'nearest'})
}
function scrollState(){
  const extent=board.scrollWidth-board.clientWidth
  $('#lane-scroll').hidden=extent<2
  $('#prev-lane').disabled=board.scrollLeft<2
  $('#next-lane').disabled=board.scrollLeft>=extent-2
}
new ResizeObserver(scrollState).observe(board)
board.addEventListener('scroll',scrollState)
function renderBoard(reset=false){
  if($('.work').classList.contains('start'))return displayIdle(reset)
  const view=!S.cwd?[]:focus?lanes.filter(r=>r.agent===focus):lanes
  if(!view.length){
    board.classList.remove('many')
    board.dataset.order=''
    board.style.setProperty('--count',1)
    board.innerHTML=S.cwd?(S.group?'<div class="empty">正在读取任务…</div>':
      `<div class="empty">${I('users',29)}<h3>为这个项目添加第一位 Agent</h3><p>选择本机 CLI，或开麦说「${createExample}」。</p><button class="secondary" data-act="addMember">${I('plus')}添加 Agent</button></div>`):
      `<div class="empty">${I('folder',29)}<h3>${S.restoringProject?'正在恢复项目':'选择一个项目'}</h3><p>${S.restoringProject?'如果 macOS 正在询问文件夹权限，请先确认。你也可以先在右上角查看账号与额度。':Object.values(S.cli).some(c=>c.path)?'已找到 '+Object.values(S.cli).filter(c=>c.path).length+' 个本机 CLI。选择文件夹后，再为这个项目分配任务。':'可以在右上角查看本机 CLI 和登录情况。'}</p><button class="primary" data-act="pick">${I('folderOpen')}选择项目</button></div>`
    scrollState()
    return
  }
  const timeline=mode==='timeline'
  board.style.setProperty('--count',timeline?1:view.length||1)
  const ids=timeline?['timeline']:view.map(r=>r.agent)
  const changed=reset||board.dataset.order!==ids.join()
  if(changed){
    board.classList.toggle('many',ids.length>3)
    board.dataset.order=ids.join()
    board.innerHTML=ids.map(id=>`<div id="lane-${esc(id)}" class="${timeline?'timeline scroll':'lane'}"></div>`).join('')
  }
  for(const id of ids){
    const el=document.getElementById('lane-'+id), scroll=timeline?el:el.querySelector('.body')
    const pos=scroll?.scrollTop||0, running=timeline?view.some(busy):busy(room(id))
    // Follow live output through its final update. Reopened history starts at the task.
    const follow=(running||el.wasRunning)&&(!scroll||scroll.scrollHeight-pos-scroll.clientHeight<48)
    el.wasRunning=running
    const html=timeline?view.flatMap(r=>r.messages.map(m=>({...m,a:r.agent}))).sort((a,b)=>a.at-b.at).map(m=>
      `<button class="timeline-row" data-act="expand" ${slot(m.a)}><time>${time(m.at)}</time>${logo(m.a,19)}<b>${esc(nameOf(m.a))}</b><span>${esc(shorten(m.text,550))}</span>${I('next',13)}</button>`).join('')||'<p class="idle">执行记录会按发生时间排列。</p>':lane(room(id))
    if(el.lastHTML===html)continue
    const details=el.querySelector('details')?.open
    el.innerHTML=html;el.lastHTML=html
    if(details&&el.querySelector('details'))el.querySelector('details').open=true
    const next=timeline?el:el.querySelector('.body')
    next.scrollTop=follow?(next.scrollHeight-next.clientHeight>35?next.scrollHeight:0):pos
  }
  if(changed){
    if(reset)board.scrollLeft=0
    scrollState()
  }
}
setInterval(()=>{for(const el of $$('[data-time]')){const r=room(el.dataset.time);if(r&&busy(r))el.textContent=duration(r)}},1000)
const methodNames={send:'同轮插话',queue:'下一轮发送',redirect:'中断后补充'}
function chooseMethod(r){
  return method||(r?.steer&&r.phase==='running'?'send':'queue')
}
const shareActive=()=>!!S.shareStage&&S.shareStage!=='off'
function renderComposer(){
  const r=direct(), a=r?.agent||S.agent
  $('#to').innerHTML=(single?logo(a,16)+'<span>'+esc(nameOf(a))+'</span>':I('users',15)+'自动分派')+I('down',12)
  $('#to').title=r?(single?'当前插话目标 · ':'没有点名时发给 ')+nameOf(a):'选择本机 CLI'
  input.placeholder=single?'给 '+nameOf(a)+(busy(r)?' 补充要求…':' 分配任务…'):lanes.length?'描述任务，或点名分工，例如「'+example(lanes)+'」':'输入创建指令，例如「'+createExample+'」'
  const model=$('#composerModel')
  model.hidden=!(single&&r&&S.cwd)
  $('.example').hidden=!model.hidden
  updateHTML(model,model.hidden?'':modelButton(r))
  $('#method').hidden=!single||!busy(r)
  $('#method').innerHTML=methodNames[chooseMethod(r)]+I('down',12)
  $('#mode').innerHTML=modes[S.mode]+I('down',12)
  const share=$('#share'), active=shareActive()
  share.disabled=!S.ready&&!active
  share.classList.toggle('live',active)
  share.title=active?'停止共享并关闭麦克风':'选择窗口或屏幕，与 MiniCPM 共享'
  share.querySelector('span').textContent=active?(S.shareStage==='choosing'?'取消共享':'停止共享'):'共享画面'
  $('#shareState').hidden=!active
  $('#sharingStatus').textContent=({choosing:'请在 macOS 中选择一个窗口或屏幕',connecting:'已选取画面，正在连接 MiniCPM…',sharing:'正在向 MiniCPM 共享画面'})[S.shareStage]||''
  $('#send').disabled=!input.value.trim()||!S.ready||S.preparing||!!(single&&saving(r))
  $('#speak').classList.toggle('off',!S.autoSpeak)
  $('#speak').title=S.autoSpeak?'关闭自动播报':'开启自动播报'
  $('#foot').innerHTML=I('sandbox',13)+(S.preparing?'正在准备独立工作区…':!S.cwd?'选择项目后开始':!r?'先添加 Agent 或用语音创建团队':(S.group?'独立工作区 · 改动需确认后应用':'原项目 · 直接写入')+'　'+(single?'当前目标':'新任务默认发给')+' '+esc(nameOf(a))+(single?targetQuota(r):''))
}
function updateAudio(){
  if(!S)return
  const text=audio.partial||audio.caption
  $('#voiceState').hidden=!audio.listening
  if(shareActive()){
    const sent=audio.framesSent||0, confirmed=audio.framesConfirmed||0
    $('#frameStatus').textContent=sent?'已发送 '+sent+' 帧 · 云端已确认 '+confirmed+' 帧':''
    $('#frameStatus').classList.toggle('warn',sent-confirmed>=7)
  }
  if(audio.listening){
    const level=Math.round(100*Math.min(1,Math.sqrt(Number(audio.level)||0)))
    $('#meter').setAttribute('aria-valuenow',String(level))
    $('#meter span').style.width=level+'%'
    const quiet=audio.quietSeconds>=6&&!audio.speaking
    const learning=audio.speakerFocus==='learning', focused=audio.speakerFocus==='ready'
    $('#resetSpeaker').hidden=!focused
    $('#micState').textContent=quiet?'没检测到声音，请检查麦克风输入'
      :learning?'请先说一句完整的话，方便识别你的声音'
      :focused?(audio.speaking?'正在播放 · 可直接插话':'优先听你')
      :audio.speaking?'正在播放':level>18?'已检测到声音':'正在收听'
    $('#micState').classList.toggle('warn',quiet)
    const received=$('#received'), seconds=audio.confirmedSeconds||0
    const delayed=audio.inputSeconds-seconds>=7
    received.hidden=S.mode!=='minicpm'||shareActive()
    received.classList.toggle('warn',delayed)
    received.textContent=delayed?'等待云端回执…':seconds?'云端已处理 '+seconds+' 秒':'等待云端接收…'
  }
  $('#caption').hidden=!text
  $('#caption').textContent=text||''
  mic.classList.toggle('live',!!audio.listening)
  mic.querySelector('span').textContent=shareActive()?'结束通话':S.connecting?'连接中…':audio.listening?'结束语音':'开始语音'
  mic.title=shareActive()?'结束通话并停止共享 ⇧⌘M':'开关语音 ⇧⌘M'
  mic.style.setProperty('--volume',Math.min(1,Number(audio.level)||0))
  $('#mute').hidden=!audio.speaking&&!audio.listening
  const msg=S.problem||audio.error
  $('#error').hidden=!msg
  $('#error').textContent=msg||''
  if(S.problem&&$('#launch')&&!S.preparing)$('#launch').disabled=false
  if(msg&&modal.open&&$('#issue')){
    $('#issue').textContent=msg
    if(S.problem&&$('#save-member'))$('#save-member').disabled=false
  }
}
window.receiveAudio=data=>{audio=data;updateAudio()}
window.receiveState=data=>{
  const reset=S?.cwd!==data.cwd||S?.group!==data.group
  const teamChanged=data.panel?.kind==='teamSaved'&&data.panel.id!==window.lastEvent&&data.cwd===data.panel.cwd
  if(reset){
    closePicker()
    submission=null
    if(S?.cwd){input.value='';resize()}
    focus='';if(S?.cwd)single='';method='';mode='parallel';pop.hidden=true
    if(modal.open&&dialog!=='accounts')modal.close()
  }
  const wantsFocus=single&&!S?.cwd&&data.cwd&&single!==data.agent
  const changedTarget=S?.agent!==data.agent
  S={team:[],archived:[],providers:[],...data}
  const here=S.rooms.filter(current)
  // For a past task, keep its participants and names as they were at launch.
  // For the original project, render only current members, even after a removal.
  if(S.group){
    const order=r=>r.order??S.team.findIndex(m=>m.id===r.agent)
    lanes=here.sort((a,b)=>order(a)-order(b)||a.agent.localeCompare(b.agent))
  }else{
    lanes=S.team.map(({id,name,cli,role})=>({...defaultRoom(id),...here.find(r=>r.agent===id),name,cli,role}))
  }
  reconcileOptions(reset)
  if(single&&(!room(single)||(!wantsFocus&&changedTarget&&single!==S.agent&&!input.value.trim()))){
    single='';method=''
  }
  if(wantsFocus&&single)cmd('focus',{agent:single})
  if(focus&&!room(focus))focus=''
  if(teamChanged&&['add','restore'].includes(S.panel.action)&&!S.group){focus='';mode='parallel'}
  $('#team-count').textContent=S.cwd?S.team.length:''
  $('#add-member').disabled=S.preparing||!S.ready
  $('.switcher').hidden=!lanes.length
  indexGroups();navigation()
  $('#project').textContent=basename(S.cwd)||'选择项目'
  $('#project').title=S.cwd
  $('#branch').textContent=S.branch||'本地目录'
  $('.branch').hidden=$('.slash').hidden=!S.cwd
  refreshHeader()
  $('#pause').hidden=!lanes.some(busy)
  $('#pause').innerHTML=I('stop',14)+'全部中断'
  for(const b of $$('.switcher button'))b.classList.toggle('on',b.dataset.act===mode)
  renderBoard(reset);renderComposer();updateAudio()
  const p=S.proposal, event=S.panel
  if(teamIntent&&S.cwd){const task=teamIntent;teamIntent=null;task()}
  if(wantPlan&&S.cwd){wantPlan=false;window.newTask()}
  if(p.id&&current(p)&&p.id!==window.lastPlan){
    window.lastPlan=p.id;plan(p);send('received',{id:p.id})
  }
  if(event.id&&event.id!==window.lastEvent){
    window.lastEvent=event.id
    if(teamChanged){
      if(['member','team','removeMember','new'].includes(dialog))modal.close()
      if(!S.group&&event.agent)showLane(event.agent)
      if(!modal.open)toast(({add:'已添加 Agent',edit:'已更新成员',remove:'已移出团队，可在管理团队中恢复',restore:'已恢复成员'})[event.action]||'团队已更新')
    }
    if(current(event)){
      if(event.kind==='returnDraft'&&event.draftId===submission?.draftId&&!input.value.trim()){
        input.value=submission.text;single=submission.target;method=submission.method;resize();input.focus()
      }
      if(event.kind==='settings'&&!modal.open&&room(event.agent))openSettings(event.agent)
      if(event.kind==='receipt')toast(event.text)
      if(event.kind==='answer'){
        if(modal.open&&dialog==='new')modal.close()
        toast(event.text)
      }
      if(event.kind==='changes')changes(event)
      if(event.kind==='applied'){modal.close();toast('已应用到原项目')}
      if(event.kind==='started'){modal.close();toast('任务已分派')}
    }
    send('received',{id:event.id})
  }
  if(modal.open&&dialog==='accounts')refreshAccounts()
  if(modal.open&&dialog==='member')refreshCLI()
  if(modal.open&&dialog==='plan')refreshPlan()
  if(picker)refreshPicker()
}
function show(kind,title,html,buttons='',wide=false){
  closePicker()
  if(kind!=='accounts')parkedPlan=null
  dialog=kind;modal.dataset.page=kind;pop.hidden=true;modal.action=null
  modal.classList.toggle('wide',wide)
  modal.innerHTML=`<div class="dialoghead"><h2>${title}</h2>${icon('close','x','关闭')}</div>
    <div class="dialogbody scroll">${html}<p id="issue"></p></div>${buttons?'<div class="dialogfoot">'+buttons+'</div>':''}`
  if(!modal.open)modal.showModal()
}
const button=(act,text,primary=false,id='')=>`<button data-act="${act}" class="${primary?'primary':'secondary'}" id="${id}">${text}</button>`
const cancel=button('close','取消')
const createExample='帮我开两个 Codex，一个叫前端负责首页，一个叫后端负责接口'
function example(roster){
  if(!roster.length)return createExample
  const tasks=['排查原因','修复问题','补测试']
  return roster.slice(0,3).map((r,i)=>displayName(r)+' '+(r.role&&r.role.length<=10?'负责'+r.role:tasks[i])).join('，')
}
window.newTask=()=>{
  if(!S.cwd){teamIntent=null;wantPlan=true;send('pick');return}
  show('new',I('split')+'新建任务',`<p>在一句话里点名不同助手，也可以手动分配。</p>
    <textarea id="command" placeholder="${esc(example(S.team))}" rows="4">${esc(input.value)}</textarea>`,
    (S.team.length?button('manual','手动分配'):button('addMember','添加 Agent'))+button('parse','查看分工',true))
  $('#command').focus()
}
function plan(p,view=false){
  draft=p
  const roster=view?lanes.map(r=>({...r,id:r.agent})):S.team
  const fields=roster.map(m=>{
    const id=esc(m.id), title=esc(displayName(m))
    const task=view?'<span>'+esc(p.jobs[m.id])+'</span>':
      `<textarea id="job-${id}" data-job="${id}" aria-label="给${title}分配任务" rows="2" placeholder="留空则不参与">${esc(p.jobs[m.id])}</textarea>`
    const settings=view?'':`<button type="button" class="planOption" aria-haspopup="dialog" aria-expanded="false" data-act="planSettings" data-a="${id}" aria-label="${title} 的模型与推理"></button>`
    return `<div class="assignment jobRow">${mark(m.cli,21)}<div><b title="${esc(titleTag(m))}">${title}${displayName(m)!==provider(m.cli)?'<small>'+esc(provider(m.cli))+'</small>':''}</b>${settings}</div>${task}</div>`
  }).join('')
  const missing=!view&&Object.keys(p.jobs).some(id=>!member(id))
  const shared=view?esc(p.constraint||'无'):`<textarea rows="2" id="common" placeholder="所有参与助手都会收到">${esc(p.constraint)}</textarea>`
  show(view?'view':'plan',I('split')+(view?'任务分工':'确认分工'),
    (p.source?`<div class="quote">${I('wave')}${esc(p.source)}</div>`:'')+
    (view?'':`<label class="assignment"><span>${I('pen')}</span><b>任务名称</b><input id="job-name" placeholder="可选" value="${esc(p.title||'')}"></label>`)+
    (missing?'<p class="note">原任务中有成员已移出团队，请将他们的工作重新分配。</p>':'')+
    (p.ambiguous?'<p class="note">没能确定每位助手的任务，请按原话填写下方分工。</p>':'')+fields+`<div class="constraint">共同要求<div>${shared}</div></div>
    <p class="detailHint">每位助手使用同一份项目快照的独立副本，彼此看不到后续改动。查看差异后可应用到原项目。</p>`,
    view?button('reuse','重新分配',true):cancel+(roster.length?button('launch','确认分派',true,'launch'):button('addMember','添加 Agent',true)))
  if(!view)refreshPlan()
}
function launch(){
  const jobs=Object.fromEntries($$('[data-job]').map(el=>[el.dataset.job,el.value.trim()]).filter(([,v])=>v))
  if(Object.keys(jobs).some(id=>!member(id))){$('#issue').textContent='成员已移出团队，请重新分配任务。';return}
  if(!Object.keys(jobs).length){$('#issue').textContent='请至少填写一条任务。';return}
  $('#issue').textContent=''
  $('#launch').disabled=true
  cmd('start',{source:draft.source||'',jobs,constraint:$('#common').value.trim(),title:$('#job-name').value.trim()})
}
function changes(event){
  const {files,diff,agent}=event
  const content=diff.split('\n').map(s=>`<span class="${s.startsWith('+')?'plus':s.startsWith('-')?'minus':''}">${esc(s)}</span>`).join('')
  show('changes',label(agent,23)+' 的改动',files.length?`<p>将更新原项目中的 ${files.length} 个文件，包含下列新增、修改或删除。</p><div class="inset"><div class="cap">${esc(files.join('、'))}</div><div class="diff">${content}</div></div>`:'<p>当前没有待应用的改动。</p>',button('reveal','打开工作区')+(files.length?button('apply','应用到原项目',true):button('close','完成')))
  modal.classList.add('wide')
  modal.action=act=>{
    if(act==='reveal')send('open',{agent})
    if(act==='apply')active('apply',event,{reviewId:event.reviewId})
  }
}
function permission(r){
  const p=r.permission
  if(!p)return
  const options=p.options.map((o,i)=>`<button class="secondary" data-act="answer" data-index="${i}">${esc(o.label)}</button>`).join('')
  show('permission',label(r.agent,21)+' 请求确认',`<div class="quote">${esc(p.title)}</div><pre class="code">${esc(p.detail)}</pre>`,
    button('deny','取消请求')+options,true)
  modal.action=(act,b)=>{
    if(['answer','deny'].includes(act)){
      active('reply',r,{id:p.id,option:act==='answer'?p.options[+b.dataset.index].id:null})
      modal.close()
    }
  }
}
function chooseGroup(g){
  modal.close();focus='';single='';method=''
  if(g.cwd!==S.cwd)send('select',{cwd:g.cwd,agent:g.agent,group:g.group})
  else if(g.group!==S.group)cmd('switchGroup',{nextGroup:g.group,agent:g.agent})
  else {mode='parallel';window.receiveState(S)}
}
window.finder=()=>{
  show('search',I('search')+'搜索任务','<input id="query" type="search" placeholder="项目、任务或助手"><div class="results"></div>')
  const list=groups.slice()
  $('#query').oninput=()=>{
    const q=$('#query').value.trim().toLowerCase()
    $('.results').innerHTML=list.map((g,i)=>([g.cwd,g.source,displayName(g),...S.rooms.filter(r=>r.cwd===g.cwd&&r.group===g.group).map(displayName),titleFor(g)].join(' ').toLowerCase().includes(q)?`<button data-act="found" data-index="${i}">${I('folder',15)}${esc(basename(g.cwd))}　${esc(titleFor(g))}${I('next',14)}</button>`:'')).join('')||'<p>没有匹配的任务。</p>'
  }
  modal.action=(act,b)=>{if(act==='found')chooseGroup(list[+b.dataset.index])}
  $('#query').oninput();$('#query').focus()
}
function inbox(){
  const list=S.rooms.filter(r=>r.permission)
  show('inbox',I('inbox')+'待确认',`<div class="results">${list.map((r,i)=>`<button data-act="pending" data-index="${i}">${mark(r.cli,19)}${esc(displayName(r))} · ${esc(basename(r.cwd))} · ${esc(r.permission.title)}${I('next',13)}</button>`).join('')||'<p>没有待确认的请求。</p>'}</div>`)
  modal.action=(act,b)=>{
    if(act==='pending'){
      const r=list[+b.dataset.index]
      if(current(r)&&r.permission.id!==room(r.agent)?.permission?.id)return inbox()
      if(current(r))permission(room(r.agent))
      else chooseGroup(r)
    }
  }
}
function menu(b,choices){
  pop.innerHTML=choices.map(([label],i)=>`<button data-act="pickOption" data-index="${i}">${label}</button>`).join('')
  pop.choose=i=>choices[i][1]()
  pop.hidden=false
  const rect=b.getBoundingClientRect()
  pop.style.left=Math.min(rect.left,innerWidth-pop.offsetWidth-10)+'px'
  pop.style.top=(rect.bottom+pop.offsetHeight+7<innerHeight?rect.bottom+6:rect.top-pop.offsetHeight-6)+'px'
}
function choose(a){
  single=a;method=''
  if(a&&S.cwd){
    cmd('focus',{agent:a})
    const cli=room(a)?.cli
    if(cli&&installed(cli))cmd('accounts',{cli})
  }
  if($('.work').classList.contains('start'))displayIdle(false)
  if(a&&focus&&focus!==a){focus=a;renderBoard()}
  if(a)showLane(a)
  renderComposer();input.focus()
}
function resize(){
  input.style.height='27px'
  input.style.height=Math.min(110,Math.max(27,input.scrollHeight))+'px'
  if(S)renderComposer()
}
function submit(){
  const text=input.value.trim()
  if(!text||!S.ready||S.preparing||single&&saving(room(single)))return
  if(!S.cwd){wantPlan=!single;send('pick');return}
  const r=direct()
  const draftId=Date.now().toString(36)
  submission={draftId,text,target:single,method}
  if(!r)cmd('plan',{text,draftId})
  else if(single)active('message',r,{text,draftId,whileBusy:busy(r),action:busy(r)?chooseMethod(r):'send'})
  else active('message',r,{text,draftId})
  input.value='';single='';method='';resize()
}
function confirmAction(title,message,action){
  show('confirm',title,'<p>'+esc(message)+'</p>',cancel+button('confirm','确认',true))
  modal.action=act=>{if(act==='confirm'){modal.close();action()}}
}
function withProject(task){
  if(!S.cwd){
    teamIntent=task;wantPlan=false
    toast('先选择项目文件夹，再管理团队')
    return send('pick')
  }
  task()
}
function memberOptions(anchor,m){
  if(!m)return
  menu(anchor,[
    [I('tune')+'模型与推理',()=>openSettings(m.id)],
    [I('account')+'账号与额度',()=>openAccounts(m.cli)],
    [I('pen')+'编辑成员',()=>memberEditor(m)],
    [I('plus')+'再开一个 '+esc(provider(m.cli)),()=>memberEditor(null,m.cli)],
    [I('users')+'管理团队',manageTeam],
    [I('dash')+'移出团队',()=>removeMember(m)]
  ])
}
function manageTeam(){
  const item=(m,archived)=>{
    const tag=titleTag(m)
    const pending=S.rooms.some(r=>r.cwd===S.cwd&&r.agent===m.id&&busy(r))
    const options=archived?
      `<button class="sub" data-act="restoreMember" ${slot(m.id)}>恢复</button>`:
      `<button class="sub" data-act="editMember" ${slot(m.id)}>编辑</button>
       <button class="plain" data-act="removeMember" ${slot(m.id)} ${pending?'disabled title="请先结束当前任务"':''}>移除</button>`
    return `<div class="member-row">${mark(m.cli,23)}
      <div class="memberTitle" title="${esc(tag)}"><b>${esc(m.name)}</b><small>${esc(tag)}</small></div>
      ${!archived&&pending?'<span class="working">使用中</span>':''}${options}</div>`
  }
  const archive=S.archived.length?`<details class="archive"><summary>已移除 · ${S.archived.length}</summary>${S.archived.map(m=>item(m,true)).join('')}</details>`:''
  show('team',I('users',19)+'管理团队',
    `<p>成员按项目保存。每个 Agent 使用独立会话，支持多开同一个 CLI。</p>
     <h4>${esc(basename(S.cwd))} · ${S.team.length} 位成员</h4>
     ${S.team.map(m=>item(m,false)).join('')||'<p>还没有成员，可以添加或恢复 Agent。</p>'}${archive}
     <p class="detailHint">试着说「${createExample}」。</p>`,
    button('close','完成')+button('addMember',I('plus')+'添加 Agent',true))
}
function removeMember(m){
  if(!m)return
  show('removeMember',I('users',19)+'移出团队？',
    '<p>「'+esc(m.name)+'」将从本项目的团队中移除。原会话会保留，可以在「管理团队」中恢复。已分派的任务保留当时的成员信息。</p>',
    cancel+button('confirmRemove','移出团队',true))
  modal.action=act=>{
    if(act==='confirmRemove')cmd('team',{action:'remove',agent:m.id})
  }
}
function refreshCLI(){
  const select=$('#member-cli')
  if(!select||select.disabled)return
  const cli=select.value
  const html=S.providers.map(({id,name})=>{
    const info=S.cli[id]
    const detail=!info?'检测中':!info.path?'未检测到':account(id).state?accountName(id):info.version||'已检测到'
    return `<option value="${esc(id)}" ${info?.path?'':'disabled'}>${esc(name)}　·　${esc(detail)}</option>`
  }).join('')
  if(select.lastHTML===html)return
  select.innerHTML=html
  select.lastHTML=html
  if(S.cli[cli]?.path)select.value=cli
  $('#save-member').disabled=!S.cli[select.value]?.path
}
function memberEditor(m,preferred){
  const editing=!!m
  const cli=m?.cli||preferred||direct()?.cli
  const title=editing?'编辑成员':'添加 Agent'
  const groupNote=S.group&&!editing?'添加后返回原项目会话，当前任务的分工保持不变。':''
  show('member',I(editing?'pen':'plus',19)+title,
    `<div class="member-fields">
       <label>本机 CLI<select id="member-cli" ${editing?'disabled':''}>${editing?'<option value="'+esc(cli)+'">'+esc(provider(cli))+'</option>':''}</select></label>
       <label>成员名称<input id="member-name" maxlength="24" autocomplete="off" value="${esc(m?.name)}" placeholder="${editing?'语音点名时使用':'例如「前端」，留空自动命名'}"></label>
       <label>职责（可选）<textarea id="member-role" maxlength="240" rows="3" placeholder="例如「负责登录页和相关组件，使用现有设计规范」">${esc(m?.role)}</textarea></label>
     </div>
     <p class="detailHint">用成员名称单独分派和插话。${editing?'职责对后续任务生效。':'同一个 CLI 可以多次添加。首次使用前请在对应 CLI 中登录。'}${groupNote}</p>`,
    cancel+button('saveMember',editing?'保存更改':'添加 Agent',true,'save-member'))
  const select=$('#member-cli'), name=$('#member-name')
  refreshCLI()
  if(!editing&&S.cli[cli]?.path)select.value=cli
  name.focus()
  name.onkeydown=e=>{
    if(e.key==='Enter'&&!e.isComposing&&e.keyCode!==229){e.preventDefault();$('#save-member').click()}
  }
  modal.action=act=>{
    if(act!=='saveMember')return
    const value=name.value.trim(), normalized=t=>t.normalize('NFKC').toLowerCase().replace(/\s/g,'')
    const problem=editing&&!value?'请输入成员名称。':
      value&&S.team.some(p=>p.id!==m?.id&&normalized(p.name)===normalized(value))?'成员名称已被使用，请换一个名字。':''
    $('#issue').textContent=problem
    if(problem){name.focus();return}
    $('#save-member').disabled=true
    cmd('team',{action:editing?'edit':'add',...(editing&&{agent:m.id}),cli:select.value,name:value,role:$('#member-role').value.trim()})
  }
}
function requestShare(){
  if(shareActive())return send('stopShare')
  const notice=audio.listening||S.connecting?'当前语音将结束，并新建 MiniCPM 通话。':'将开启 MiniCPM 语音通话。'
  show('share',I('screen',19)+'共享画面给 MiniCPM',
    '<div class="guide"><p>'+notice+'选定窗口或屏幕后，CodeCue 会把麦克风声音和每秒一张的画面发给面壁云端。</p>'+
    '<p>建议只共享需要查看的窗口，先隐藏密钥和私人消息。点「停止共享」会同时关闭麦克风。</p></div>',
    cancel+button('pickShare','选取画面并开麦',true))
}
function help(){
  show('help',I('keyboard',19)+'操作指南',`<div class="guide">
    <h3>管理团队</h3><p>点击「添加成员」或开麦说「${createExample}」。每位成员都有独立会话。可以为同一个 CLI 起不同名字，插话时只说目标成员的名字。</p>
    <h3>账号与设置</h3><p>右上角查看登录状态与额度。点成员或发送键旁的模型按钮，拖动滑杆调节推理强度。点档位查看可选值，点模型名切换模型。左上角闪电打开更多设置，右上角箭头还原初始设置。按 Esc 返回。</p>
    <h3>一句话分工</h3><p>${esc(example(S.team))}　核对拆分结果后，点「确认分派」。独立副本不含依赖目录、密钥文件或完整 Git 历史。</p>
    <h3>单独插话</h3><p>点一栏的「插话」，或直接说「Codex，再检查异常分支」。用 MiniCPM 或豆包问完「Claude 进度怎么样」，可以接着问「那它用的什么模型」。查询不改变底部的任务目标。要中断后继续，可以说「Claude，改为只读分析」。</p>
    <h3>共享画面</h3><p>点「共享画面」选择窗口或屏幕。MiniCPM 每秒收到一张画面，你可以边操作边提问。停止共享会同时结束语音。</p>
    <h3>进度与中断</h3><p>说「Claude 查进度」听取状态。「别说了」只会停播。「取消 Codex 任务」会中断该栏，已执行的操作会保留。</p>
    </div>${[['选择项目','⌘ O'],['新建任务','⌘ N'],['搜索任务','⌘ K'],['开关语音','⇧ ⌘ M'],['偏好设置','⌘ ,'],['换行','⇧ ↵']].map(([k,v])=>`<div class="pair">${k}<kbd>${v}</kbd></div>`).join('')}`)
}
modal.addEventListener('input',e=>{if(dialog==='plan'&&e.target.matches('[data-job]'))refreshPlan()})
input.addEventListener('input',resize)
input.addEventListener('keydown',e=>{
  if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing&&e.keyCode!==229){e.preventDefault();submit()}
  if(e.key==='Escape')choose('')
})
document.addEventListener('keydown',e=>{
  if(e.key==='Escape')pop.hidden=true
  if(e.key==='?'&&!modal.open&&!e.target.matches('textarea,input'))help()
})
document.addEventListener('click',e=>{
  const b=e.target.closest('[data-act]')
  if(!pop.contains(e.target))pop.hidden=true
  if(!b||!S||b.disabled)return
  const {act,a,idx,index}=b.dataset,r=room(a)
  if(act!=='rail')document.body.classList.remove('railShow')
  if(handleControl(act,b,r)!==false)return
  switch(act){
    case 'pickOption':pop.hidden=true;return pop.choose(+index)
    case 'rail':return document.body.classList.toggle(innerWidth>960?'collapsed':'railShow')
    case 'parallel':case 'timeline':focus='';mode=act;return window.receiveState(S)
    case 'expand':focus=focus===a?'':a;mode='parallel';window.receiveState(S);return showLane(a)
    case 'prevLane':case 'nextLane':{
      const el=board.querySelector('.lane')
      if(el)board.scrollBy({left:(act==='prevLane'?-1:1)*(el.offsetWidth+parseFloat(getComputedStyle(board).columnGap)),behavior:'smooth'})
      return
    }
    case 'team':return withProject(manageTeam)
    case 'addMember':return withProject(()=>memberEditor())
    case 'editMember':if(member(a))return memberEditor(member(a));return
    case 'memberOptions':return memberOptions(b,member(a))
    case 'removeMember':return removeMember(member(a))
    case 'restoreMember':return cmd('team',{action:'restore',agent:a})
    case 'new':case 'sample':return window.newTask()
    case 'search':return window.finder()
    case 'help':return help()
    case 'inbox':return inbox()
    case 'close':return modal.close()
    case 'group':return chooseGroup(groups[+idx])
    case 'pick':teamIntent=null;wantPlan=false;return send('pick')
    case 'projects':
      if(!S.projects.length)return send('pick')
      return menu(b,[[I('plus')+'选择项目…',()=>send('pick')],...(S.cwd?[[I('folderOpen')+'在访达中打开',()=>send('open')]]:[]),
        ...S.projects.map(cwd=>[I('folder')+esc(shorten(cwd,68)),()=>send('select',{cwd})])])
    case 'prefs':return send('settings')
    case 'dismiss':return send('dismissError')
    case 'voice':return send('mic')
    case 'resetSpeaker':return send('resetSpeaker')
    case 'share':return requestShare()
    case 'pickShare':modal.close();return send('startShare')
    case 'mute':return send('silence')
    case 'speak':return send('autoSpeak')
    case 'mode':return menu(b,Object.entries(modes).map(([key,label])=>[label+(S.mode===key?I('check'):'') ,()=>send('mode',{mode:key})]))
    case 'target':return menu(b,[[I('users')+'自动分派',()=>choose('')],...lanes.map(r=>[label(r.agent,18)+(single===r.agent?I('check'):'') ,()=>choose(r.agent)]),[I('plus')+'添加 Agent',()=>withProject(()=>memberEditor())]])
    case 'method':return menu(b,Object.entries(methodNames).filter(([k])=>k!=='send'||direct()?.steer&&direct().phase==='running').map(([k,label])=>[label,()=>{method=k;renderComposer();input.focus()}]))
    case 'retryDraft':{
      if(input.value.trim())return toast('请先处理当前草稿')
      input.value=r.messages.findLast(m=>m.role==='user')?.text||r.jobTitle||''
      resize();choose(a);return
    }
    case 'talk':choose(a);if(!S.cwd){send('pick');return}return
    case 'send':return submit()
    case 'parse':{
      const text=$('#command').value.trim()
      if(!text){$('#issue').textContent='请输入分工指令，或点「手动分配」。';return}
      return cmd('plan',{text})
    }
    case 'manual':return plan({source:$('#command').value.trim(),jobs:{}})
    case 'launch':return launch()
    case 'split':if(!S.group)return window.newTask()
      return plan({...lanes[0],jobs:Object.fromEntries(lanes.map(r=>[r.agent,r.jobTitle]))},true)
    case 'reuse':return plan(draft)
    case 'all':{
      const turns=Object.fromEntries(lanes.filter(busy).map(r=>[r.agent,r.task]))
      return confirmAction('中断本组所有任务？','将同时清空各栏待发送的补充。已执行的修改会保留。',()=>cmd('cancelAll',{turns}))
    }
    case 'permission':return permission(r)
    case 'cancel':return active('cancel',r)
    case 'reset':return confirmAction('新建 '+esc(nameOf(a))+' 会话？','此栏的当前记录将被清空。',()=>active('reset',r))
    case 'progress':case 'unqueue':case 'inspect':if(S.cwd)return active(act,r);return send('pick')
    case 'quote':case 'copy':{
      const text=r.messages.find(m=>m.id===b.closest('[data-id]').dataset.id)?.text
      if(!text)return
      if(act==='copy'){send('copy',{text});return toast('已复制')}
      input.value+='请参考以下 '+nameOf(a)+' 的回复，先核实结论。\n'+text+'\n'
      resize();input.focus();return
    }
    default:if(modal.open)modal.action?.(act,b)
  }
})
send('ready')
