import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { setImmediate } from 'node:timers/promises'
import { Desk } from '../engine/desk.mjs'
import { VoiceRouter } from '../engine/voice-router.mjs'

// Use the real Desk and both wire adapters, with no CLI, disk state or network.
function fixture(t) {
  const events = [], sockets = [], jobs = []
  const emit = e => events.push(e)
  const backend = { open: async () => ({ id: 'local', run(text, callbacks) {
    const { promise, resolve } = Promise.withResolvers()
    jobs.push({ text, ...callbacks, finish: () => resolve({ status: 'done' }) })
    return { result: promise, cancel: async () => resolve({ status: 'cancelled' }) }
  } }) }
  const desk = new Desk({ emit, backend, notify: content => router.notify(content), onTeamChanged: () => router.teamChanged() })
  const router = new VoiceRouter({ desk, emit, connect(url, { headers }) {
    const ws = Object.assign(new EventEmitter(), { url, headers, out: [], readyState: 1 })
    ws.send = str => ws.out.push(JSON.parse(str))
    ws.event = (type, fields) => ws.emit('message', JSON.stringify({ type, ...fields }))
    ws.close = () => { ws.readyState = 3; ws.emit('close') }
    sockets.push(ws)
    return ws
  } })
  desk.select(process.cwd(), 'kimi')
  function start(provider, voiceId, autoSpeak = true) {
    router.handle({ type: 'cloudStart', provider, voiceId, autoSpeak, apiKey: 'test-' + provider })
    const ws = sockets.at(-1)
    ws.emit('open')
    ws.event('session.created')
    return ws
  }
  t.after(() => { router.stop(); sockets.forEach(ws => ws.event('session.closed')) })
  return { router, desk, start, events, jobs, sockets }
}

test('switching providers isolates credentials, stale audio and commands without cancelling a busy CLI', async t => {
  const { router, desk, start, events, jobs } = fixture(t)
  const seed = start('seeduplex', 'v1')
  assert.equal(new URL(seed.url).hostname, 'openspeech.bytedance.com')
  assert.deepEqual(seed.headers, { 'X-Api-Key': 'test-seeduplex' })
  const call = { name: 'codecue', arguments: JSON.stringify({ action: 'send', text: '读取测试' }) }
  seed.event('response.function_call_arguments.done', { items: [{ ...call, call_id: '1' }] })
  await setImmediate()
  const before = desk.snapshot()
  assert.equal(before.running.kimi, true)
  const mini = start('minicpm', 'v2')
  assert.equal(new URL(mini.url).hostname, 'api.modelbest.cn')
  assert.deepEqual(mini.headers, { Authorization: 'Bearer test-minicpm' })
  seed.event('response.output_audio.delta', { delta: 'late' })
  seed.event('response.function_call_arguments.done', { items: [{ ...call, call_id: '2' }] })
  router.handle({ type: 'cloudStop', voiceId: 'v1' })
  const audio = Buffer.alloc(4).toString('base64')
  mini.event('response.spoken.delta', { audio })
  const next = start('seeduplex', 'v3')
  mini.event('response.spoken.delta', { audio })
  mini.event('response.tool_call.done', { tool_call_id: '3', call: { name: 'codecue', arguments: { action: 'cancel' } } })
  router.handle({ type: 'audio', voiceId: 'v2', data: 'old' })
  router.handle({ type: 'audio', voiceId: 'v3', data: 'new' })
  next.event('response.output_audio.delta', { delta: 'current' })
  await setImmediate()
  assert.deepEqual(next.out.filter(e => e.audio).map(e => e.audio), ['new'])
  assert.deepEqual(events.filter(e => e.type === 'audio').map(e => e.voiceId), ['v2', 'v3'])
  assert.deepEqual(events.filter(e => e.status === 'ready').map(e => e.voiceId), ['v1', 'v2', 'v3'])
  assert.ok([seed, mini, next].every(ws => ws.out.every(e => !('voiceId' in e))))
  assert.doesNotMatch(JSON.stringify(events), /test-seeduplex|test-minicpm/)
  assert.deepEqual(desk.snapshot(), before)
  assert.deepEqual(desk.room(desk.cwd, 'kimi').s.queue, [])
  assert.deepEqual(jobs.map(j => j.text), ['读取测试'])
  jobs[0].finish()
  await setImmediate()
  assert.equal(desk.room(desk.cwd, 'kimi').s.phase, 'done')
})

