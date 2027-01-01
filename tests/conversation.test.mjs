import test from 'node:test'
import assert from 'node:assert/strict'
import {parseCommand} from '../engine/commands.mjs'
import {Desk} from '../engine/desk.mjs'
import {Board} from '../engine/board.mjs'
import {invoke} from '../engine/voice-tools.mjs'

test('short follow-up questions and requests not to act stay out of prompts',()=>{
  for(const text of ['它进度怎么样了？','刚才那个做完了吗','那它现在还在跑吗？','他做到哪一步了','Claude 现在怎么样了','那边有进展吗']){
    assert.equal(parseCommand(text).action,'progress',text)
  }
  for(const text of ['那它还剩多少额度？','他用的什么模型','它现在的推理强度呢']){
    assert.equal(parseCommand(text).action,'inspect',text)
  }
  for(const text of ['我只是问问，先别派任务','你觉得要不要让 Codex 跑一下测试？','先讨论一下，暂时不要执行。','先别取消任务','先不要让 Claude 改代码','我没让你派单','就聊聊，不要做任何事']){
    assert.equal(parseCommand(text).action,'chat',text)
  }
  assert.equal(parseCommand('别说了，继续干活').action,'silence')
  for(const text of ['查一下进度条的渲染代码','分析登录状态的代码','实现记住密码','检查它的状态机','检查模型选择界面，先不要提交']){
    assert.deepEqual(parseCommand(text),{action:'send',agent:'',text})
  }
})

test('a follow-up stays with the last mentioned member, not the selected task recipient',async()=>{
  const desk=new Desk({emit:()=>{}})
  desk.select(process.cwd(),'codex')
  assert.match(desk.local('问一下 Claude 的进度'),/Claude/)
  assert.match(desk.local('查进度'),/Claude/)
  assert.match(desk.local('它进度怎么样了？'),/Claude/)
  assert.match(await desk.local('那它的额度呢'),/Claude/)
  assert.match(await desk.local('那 Kimi 呢？'),/Kimi/)
  assert.equal(desk.agent,'codex')
  await desk.local('大家的进度')
  assert.match(desk.local('查进度'),/Codex/)
  desk.local('问一下 Claude 的进度')
  desk.select(desk.cwd,'kimi')
  assert.match(desk.local('查进度'),/Kimi/)
  assert.ok([...desk.rooms.values()].every(r=>!r.s.task&&!r.job&&!r.waiting))
})

test('the composer follows automatic queries and respects explicit lane selection',()=>{
  const desk=new Desk({emit:()=>{}})
  desk.select(process.cwd(),'codex')
  const board=new Board(desk,{codex:true,claude:true,kimi:true})
  const message=(text,action)=>board.handle({op:'message',cwd:desk.cwd,group:'',agent:'codex',task:'',text,action})
  assert.match(message('Claude 进度'),/Claude/)
  assert.match(message('查进度'),/Claude/)
  assert.match(message('查进度','send'),/Codex/)
  assert.equal(desk.agent,'codex')
})

test('a conflicting address cannot silently override the selected lane, even for queued messages',()=>{
  const panels=[]
  const desk=new Desk({emit:e=>{if(e.type==='panel')panels.push(e.payload)}})
  desk.select(process.cwd(),'codex')
  const board=new Board(desk,{})
  const message=(text,action)=>board.handle({op:'message',cwd:desk.cwd,group:'',agent:'codex',task:'',text,action})
  for(const action of ['send','queue','redirect']){
    assert.throws(()=>message('让 Claude 只读查一下测试入口',action),/点名.*不同/)
    assert.throws(()=>message('Codex 查目录，Claude 看测试',action),/分工/)
  }
  assert.match(message('取消当前任务','send'),/没有正在执行/)
  message('我只是问问，先别派单','send')
  assert.ok(panels.some(p=>p.kind==='answer'&&p.text.includes('没有派发')))
  assert.ok([...desk.rooms.values()].every(r=>!r.s.task&&!r.job&&!r.waiting))
})

test('late speech cannot target a new selection or a reset idle conversation',async()=>{
  const desk=new Desk({emit:()=>{}})
  desk.select(process.cwd(),'codex')
  const first=desk.snapshot()
  await desk.reset(desk.room(desk.cwd,'codex'))
  assert.match(desk.local('取消任务',first),/变更/)
  const second=desk.snapshot()
  desk.select(desk.cwd,'kimi')
  assert.match(desk.local('切换到 Claude',second),/变更/)
  assert.equal(desk.agent,'kimi')
  desk.select(desk.cwd,'codex')
  assert.match(desk.dispatch({action:'cancel',agent:'codex'},second,true),/变更/)
})

test('a memory request or correction in a create call is conversation, not a team error',async()=>{
  const desk=new Desk({emit:()=>{}})
  desk.select(process.cwd(),'codex')
  const target=desk.snapshot()
  for(const text of ['我在准备一个读书会，名字叫“小岛”。你只要记住，不要派任务。','刚才那个名字改成“月亮”，其他不变。']){
    const answer=await invoke({name:'create',arguments:{text}},cmd=>desk.dispatch(cmd,target,true),target)
    assert.match(answer,/未派单/)
  }
  assert.deepEqual(desk.snapshot(),target)
})

