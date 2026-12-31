import test from 'node:test'
import assert from 'node:assert/strict'
import { parseAssignment } from '../engine/assignment.mjs'
import { invoke, instructions, tool } from '../engine/voice-tools.mjs'
import { Desk } from '../engine/desk.mjs'

test('two or three assignments preserve the original phrase and order', () => {
  const source = '小Q，让 Claude Code 分析问题，Codex CLI 写代码，Kimi 做 Review。'
  const draft = parseAssignment(source)
  assert.deepEqual(draft, { source, jobs: { claude: '分析问题', codex: '写代码', kimi: '做 Review' }, constraint: '' })
  assert.deepEqual(Object.keys(draft.jobs), ['claude', 'codex', 'kimi'])
  assert.deepEqual(parseAssignment('请让 Kimi 查登录，接着交给 Codex 写测试。').jobs,
    { kimi: '查登录', codex: '写测试' })
})

test('unpunctuated dictation supports names, aliases and shared limits', () => {
  const source = '先让克劳德查路由科德克斯检查前端然后让基米排查后端大家都先只读不要改文件'
  assert.deepEqual(parseAssignment(source), { source,
    jobs: { claude: '查路由', codex: '检查前端', kimi: '排查后端' }, constraint: '先只读不要改文件' })
  const short = '基米读 README 再让 Code X 看测试，先不要改文件。'
  assert.deepEqual(parseAssignment(short), { source: short,
    jobs: { kimi: '读 README', codex: '看测试' }, constraint: '先不要改文件' })
})

test('@ names, task details, and explicit shared constraints', () => {
  const source = '只读，@Codex：前端测试，重点是 Safari\n＠Claude Code：审查后端接口\n共同要求：列出文件和行号。'
  assert.deepEqual(parseAssignment(source), { source, jobs: {
    codex: '前端测试，重点是 Safari', claude: '审查后端接口'
  }, constraint: '只读。列出文件和行号' })
  assert.deepEqual(parseAssignment('Kimi 查 Codex 的日志，Claude 跑全部测试').jobs,
    { kimi: '查 Codex 的日志', claude: '跑全部测试' })
})

test('single tasks, progress, comparisons and ambiguous roles are not split', () => {
  for (const s of [
    '', '查进度', '让 Kimi 分析问题', '问一下 Claude 的进度', '请看 openai/codex 和 claude.md',
    '分析一下 Kimi 和 Codex 的区别', 'Kimi 查进度，Codex 做完了吗？', '让 Claude 看 Codex 的测试',
    'Kimi 和 Codex 一起查登录问题', '让 Kimi、Claude、Codex 各看一下', 'Kimi 看前端，Codex',
    'Kimi 检查文档，Kimi 再写测试', 'Kimi 检查文档，Codex 写测试，Kimi 做复查',
    '先不要让 Kimi 改前端，Codex 改后端', '你觉得 Kimi 写接口，Codex 写测试怎么样？',
    '1 号分析问题，2 号写代码，3 号做 Review', '取消 Kimi 和 Claude 的任务'
  ]) assert.equal(parseAssignment(s), null, s)
})

test('cloud providers can request a single confirmation draft using full source text', async () => {
  assert.ok(tool.parameters.properties.action.enum.includes('assign'))
  assert.match(instructions('codex'), /只调用一次 assign.*禁止拆成多次 send.*面板确认/)
  const source = '让 Kimi 查登录，Codex 写测试，Claude 审查，统一要求：先别提交'
  const args = { action: 'assign', agent: '', text: source }
  for (const input of [args, JSON.stringify(args), { ...args, action: 'send', agent: 'kimi' }]) {
    const calls = []
    const result = await invoke({ name: tool.name, arguments: input }, command => {
      calls.push(command)
      return '请在面板确认。'
    })
    assert.deepEqual(calls, [args])
    assert.equal(result, '请在面板确认。')
  }
  const empty = await invoke({ name: tool.name, arguments: { ...args, text: '  ' } }, () => assert.fail('empty assignment'))
  assert.match(empty, /未执行/)
})