test('unknown providers do not open a connection or expose credentials', t => {
  const { router, sockets, events } = fixture(t)
  router.handle({ type: 'cloudStart', provider: 'other', apiKey: 'not-for-export', voiceId: 'invalid' })
  assert.equal(sockets.length, 0)
  assert.equal(events.at(-1).voiceId, 'invalid')
  assert.equal(events.at(-1).status, 'error')
  assert.doesNotMatch(JSON.stringify(events), /not-for-export/)
})

const image = { type: 'videoFrame', width: 1, height: 1,
  data: '/9j/2wBDAAEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQH/wAALCAABAAEBAREA/8QAJgABAAAAAAAAAAAAAAAAAAAAABABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQAAPwA//9k=' }
function second(router, voiceId) {
  const data = Buffer.alloc(640).toString('base64')
  for (let i = 0; i < 50; i++) router.handle({ type: 'audio', voiceId, data })
}

test('active omni voice ID binds pre-ready frame, subsequent audio and cloud progress', t => {
  const { router, sockets, events } = fixture(t)
  const voiceId = 'video'
  router.handle({ type: 'cloudStart', provider: 'minicpm', voiceId, video: true, apiKey: 'test-video' })
  const ws = sockets[0]
  router.handle({ ...image, voiceId })
  ws.emit('open')
  second(router, voiceId)
  assert.equal(ws.out.length, 1)
  ws.event('session.created')
  router.handle({ ...image, data: 'malformed-old-frame', voiceId: 'expired' })
  router.handle({ type: 'videoFrame' })
  second(router, 'expired')
  second(router, voiceId)
  assert.equal(ws.out.length, 2)
  assert.deepEqual(ws.out[1].input.video_frames, [image.data])
  assert.deepEqual(events.at(-1), { type: 'videoSent', voiceId, sent: 1, width: 1, height: 1 })
  ws.event('response.unit.committed', { unit_index: 0 })
  assert.deepEqual(events.at(-1), { type: 'voiceProgress', voiceId, confirmed: 1, video: true })
  second(router, voiceId)
  router.handle({ type: 'cloudStop', voiceId })
  router.handle({ ...image, voiceId })
  second(router, voiceId)
  ws.event('response.unit.committed', { unit_index: 1 })
  assert.equal(ws.out.at(-1).type, 'session.close')
  assert.equal(events.filter(e => e.type === 'voiceProgress').length, 1)
  assert.ok(!JSON.stringify(events).includes(image.data))
})

test('only an explicit boolean opt-in on MiniCPM allows screen input', t => {
  const { router, sockets, events } = fixture(t)
  for (const [provider, video] of [['minicpm', undefined], ['minicpm', 'true'], ['seeduplex', true]]) {
    const voiceId = 'audio-' + sockets.length
    router.handle({ type: 'cloudStart', provider, voiceId, video, apiKey: 'offline-test' })
    const ws = sockets.at(-1)
    ws.emit('open')
    ws.event('session.created')
    router.handle({ ...image, voiceId })
    second(router, voiceId)
    assert.ok(!JSON.stringify(ws.out).includes(image.data))
    if (provider === 'minicpm') {
      assert.equal(new URL(ws.url).searchParams.get('mode'), 'audio')
      assert.ok(!('video_frames' in ws.out[1].input))
      ws.event('response.unit.committed', { unit_index: 0 })
      assert.deepEqual(events.at(-1), { type: 'voiceProgress', confirmed: 1, voiceId })
    } else assert.equal(ws.out.filter(e => e.type === 'input_audio_buffer.append').length, 50)
  }
  assert.ok(!events.some(e => e.type === 'videoSent'))
})

test('MiniCPM notifications follow the active autoSpeak setting and contain only safe task states', async t => {
  const { router, desk, jobs, start } = fixture(t)
  const mini = start('minicpm', 'active', false)
  const notices = () => mini.out.filter(e => e.type === 'input.standalone_event').map(e => e.content)
  const room = desk.room(desk.cwd, 'kimi')
  desk.local('执行内部任务')
  await setImmediate()
  const job = jobs[0]
  job.onTool({ id: 'a', title: '内部文件名', status: 'completed', kind: 'read' })
  const permission = () => job.onPermission({ title: '内部审批', detail: '内部参数', options: [] })
  const denied = permission()
  assert.deepEqual(notices(), [])
  desk.answer(room, room.s.permission.id, null)
  await denied
  router.handle({ type: 'autoSpeak', voiceId: 'active', enabled: true })
  router.handle({ type: 'autoSpeak', voiceId: 'old', enabled: false })
  const pending = permission()
  desk.answer(room, room.s.permission.id, null)
  await pending
  job.onText('内部回复')
  job.finish()
  await setImmediate()
  assert.deepEqual(notices(), [
    'Kimi Code，等待确认。最近的操作是读文件，已完成',
    'Kimi Code，本轮结束。最近的操作是读文件，已完成'
  ])
  desk.announce(desk.room('another-project', 'claude'), '另一个项目')
  assert.equal(notices().length, 2)
  router.handle({ type: 'autoSpeak', voiceId: 'active', enabled: false })
  desk.announce(room, '本地播报')
  assert.equal(notices().length, 2)
  assert.doesNotMatch(JSON.stringify(mini.out), /内部任务|内部文件名|内部审批|内部参数|内部回复|本地播报/)
})