test('a spoken reference can address a member without changing unnamed tasks',()=>{
  const context={subject:'claude',field:'progress'}
  const parse=text=>parseCommand(text,undefined,undefined,context)
  assert.deepEqual(parse('那让它继续吧，先只读看看'),{action:'send',agent:'claude',text:'继续吧，先只读看看'})
  assert.deepEqual(parse('给刚才那位补充一下，别提交'),{action:'send',agent:'claude',text:'别提交'})
  assert.deepEqual(parse('取消它的任务'),{action:'cancel',agent:'claude'})
  assert.deepEqual(parse('再帮我查一下测试入口'),{action:'send',agent:'',text:'再帮我查一下测试入口'})
  assert.equal(parseCommand('让它接着做').action,'clarify')
})

test('fillers do not drop an explicit recipient or turn questions into work',()=>{
  for(const [text,member] of [
    ['再帮我问问 Claude，刚才做到哪儿了？','claude'],
    ['现在只查克劳德的进度。','claude'],
    ['Codex 后台跑得怎么样了','codex'],
    ['Kimi 现在有没有在运行的任务？','kimi'],
    ['刚刚让克劳德做的那件事结束了吗？','claude'],
    ['那它现在忙不忙？',''],['它现在是什么状态',''],['上一轮还在跑吗','']
  ])assert.deepEqual(parseCommand(text),{action:'progress',agent:member},text)
  for(const text of ['先不要启动任务','不要派新任务。刚才我让它读文件还是改文件？','要不让它查一下？','我只是在问，别给他安排任务','不用执行，我只是想先聊聊']){
    assert.equal(parseCommand(text).action,'chat',text)
  }
  assert.equal(parseCommand('先让 Codex 找问题').agent,'codex')
  assert.deepEqual(parseCommand('现在给克劳德派个任务。只查看测试文件'),{action:'send',agent:'claude',text:'只查看测试文件'})
  assert.deepEqual(parseCommand('请告诉 Claude 别改了'),{action:'cancel',agent:'claude'})
  assert.equal(parseCommand('先别执行这个命令，分析一下原因').action,'send')
  assert.equal(parseCommand('不要让用户看到错误堆栈').action,'send')
})

test('negative examples in a prompt and no-tool constraints remain valid tasks',()=>{
  for(const text of ['只回复一个词，不要调用工具','写一条关于“先别派单”的回归测试','实现一个不派单按钮','把 README 里“不要派任务”删掉','不要调用工具，原样回复这个数字']){
    assert.deepEqual(parseCommand(text),{action:'send',agent:'',text})
  }
  assert.equal(parseCommand('Claude 帮忙实现一个不派单按钮').agent,'claude')
  assert.equal(parseCommand('我想请 Claude 看看这个问题').agent,'claude')
  assert.equal(parseCommand('这次别给我派任务，只讨论一下').action,'chat')
  assert.equal(parseCommand('项目名叫夏天，只需记住，不要操作').action,'chat')
})

test('elliptical questions only repeat the previous read-only lookup',()=>{
  const parse=text=>parseCommand(text,undefined,undefined,{subject:'kimi',field:'quota'})
  for(const text of ['刚才那个呢？','那他呢','那还有多少额度呢']){
    assert.deepEqual(parse(text),{action:'inspect',field:'quota',agent:'kimi'},text)
  }
  assert.deepEqual(parse('你帮我看看它的进度'),{action:'progress',agent:'kimi'})
  assert.deepEqual(parse('帮我看下 Claude 的进度'),{action:'progress',agent:'claude'})
  assert.deepEqual(parse('跟他说先别写代码'),{action:'cancel',agent:'kimi'})
  assert.equal(parseCommand('刚才那个呢？').action,'clarify')
})

test('a delayed composer event cannot cross a reset or turn steering into new work',async()=>{
  const desk=new Desk({emit:()=>{}})
  desk.select(process.cwd(),'codex')
  const board=new Board(desk,{codex:true,claude:true,kimi:true})
  const original=desk.room(desk.cwd,'codex')
  const event={op:'message',action:'send',agent:'codex',cwd:desk.cwd,group:'',task:'',text:'只看测试',key:original.s.key}
  await desk.reset(original)
  const fresh=desk.room(desk.cwd,'codex')
  assert.throws(()=>board.handle(event),/会话已经切换/)
  assert.throws(()=>board.handle({...event,key:fresh.s.key,whileBusy:true}),/已经结束/)
  assert.equal(fresh.s.task,'')
})

test('multi-recipient wording and a request for a draft always wait for review',async()=>{
  const proposals=[]
  const desk=new Desk({emit:event=>{if(event.type==='proposal')proposals.push(event.payload)}})
  desk.select(process.cwd(),'codex')
  const target=desk.snapshot()
  for(const text of ['给 Claude 派个任务，查文档，Codex 补测试','给 Claude 派个任务，查文档，先做草稿等我确认','给 Claude 派个任务，查文档，另一个看测试']){
    const result=await invoke({name:'assign',arguments:{text}},cmd=>desk.dispatch(cmd,target,true),target)
    assert.match(result,/面板.*尚未执行/)
    assert.equal(proposals.at(-1).source,text)
  }
  assert.deepEqual(desk.snapshot(),target)
})

