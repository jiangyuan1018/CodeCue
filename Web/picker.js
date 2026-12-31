'use strict'
// One picker, scoped to the member whose button opened it. It never changes
// the target of an unsent message. Project drafts address the original room.
let picker=null
const panel=document.createElement('div')
panel.id='modelPicker'
panel.tabIndex=-1
panel.setAttribute('role','dialog')
if(panel.showPopover)panel.setAttribute('popover','manual')
const pickedRoom=()=>picker.source==='plan'?planRoom(picker.agent):room(picker.agent)
function pickerAnchor(){
  const selector={plan:'.planOption',composer:'#composerModel button',board:'#board .modelButton'}[picker.source]
  return $$(selector).find(b=>b.dataset.a===picker.agent&&b.getClientRects().length)
}
function placePicker(){
  if(!picker)return
  // Board events can replace an entire lane while its menu is open.
  const anchor=pickerAnchor()||$('#to')
  if(!anchor.getClientRects().length)return closePicker()
  anchor.setAttribute('aria-expanded','true')
  const rect=anchor.getBoundingClientRect(),margin=10,gap=7
  const above=rect.top-gap-margin,below=innerHeight-rect.bottom-gap-margin
  // Keep the slider next to its anchor while the model list grows inward.
  const up=above>=Math.min(220,panel.scrollHeight)||above>below
  panel.classList.toggle('above',up)
  panel.style.maxHeight=Math.max(120,up?above:below)+'px'
  // The composer button grows to the left. Roster and lane buttons grow to
  // the right. Align to the edge that doesn't move as the label changes.
  const right=picker.source==='composer'
  const left=right?rect.right-panel.offsetWidth:rect.left
  panel.style.left=Math.round(Math.max(margin,Math.min(left,innerWidth-panel.offsetWidth-margin)))+'px'
  panel.style.top=Math.round(up?rect.top-gap-panel.offsetHeight:rect.bottom+gap)+'px'
  panel.style.transformOrigin=(right?'right ':'left ')+(up?'bottom':'top')
}
function closePicker(refocus=false){
  if(!picker)return
  const anchor=pickerAnchor()||$('#to')
  anchor.setAttribute('aria-expanded','false')
  const target=picker.source==='composer'?input:anchor
  picker=null
  panel.remove()
  panel.replaceChildren()
  panel.lastHTML=null
  if(refocus)target.focus({preventScroll:true})
}
function requestOptions(r,data={},source=picker.source){
  active('options',r,{key:r.key,...(source==='plan'?{scope:'project'}:{}),...data})
}
// Keep rapid input in order across the WebKit bridge. A second selection
// must use the version acknowledged for the first one.
const writes=new Map()
const writeKey=r=>JSON.stringify([r.cwd,r.group,r.agent])
const saving=r=>!!r&&(r.configuring||writes.has(writeKey(r)))
function writeNext(r,edit){
  edit.id=crypto.randomUUID()
  edit.pending=edit.queue[0]
  requestOptions(r,{...edit.queue.shift(),version:r.verifiedAt,choiceId:edit.id},edit.source)
}
function queueOption(r,change){
  const key=writeKey(r),edit=writes.get(key)
  if(edit){
    if(edit.queue.at(-1)?.field===change.field)edit.queue.pop()
    edit.queue.push(change)
    return
  }
  const next={...identity(r),source:picker.source,queue:[change]}
  writes.set(key,next)
  writeNext(r,next)
  if(picker.source==='plan')refreshPlan()
  else if(single===r.agent)$('#send').disabled=true
}
function reconcileOptions(reset){
  for(const [key,edit] of writes){
    const r=edit.source==='plan'?planRoom(edit.agent):room(edit.agent)
    if(reset||!r||writeKey(r)!==key||r.task!==edit.task||S.problem||busy(r)||S.preparing){
      writes.delete(key)
    }else if(r.choiceAck===edit.id){
      if(!r.configError&&edit.queue.length)writeNext(r,edit)
      else writes.delete(key)
    }
  }
}
function openSettings(agent,source,pull=true){
  source ||= single===agent?'composer':'board'
  closePicker()
  const r=source==='plan'?planRoom(agent):room(agent)
  if(!r||!S.cwd||source==='plan'&&S.preparing)return
  if(unavailable(r))return openAccounts(r.cli)
  pop.hidden=true
  picker={agent,source,cwd:S.cwd,group:S.group,page:'main'}
  if(source==='board'&&mode==='parallel')showLane(agent)
  panel.setAttribute('aria-label',displayName(r)+' 的模型与推理强度')
  const host=source==='plan'?modal:document.body
  host.append(panel)
  panel.showPopover?.()
  refreshPicker()
  panel.focus({preventScroll:true})
  // Only the account sheet needs a fresh quota. The directory is independent.
  const stale=r.options?.catalog&&(r.options.cached||Date.now()-r.catalogAt>300000)
  if(pull&&!busy(r)&&!saving(r)&&!r.loadingCatalog&&!S.preparing&&(!r.options||r.configError||r.unconfirmed||stale))requestOptions(r)
}
function modelRows(r){
  const model=r.options?.model,items=model?.choices||[]
  const currentIndex=items.findIndex(o=>o.id===model.value)
  const counts=new Map()
  for(const item of items){
    const name=modelTitle(r,item)
    counts.set(name,(counts.get(name)||0)+1)
  }
  return items.map((o,i)=>{
    const title=modelTitle(r,o)
    const sameName=counts.get(title)>1
    const meta=o.group||(sameName?o.id:'')
    const selected=i===currentIndex
    return `<button class="pickRow" role="menuitemradio" aria-checked="${selected}" title="${esc([o.group,o.name,o.id!==o.name?o.id:''].filter(Boolean).join(' · '))}" data-model="${i}" ${locked(r)?'disabled':''}>
      <span>${esc(title)}</span>${meta?'<small>'+esc(meta)+'</small>':''}${selected?I('check',16):''}</button>`
  }).join('')
}
const locked=r=>r.configuring||busy(r)||S.preparing||unavailable(r)
// Keep the CLI's original indices for writes. Its "default" policy is not
// a stop below "low", and vendor-specific options have no implied ordering.
const effortOrder=['none','off','minimal','low','medium','high','xhigh','max','ultra']
function effortStops(r){
  const list=r.options?.effort?.choices||[]
  const all=list.map((o,i)=>({o,i,rank:effortOrder.indexOf(o.id)}))
  const steps=all.filter(t=>t.o.id!=='default').sort((a,b)=>a.rank-b.rank)
  const stepped=steps.length>=2&&steps.length<=8&&steps.every(t=>t.rank>=0)
  return {all,steps,stepped}
}
function effortControl(r){
  const {all,steps,stepped}=effortStops(r)
  if(!all.length)return ''
  const option=r.options.effort
  const title='推理强度'
  const stops=stepped?steps:all
  const selected=stops.findIndex(t=>t.o.id===option.value)
  const point=stepped?100*Math.max(0,selected)/(stops.length-1):0
  const choices=stops.map(({o,i})=>`<button role="radio" data-level="${i}" aria-label="${esc(effortName(o))}" title="${esc(effortName(o)+' · '+o.id)}" ${locked(r)?'disabled':''}>${stepped?'':esc(effortName(o))}</button>`).join('')
  const rail=stepped?`<div class="trackRail" aria-hidden="true">
    <div class="trackFill"><i></i></div><div class="dialKnob">${I('infinity',16)}</div>
  </div>`:''
  return `<div class="power"><div class="${stepped?'effortScale':'effortChoices'}" role="radiogroup" aria-label="${title}" style="--stops:${stops.length};--point:${point}%">${rail}${choices}</div></div>`
}
function paintPower(group,index,ratio){
  const stops=group.querySelectorAll('button')
  const at=ratio??Math.max(0,index)/(stops.length-1)
  group.style.setProperty('--point',100*at+'%')
  group.classList.toggle('noValue',index<0)
  group.querySelector('button.at')?.classList.remove('at')
  if(index>=0)stops[index].classList.add('at')
  const label=panel.querySelector('#currentPower')
  label.textContent=stops[index]?.getAttribute('aria-label')||label.dataset.value
}
function syncPower(r){
  const group=panel.querySelector('.power [role=radiogroup]')
  if(!group||group.classList.contains('dragging'))return
  const opts=r.options.effort
  const buttons=Array.from(group.querySelectorAll('button'))
  const idOf=b=>opts.choices[+b.dataset.level]?.id
  const checked=buttons.findIndex(b=>idOf(b)===opts.value)
  buttons.forEach((b,i)=>{
    b.setAttribute('aria-checked',String(i===checked))
    b.tabIndex=i===Math.max(0,checked)?0:-1
  })
  if(!group.classList.contains('effortScale'))return
  // Keep a preview under the pointer while earlier CLI acknowledgements
  // arrive. Only the value acknowledged by the bridge is aria-checked.
  const write=writes.get(writeKey(r))
  const edit=write?.queue.at(-1)||write?.pending
  const desired=edit?.field==='effort'?edit.value:opts.value
  const focused=buttons.indexOf(document.activeElement)
  const preview=buttons.findIndex(b=>idOf(b)===desired)
  paintPower(group,focused>=0?focused:preview>=0?preview:checked)
}
const canRestore=r=>!!(r.initial&&Object.keys(r.settings||{}).length&&r.options)
function pickerStatus(r){
  if(r.configuring)return '确认中…'
  if(busy(r))return '执行中'
  if(r.loadingCatalog)return r.options?'刷新中':'读取中'
  if(r.configError||r.unconfirmed)return '待核对'
  if(r.options?.catalog)return r.options.cached?'上次列表 · 预选':'预选'
  if(r.verifiedAt)return '已确认'
  return ''
}
function pickerMain(r){
  const opt=r.options,items=opt?.model?.choices||[],effort=opt?.effort
  const loading=r.loadingCatalog&&!busy(r)
  const status=pickerStatus(r)
  const detail=[displayName(r),status,'更多设置'].filter(Boolean).join(' · ')
  const hasLevels=!!effort?.choices?.length
  const level=effort?.choices?.find(o=>o.id===effort.value)
  const value=level?effortName(level):effort?.value||(hasLevels?'跟随 CLI':opt?'模型选择':status||'读取中')
  const model=opt?currentModel(r):displayName(r)
  const editing=locked(r)||saving(r)
  const restore=canRestore(r)
  const reset=restore?'还原初始模型和推理强度':'已是初始设置'
  const stamp=r.configuring||loading?'<i class="spin"></i>':I('bolt',16)
  const preset=opt?.catalog&&!r.configuring&&!loading&&!r.configError&&!busy(r)
  const header=`<div class="powerHead">
    <button class="dialIcon" data-pick="details" title="${esc(detail)}" aria-label="更多设置">${stamp}${preset?'<small>预选</small>':''}</button>
    <button class="levelTitle" data-pick="${hasLevels?'levels':'details'}" title="${hasLevels?'选择推理强度':'更多设置'}"><span id="currentPower" data-value="${esc(value)}">${esc(value)}</span></button>
    <button class="dialIcon" data-pick="restore" title="${reset}" aria-label="${reset}" ${!restore||editing?'disabled':''}>${I('reset',16)}</button>
    <button class="modelJump" data-pick="models" aria-label="${esc(model)}${items.length?'，全部模型 '+items.length:''}" title="${esc(model)+(items.length?' · 选择模型':'')}" ${!items.length?'disabled':''}><span>${esc(model)}</span>${items.length?I('next',12):''}</button>
    <span class="srOnly" role="status">${esc(status)}</span>
  </div>`
  let body=opt?effortControl(r):(!busy(r)&&!r.configError?'<div class="dialLoading" aria-hidden="true"></div>':'')
  if(r.slowSetup)body+='<div class="pickerNote">连接较慢，请查看 Mac 的文件夹访问提示。</div>'
  else if(busy(r))body+='<div class="pickerNote">任务结束后可调整</div>'
  else if(opt?.cached)body+='<div class="pickerNote">上次的模型列表，派单前会核对。</div>'
  else if(opt&&!hasLevels&&!r.configError)body+='<div class="pickerNote">当前模型未提供可调档位</div>'
  if(r.configError||r.unconfirmed){
    body+=`<div class="pickerWarn" role="alert">${esc(r.configError||'设置有变化，请重新核对。')}
      <button data-pick="refresh" ${locked(r)||loading?'disabled':''}>重新读取</button></div>`
  }
  return header+body
}
function pickerPage(r){
  const back=label=>`<button class="pickerBack" data-pick="main">${I('back',16)}${esc(label)}</button>`
  if(picker.page==='levels'){
    const {all}=effortStops(r)
    const option=r.options.effort
    return back('推理强度')+'<div role="menu" aria-label="推理强度">'+
      all.map(({o,i})=>`<button class="pickRow" data-level="${i}" role="menuitemradio" aria-checked="${o.id===option.value}" ${locked(r)?'disabled':''}>
        <span>${esc(effortName(o))}</span><small>${esc(o.id)}</small>${o.id===option.value?I('check'):''}</button>`).join('')+'</div>'
  }
  if(picker.page==='models'){
    return `<div class="modelFilter"><button data-pick="main" aria-label="返回">${I('back')}</button>
      <input type="search" id="modelSearch" placeholder="搜索模型" aria-label="搜索模型" autocomplete="off" spellcheck="false"></div>
      <div class="modelResults" role="menu" aria-label="全部模型">${modelRows(r)}<div class="pickerNote" hidden>没有匹配的模型</div></div>`
  }
  if(picker.page!=='details')return pickerMain(r)
  const disabled=locked(r)||saving(r)?'disabled':''
  const opts=r.options
  const scope=opts?.catalog?'已预选，派单前由 CLI 核对。':r.group?'只影响当前工作区的后续任务。':'应用于本项目的这位成员，新分工会沿用。'
  const stamp=opts?.catalog?r.catalogAt:r.verifiedAt
  const restore=canRestore(r)
  return `${back(displayName(r)+' · 更多设置')}
    <div class="readback">${mark(r.cli,15)}${esc(pickerStatus(r)||'正在获取设置')}${stamp?'<small>'+time(stamp)+'</small>':''}</div>
    <button class="pickRow" data-pick="account">${I('account')}账号与额度<small>${esc(briefQuota(r)||accountName(r.cli))}</small>${I('next',13)}</button>
    ${opts?.catalog||!opts&&r.configError?'<button class="pickRow" data-pick="connect" '+disabled+'>'+I('check')+'连接核对</button>':''}
    <button class="pickRow" data-pick="refresh" ${r.loadingCatalog?'disabled':disabled}>${I('replay')}重新读取<small>${stamp?time(stamp):''}</small></button>
    ${restore?'<button class="pickRow" data-pick="restore" '+disabled+'>'+I('reset')+'还原初始设置</button>':''}
    <div class="pickerNote">${scope}</div>`
}
function refreshPicker(){
  const r=pickedRoom()
  if(!r||!current(picker)||picker.source==='plan'&&(!modal.open||dialog!=='plan'))return closePicker()
  if(picker.page==='main'&&panel.querySelector('.dragging')&&!locked(r))return
  if((picker.page==='models'&&!r.options?.model?.choices?.length)||
     (picker.page==='levels'&&!r.options?.effort?.choices?.length))picker.page='main'
  panel.classList.toggle('dial',picker.page==='main')
  const html=pickerPage(r)
  if(html!==panel.lastHTML){
    const query=$('#modelSearch')?.value||''
    const hadFocus=panel.contains(document.activeElement)
    updateHTML(panel,html)
    if($('#modelSearch')){
      $('#modelSearch').value=query
      filterModels()
      $('#modelSearch').focus({preventScroll:true})
    }else if(hadFocus)panel.focus({preventScroll:true})
  }
  syncPower(r)
  placePicker()
}
function viewPicker(page){
  picker.page=page
  panel.scrollTop=0
  refreshPicker()
  if(page!=='models')panel.focus({preventScroll:true})
}
function filterModels(){
  const normalize=s=>s.normalize('NFKC').toLowerCase().replace(/[\s\-_.]+/g,'')
  const query=normalize($('#modelSearch').value)
  let matches=0
  for(const button of panel.querySelectorAll('[data-model]')){
    button.hidden=!normalize(button.textContent+' '+button.title).includes(query)
    if(!button.hidden)matches++
  }
  $('.modelResults .pickerNote').hidden=!!matches
  $('.modelResults').scrollTop=0
  placePicker()
}
function saveOption(field,index){
  const r=pickedRoom()
  if(!r||locked(r))return
  const o=r.options?.[field]?.choices[index]
  if(field!=='restore'&&!o)return
  const value=o?.id||''
  // A check mark belongs to the acknowledged selection, not a drag preview.
  queueOption(r,{field,value})
  viewPicker('main')
}
panel.addEventListener('input',e=>{if(e.target.id==='modelSearch')filterModels()})
panel.addEventListener('click',e=>{
  e.stopPropagation()
  const b=e.target.closest('button')
  if(!b||b.disabled||!picker)return
  const {pick,model,level}=b.dataset
  const r=pickedRoom()
  if(model!=null)return saveOption('model',+model)
  if(level!=null)return saveOption('effort',+level)
  if(pick==='account')return openAccounts(r.cli,picker)
  if(pick==='restore')return saveOption('restore')
  if(pick==='refresh'||pick==='connect'){
    requestOptions(r,pick==='refresh'?{force:true}:{connect:true})
    return viewPicker('main')
  }
  if(pick)viewPicker(pick)
})
// The thumb follows the pointer continuously. Send one real CLI choice on
// release, and discard cancelled drags even if the options changed mid-gesture.
panel.addEventListener('pointerdown',event=>{
  const group=event.target.closest('.effortScale')
  if(!group||event.button!==0||!event.isPrimary||locked(pickedRoom()))return
  event.preventDefault()
  panel.focus({preventScroll:true})
  const stops=Array.from(group.querySelectorAll('button'))
  const choices=pickedRoom().options.effort.choices
  const box=group.querySelector('.trackRail').getBoundingClientRect()
  const from=stops.findIndex(b=>b.classList.contains('at'))
  group.setPointerCapture(event.pointerId)
  group.classList.add('dragging')
  let preview=from
  const track=e=>{
    if(e.pointerId!==event.pointerId)return
    const ratio=Math.max(0,Math.min(1,(e.clientX-box.left)/box.width))
    preview=Math.round(ratio*(stops.length-1))
    paintPower(group,preview,ratio)
  }
  track(event)
  group.onpointermove=track
  group.onpointerup=e=>{
    if(!picker||!group.isConnected||e.pointerId!==event.pointerId)return
    track(e)
    group.classList.remove('dragging')
    if(preview===from)return
    const id=choices[+stops[preview].dataset.level]?.id
    const index=pickedRoom().options?.effort?.choices.findIndex(o=>o.id===id)??-1
    if(index>=0)saveOption('effort',index)
  }
  group.onlostpointercapture=()=>{
    group.classList.remove('dragging')
    group.onpointerup=group.onpointermove=group.onlostpointercapture=null
    if(group.isConnected&&picker)refreshPicker()
  }
})
panel.addEventListener('focusin',e=>{
  if(e.target.closest('.effortScale'))syncPower(pickedRoom())
})
panel.addEventListener('focusout',e=>{
  if(e.target.closest('.effortScale')&&picker)syncPower(pickedRoom())
})
function pickerKeys(e){
  if(!picker||e.isComposing||e.keyCode===229)return
  const key=e.key,search=$('#modelSearch')
  const handle=()=>{e.preventDefault();e.stopPropagation()}
  if(key==='Escape'){
    handle()
    if(picker.page!=='main')viewPicker('main')
    else closePicker(true)
    return
  }
  if(!panel.contains(e.target))return
  if(!search&&picker.page==='main'&&pickedRoom().options?.model?.choices?.length&&
      (key==='/'||key==='f'&&e.metaKey||key.length===1&&!e.altKey&&!e.ctrlKey&&!e.metaKey&&key.trim())){
    handle()
    viewPicker('models')
    if(!e.metaKey&&key!=='/'){$('#modelSearch').value=key;filterModels()}
    return
  }
  const models=$$('#modelPicker [data-model]:not([hidden]):enabled')
  const levels=$$('#modelPicker [role=radio]:enabled')
  const level=levels.indexOf(e.target)
  if(key==='Enter'&&e.target===search){
    handle()
    if(!e.repeat)models[0]?.click()
    return
  }
  if(!search&&levels.length&&(key==='Home'||key==='End')){
    handle()
    levels[key==='Home'?0:levels.length-1].focus({preventScroll:true})
    return
  }
  if(!search&&levels.length&&(key==='ArrowLeft'||key==='ArrowRight')){
    handle()
    const at=level>=0?level:levels.findIndex(b=>b.getAttribute('aria-checked')==='true')
    const index=at<0?0:Math.max(0,Math.min(levels.length-1,at+(key==='ArrowLeft'?-1:1)))
    levels[index].focus({preventScroll:true})
    return
  }
  if(key==='ArrowDown'||key==='ArrowUp'){
    handle()
    const choices=search?models:$$('#modelPicker button:enabled:not([hidden]):not([tabindex="-1"])')
    const i=choices.indexOf(e.target)
    const next=i<0?(key==='ArrowDown'&&models.length?choices.indexOf(models[0]):key==='ArrowDown'?0:choices.length-1):(i+(key==='ArrowDown'?1:-1)+choices.length)%choices.length
    choices[next]?.focus()
    return
  }
  if(key==='?'&&!search)handle()
}
document.addEventListener('keydown',pickerKeys,true)
function outsidePicker(e){
  if(picker&&!panel.contains(e.target)&&!pickerAnchor()?.contains(e.target))closePicker()
}
document.addEventListener('pointerdown',outsidePicker,true)
document.addEventListener('focusin',outsidePicker)
window.addEventListener('resize',placePicker)
document.addEventListener('scroll',e=>{
  if(picker&&(e.target===board||e.target.matches?.('.work,.dialogbody')))placePicker()
},true)