test('single-agent sends and progress keep their existing contract', async () => {
  for (const args of [{ action: 'send', agent: 'kimi', text: '检查 Codex 的补丁' },
    { action: 'progress', agent: 'claude', text: '' }]) {
    const calls = []
    await invoke({ name: tool.name, arguments: args }, cmd => calls.push(cmd))
    assert.deepEqual(calls, [args])
  }
})

test('dictation and voice tools only prepare proposals until the user confirms', async () => {
  const events = []
  const desk = new Desk({ emit: event => events.push(event) })
  desk.select(process.cwd(), 'claude')
  const target = desk.snapshot()
  const source = '让 Kimi 读取 alpha.txt，Codex 读取 beta.txt，Claude 读取 gamma.txt。共同要求：只读，不要修改文件。'
  const remote = cmd => desk.dispatch(cmd, target, true)
  desk.local(source, target)
  await invoke({ name: 'codecue', arguments: { action: 'assign', text: source } }, remote)
  const drafts = events.filter(e => e.type === 'proposal').map(e => e.payload)
  assert.equal(drafts.length, 2)
  for (const draft of drafts) {
    assert.equal(draft.source, source)
    assert.deepEqual(draft.jobs, { kimi: '读取 alpha.txt', codex: '读取 beta.txt', claude: '读取 gamma.txt' })
    assert.equal(draft.constraint, '只读，不要修改文件')
  }
  assert.deepEqual(desk.snapshot(), target)
  assert.equal(desk.pending.length, 0)
})

test('tool-specific instructions split and ambiguous named commands stay unsent', () => {
  const events = []
  const desk = new Desk({emit:e=>events.push(e)})
  desk.select(process.cwd(),'kimi')
  desk.local('让 Kimi 用内置编辑工具修改 alpha.txt，Codex 读取 beta.txt，Claude 读取 gamma.txt。')
  assert.deepEqual(events.find(e=>e.type==='proposal').payload.jobs, {
    kimi:'用内置编辑工具修改 alpha.txt',codex:'读取 beta.txt',claude:'读取 gamma.txt'
  })
  desk.local('Kimi 和 Claude 一起查登录问题')
  assert.deepEqual(events.filter(e=>e.type==='proposal').at(-1).payload.jobs,{})
  assert.equal(desk.room(process.cwd(),'kimi').s.phase,'idle')
})

test('four spoken instance names split into stable IDs and preserve an object noun',()=>{
  const team=['前端','后端','前端测试','小王'].map((name,i)=>({id:'agent-'+i,cli:'codex',name}))
  const source='让前端修复后端接口，后端写文档，前端测试查用例，小王负责审核，统一要求先别提交'
  assert.deepEqual(parseAssignment(source,team),{source,jobs:{
    'agent-0':'修复后端接口','agent-1':'写文档','agent-2':'查用例','agent-3':'负责审核'
  },constraint:'先别提交'})
  assert.equal(parseAssignment('让 Codex 看首页，后端写文档',team),null)
})

test('cloud tool validates structured additions and existing member names',async()=>{
  const context={team:[{id:'agent-r',cli:'claude',name:'评审员'}],providers:[{id:'codex',name:'Codex CLI'}]}
  const dispatches=[]
  const call=args=>invoke({name:tool.name,arguments:JSON.stringify(args)},cmd=>{dispatches.push(cmd);return '受理'},context)
  const request={action:'create',agent:'',text:'新增两人分工',members:[
    {cli:'Codex',name:'前端',text:'页面'},{cli:'codex',name:'后端',text:'接口'}
  ],jobs:[{agent:'评审员',text:'审核'}]}
  assert.equal(await call(request),'受理')
  assert.deepEqual(dispatches[0],{action:'create',text:request.text,members:[
    {cli:'codex',name:'前端',role:'',text:'页面'},{cli:'codex',name:'后端',role:'',text:'接口'}
  ],jobs:{'agent-r':'审核'}})
  assert.match(await call({...request,members:[{cli:'NoSuchCLI'}]}),/未执行/)
  assert.match(await call({...request,jobs:[{agent:'不存在',text:'删除'}]}),/未执行/)
  assert.match(await call({action:'send',agent:'不存在',text:'写代码'}),/未执行/)
  assert.equal(dispatches.length,1)
})