function conversation({router, start}, provider, voiceId = 'team') {
  const ws = start(provider, voiceId)
  let number = 0
  return async (args, speechStart = true) => {
    if (speechStart) router.handle({ type: 'speechStart', voiceId })
    const { action, ...fields } = args, id = String(++number)
    if (provider === 'minicpm') {
      ws.event('response.tool_call.done', { tool_call_id: id, call: { name: action, arguments: fields } })
    } else {
      ws.event('response.function_call_arguments.done', {
        items: [{ call_id: id, name: 'codecue', arguments: args }]
      })
    }
    await setImmediate()
    return provider === 'minicpm' ? ws.out.at(-1).content : ws.out.at(-1).items[0].content[0].text
  }
}

for(const provider of ['minicpm','seeduplex']){
  test(provider+' follows the last spoken subject without silently retargeting work', async t => {
    const f = fixture(t), { desk, jobs, sockets } = f
    const say = conversation(f, provider)
    const progress = agent => say({ action: 'progress', agent })
    assert.match(await progress('Claude'), /Claude/)
    assert.match(await progress(''), /Claude/)
    assert.match(await say({action:'inspect', field:'login', agent:'它'}), /Claude/)
    assert.match(await say({action:'send', agent:'', text:'那它现在用的什么模型？'}), /Claude/)
    assert.match(await say({action:'send', agent:'', text:'那它还在运行吗？'}), /Claude.*等待任务/)
    assert.match(await say({action:'inspect', field:'quota', agent:'Codex'}), /Codex/)
    assert.match(await progress(''), /Codex/)
    assert.equal(desk.agent, 'kimi')
    assert.equal(sockets.length, 1)
    assert.equal(jobs.length, 0)
    await say({action:'send', agent:'', text:'检查测试入口'})
    assert.equal(desk.room(desk.cwd, 'kimi').s.phase, 'running')
    assert.equal(desk.room(desk.cwd, 'codex').s.phase, 'idle')
    assert.match(await progress('刚才那个'), /Kimi/)
    assert.match(await progress('Claude'), /Claude/)
    assert.match(await say({action:'cancel', agent:'', text:''}),/未执行/)
    assert.equal(desk.room(desk.cwd, 'kimi').s.phase,'running')
    await say({ action:'cancel', agent:'', text:'取消当前任务' })
    assert.equal(desk.room(desk.cwd, 'kimi').s.phase, 'cancelled')
  })

  test(provider+' follows a named interruption even when a different member is selected', async t => {
    const f = fixture(t), {desk, router} = f
    const say = conversation(f, provider)
    await say({action:'send', agent:'Claude', text:'找测试入口'})
    assert.match(await say({action:'progress',agent:'它'}), /Claude.*执行中/)
    await say({action:'switch',agent:'Codex'})
    assert.match(await say({action:'progress',agent:'它'}), /Codex/)
    await say({action:'queue',agent:'Claude',text:'优先看登录'})
    router.notify('Kimi Code，本轮结束')
    assert.match(await say({action:'progress', agent:''}), /Claude.*排队/)
    assert.equal(desk.agent,'codex')
    assert.equal(f.jobs.length,1)
    await say({action:'cancel', agent:'Claude', text:'停止 Claude 当前任务'})
  })

  test(provider+' scopes references to the conversation, selection and team', async t => {
    const f = fixture(t), { desk } = f
    const say = conversation(f, provider)
    const progress = (agent='') => say({action:'progress', agent})
    await progress('Claude')
    desk.select(desk.cwd, 'codex')
    assert.match(await progress(), /Codex/)
    await progress('Claude')
    await desk.reset(desk.room(desk.cwd,'claude'))
    assert.match(await progress(), /Codex/)
    await progress('Claude')
    await say({action:'inspect',field:'overview',agent:''})
    assert.match(await progress(), /Codex/)
    await progress('Claude')
    const next = conversation(f, provider, 'new-call')
    assert.match(await next({action:'progress', agent:''}), /Codex/)
    const [front] = desk.updateTeam({action:'add',name:'前端',cli:'codex'})
    desk.select(desk.cwd, 'kimi')
    await next({action:'progress',agent:'前端'})
    assert.match(await next({action:'progress',agent:''}), /前端/)
    assert.match(await next({action:'progress',agent:'Codex'}), /多个会话/)
    desk.updateTeam({action:'remove',agent:front.id})
    assert.match(await next({action:'progress',agent:''}), /Kimi/)
    assert.deepEqual(f.jobs, [])
  })

  test(provider+' does not turn conversational context into a coding task', async t => {
    const f = fixture(t)
    const say = conversation(f, provider)
    for (const text of ['我在做一个网站，先记住这个名字就好。','记住，项目代号叫晨光。','还记得我刚才说的项目叫什么吗？','刚才那个项目叫什么？','你刚才说的第二个是什么？']) {
      assert.match(await say({action:'send', agent:'Codex', text}), /未派单/)
    }
    assert.equal(f.jobs.length, 0)
    await say({action:'send', agent:'Codex', text:'实现登录页的记住密码功能'})
    assert.deepEqual(f.jobs.map(j=>j.text), ['实现登录页的记住密码功能'])
    assert.match(await say({action:'queue', agent:'Codex', text:'记下项目的依赖并写入 README.md'}), /排队/)
    assert.match(await say({action:'queue', agent:'Codex', text:'记住我的要求，把首页改成青色'}), /排队/)
  })

  test(provider+' creates teammates and targets follow-ups in one voice session',async t=>{
    const f=fixture(t), {desk, jobs, events}=f
    const say=conversation(f,provider)
    assert.match(await say({action:'create',text:'创建两个 Codex，一个叫前端负责首页，一个叫后端负责接口，再叫 Claude 负责审查'}),/已创建.*前端.*后端.*确认/)
    assert.match(await say({action:'create',text:'创建两个 Codex，一个叫前端负责首页，一个叫后端负责接口，再叫 Claude 负责审查，请现在就创建。'},false),/已创建/)
    assert.equal(desk.team.length,5)
    assert.equal(events.filter(e=>e.type==='proposal').length,1)
    assert.ok(!events.some(e=>e.type==='error'))
    const [front,api]=desk.team.slice(-2)
    assert.deepEqual(events.find(e=>e.type==='proposal').payload.jobs,{[front.id]:'负责首页',[api.id]:'负责接口',claude:'负责审查'})
    assert.equal(jobs.length,0)
    assert.match(await say({action:'switch',agent:'后端'},false),/后端/)
    assert.equal(desk.agent,api.id)
    assert.match(await say({action:'inspect',agent:'',field:'pending',text:''}),/没有待确认/)
    assert.match(await say({action:'inspect',agent:'前端',field:'settings',text:''}),/已打开 前端/)
    assert.equal(events.findLast(e=>e.type==='panel').payload.agent,front.id)
    assert.match(await say({action:'send',agent:'',text:'帮我查一下，前端，现在用的推理强度是哪一档？'}),/前端.*推理强度/)
    assert.equal(desk.agent,api.id)
    assert.equal(jobs.length,0)
    assert.match(await say({action:'send',agent:'Codex',text:'写代码'}),/多个会话/)
    assert.equal(jobs.length,0)
    await say({action:'send',agent:'前端',text:'只读分析'})
    await say({action:'send',agent:'前端',text:'不要联网'})
    await say({action:'send',agent:'前端',text:'不要联网'},false)
    assert.deepEqual(desk.room(desk.cwd,front.id).s.queue,['不要联网'])
    await say({action:'send',agent:'前端',text:'不要联网'})
    assert.deepEqual(desk.room(desk.cwd,front.id).s.queue,['不要联网','不要联网'])
    assert.deepEqual(desk.room(desk.cwd,api.id).s.queue,[])
    await say({action:'cancel',agent:'前端',text:'取消前端的任务'})
    assert.equal(desk.room(desk.cwd,front.id).s.phase,'cancelled')
    assert.equal(desk.room(desk.cwd,api.id).s.phase,'idle')
    assert.equal(jobs.length,1)
  })
}

test('only display names and provider IDs are shared when changing a team', async t=>{
  const { desk,start }=fixture(t)
  desk.updateTeam({action:'add',name:'小王',cli:'kimi',role:'不应发送的角色描述'})
  const ws=start('minicpm','team')
  desk.updateTeam({action:'add',name:'后端',cli:'codex',role:'本机内部角色'})
  assert.match(ws.out[0].payload.system.segments[0].text,/小王/)
  assert.match(ws.out.at(-1).content,/成员更新.*后端/)
  assert.doesNotMatch(JSON.stringify(ws.out),/agent-[a-f0-9]{8}|不应发送的角色描述|本机内部角色/)
})