test('a request to approve first survives a single-recipient tool or an explicit lane',async()=>{
  const plans=[]
  const desk=new Desk({emit:e=>{if(e.type==='proposal')plans.push(e.payload)}})
  desk.select(process.cwd(),'codex')
  const board=new Board(desk,{})
  const target=desk.snapshot()
  const order='给 Claude 派个任务，查文档，先做草稿等我确认'
  const run=cmd=>desk.dispatch(cmd,target,true)
  assert.equal(desk.propose('让 Claude 写一份方案草稿'),null)
  assert.equal(desk.propose('让 Claude 把按钮名改成“等我确认”'),null)
  assert.equal(desk.propose('给 Claude 派个任务，检查页面，不要运行测试'),null)
  assert.match(desk.local(order),/尚未执行/)
  assert.equal(plans.at(-1).source,order)
  assert.match(desk.local('让 Claude 审查文档，先让我确认'),/尚未执行/)
  for(const name of ['send','redirect','queue']){
    const text='查文档，等我确认再执行'
    assert.match(await invoke({name,arguments:{agent:'Claude',text}},run,target),/尚未执行/)
    assert.deepEqual(Object.keys(plans.at(-1).jobs),['claude'])
    assert.match(board.handle({op:'message',cwd:desk.cwd,agent:'claude',task:'',group:'',action:name,text}),/尚未执行/)
    assert.deepEqual(Object.keys(plans.at(-1).jobs),['claude'])
  }
  const heard='让 Claude 检查项目，先别执行'
  assert.match(await invoke({name:'send',arguments:{agent:'Claude',text:'检查项目'}},run,{...target,heard}),/尚未执行/)
  assert.equal(plans.at(-1).source,heard)
  assert.match(await invoke({name:'send',arguments:{agent:'Claude',text:'给 Claude 派个任务，查文档，另一个看测试'}},run,target),/尚未执行/)
  assert.equal(plans.at(-1).ambiguous,true)
  assert.deepEqual(desk.snapshot(),target)
})

test('conversation breaks and negative requests never become new work',()=>{
  for(const text of ['先别做任何操作。要是下雨就换地方。','什么都不要做','别动，先听我说','我只是想讨论下','让我想想','我还没说完','先别动，我想一下','先别停，继续跑','只问一下进度，先别给他发新任务']){
    assert.equal(parseCommand(text).action,'chat',text)
  }
  for(const text of ['等一下','等等','先等会儿','别说了，任务继续','等一下，先听我说','先停一下，我还没说完'])assert.equal(parseCommand(text).action,'silence',text)
})

test('a spoken stop needs a clear task or a resolvable member',async()=>{
  const parse=text=>parseCommand(text,undefined,undefined,{subject:'kimi'})
  assert.deepEqual(parse('把 Claude 的任务停掉'),{action:'cancel',agent:'claude'})
  assert.deepEqual(parse('那把它停掉'),{action:'cancel',agent:'kimi'})
  assert.deepEqual(parse('先帮我把它的任务停了吧'),{action:'cancel',agent:'kimi'})
  assert.equal(parseCommand('把它停掉').action,'clarify')
  for(const text of ['把所有的任务都停掉','取消小明的任务','现在给小明派个任务，查一下测试入口','把小明的任务停掉']){
    assert.equal(parse(text).action,'clarify',text)
  }
  assert.equal(parse('把开发服务器停掉').action,'send')
  assert.deepEqual(parse('Claude 那个任务现在做得怎么样了'),{action:'progress',agent:'claude'})
  const desk=new Desk({emit:()=>{}})
  desk.select(process.cwd(),'codex')
  const cancel=text=>invoke({name:'cancel',arguments:{text,agent:'Claude'}},cmd=>desk.dispatch(cmd))
  assert.match(await cancel(''),/未执行/)
  assert.match(await cancel('停一下'),/仅停止播报/)
  assert.match(await cancel('把 Claude 的任务停掉'),/没有正在执行/)
})

test('a provider transcript can prevent a conflicting tool call',async()=>{
  const desk=new Desk({emit:()=>{}})
  desk.select(process.cwd(),'codex')
  const target=desk.snapshot()
  const ask=(heard,args)=>invoke({name:'codecue',arguments:args},cmd=>desk.dispatch(cmd,target,true),{...target,heard})
  assert.match(await ask('问一下 Claude 的进度',{action:'send',agent:'',text:'检查文件'}),/Claude/)
  assert.match(await ask('先别做任何操作',{action:'send',agent:'',text:'检查文件'}),/未派单/)
  assert.match(await ask('让 Claude 检查测试',{action:'send',agent:'',text:'Codex 检查测试'}),/未执行/)
  assert.match(await ask('让 Claude 检查测试',{action:'cancel',agent:'Claude',text:''}),/未执行/)
  assert.deepEqual(desk.snapshot(),target)
})
