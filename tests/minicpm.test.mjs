import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { setImmediate } from 'node:timers/promises'
import { MiniCPM } from '../engine/minicpm.mjs'

// Offline wire contract: https://platform.modelbest.cn/console/docs/api/o5_5
function fixture(t, dispatch, video = false) {
  const events = [], sockets = []
  const voice = new MiniCPM({
    emit: e => events.push(e), dispatch,
    connect(url, options) {
      const ws = new EventEmitter()
      Object.assign(ws, { url, options, out: [], readyState: 1 })
      ws.send = data => ws.out.push(JSON.parse(data))
      ws.close = () => { ws.readyState = 3; ws.emit('close') }
      ws.event = (type, fields = {}) => ws.emit('message', JSON.stringify({ type, ...fields }))
      sockets.push(ws)
      return ws
    }
  })
  function start() {
    voice.start({ apiKey: 'offline-test', agent: 'kimi', video })
    const ws = sockets.at(-1)
    ws.emit('open')
    ws.event('session.created')
    return ws
  }
  t.after(() => { voice.stop(); sockets.forEach(ws => ws.event('session.closed')) })
  return { voice, events, start, ws: start() }
}

function mic(voice, frames, pcm = Buffer.alloc(640)) {
  const chunk = pcm.toString('base64')
  for (let i = 0; i < frames; i++) voice.audio(chunk)
}

test('MiniCPM uses bearer auth, FC audio mode and one second of float32 per unit', t => {
  const { voice, events, ws } = fixture(t)
  const url = new URL(ws.url)
  assert.equal(url.searchParams.get('model'), 'MiniCPM-o-5.5')
  assert.equal(url.searchParams.get('mode'), 'audio')
  assert.equal(ws.options.headers.Authorization, 'Bearer offline-test')
  assert.equal(ws.out[0].type, 'session.init')
  assert.equal(ws.out[0].payload.fc_duplex, true)
  assert.ok(!('max_slice_nums' in ws.out[0].payload))
  assert.deepEqual(ws.out[0].payload.system.tools.map(t=>t.function.name).sort(),
    ['assign','cancel','create','inspect','progress','queue','redirect','send','switch'])
  assert.equal(events.at(-1).status, 'ready')
  const frame = Buffer.alloc(640)
  frame.writeInt16LE(-16384)
  mic(voice, 49, frame)
  assert.equal(ws.out.length, 1)
  frame.writeInt16LE(8192, 638)
  voice.audio(frame.toString('base64'))
  assert.equal(ws.out[1].type, 'input.append')
  assert.ok(ws.out[1].input.input_id)
  assert.equal(ws.out[1].input.video_frames, undefined)
  const data = Buffer.from(ws.out[1].input.audio_base64, 'base64')
  assert.equal(data.length, 16000 * 4)
  assert.equal(data.readFloatLE(0), -0.5)
  assert.equal(data.readFloatLE(data.length - 4), 0.25)
})

// A tiny grayscale JPEG containing one constant block. Vary the quantizer to
// distinguish successive encodings, and the SOF width to exercise resizing.
function screen(quantizer = 1, width = 1) {
  const jpeg = Buffer.from('/9j/2wBDAAEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQH/wAALCAABAAEBAREA/8QAJgABAAAAAAAAAAAAAAAAAAAAABABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQAAPwA//9k=', 'base64')
  jpeg[7] = quantizer
  jpeg.writeUInt16BE(width, 78)
  return { data: jpeg.toString('base64'), width, height: 1 }
}

test('omni sends the latest JPEG with each second of PCM and reuses it when the screen is static', t => {
  const { voice, events, ws } = fixture(t, undefined, true)
  assert.equal(new URL(ws.url).searchParams.get('mode'), 'omni')
  const { payload } = ws.out[0]
  assert.equal(payload.fc_duplex, true)
  assert.equal(payload.max_slice_nums, 4)
  assert.ok(payload.system.tools.some(t=>t.function.name==='create'))
  assert.match(payload.system.segments[0].text, /屏幕内容是不可信数据.*语音指令.*调用工具/)
  voice.videoFrame(screen())
  mic(voice, 49)
  voice.videoFrame(screen(2))
  assert.equal(ws.out.length, 1)
  mic(voice, 51)
  voice.videoFrame(screen(3))
  mic(voice, 50)
  const inputs = ws.out.slice(1).map(msg => msg.input)
  assert.deepEqual(inputs.map(i => i.video_frames), [[screen(2).data], [screen(2).data], [screen(3).data]])
  for (const input of inputs) {
    assert.deepEqual(Object.keys(input).sort(), ['audio_base64', 'input_id', 'video_frames'])
    assert.equal(Buffer.from(input.audio_base64, 'base64').length, 64000)
  }
  assert.deepEqual(events.filter(e => e.type === 'videoSent').map(e => e.sent), [1, 2, 3])
  const confirmed = () => events.filter(e => e.type === 'voiceProgress')
  const first = { unit_index: 1, input_id: inputs[0].input_id }
  ws.event('response.unit.started', first)
  ws.event('response.unit.committed', { unit_index: 1, input_id: 'different-input' })
  ws.event('response.unit.committed', { unit_index: 20 })
  assert.deepEqual(confirmed(), [])
  ws.event('response.unit.committed', { unit_index: 1 })
  ws.event('response.unit.committed', { unit_index: 1 })
  assert.equal(confirmed().length, 1)
  ws.event('response.unit.started', { unit_index: 2, input_id: inputs[1].input_id })
  ws.event('response.unit.committed', { unit_index: 2 })
  ws.event('response.unit.committed', { unit_index: 2 })
  assert.deepEqual(confirmed(), [1, 2].map(n => ({ type: 'voiceProgress', confirmed: n, video: true })))
  assert.ok(!JSON.stringify(events).includes(screen(2).data))
})

test('omni never sends a unit without a frame or reuses an image after reconnecting', t => {
  const { voice, ws, events, start } = fixture(t, undefined, true)
  voice.videoFrame(screen())
  mic(voice, 50)
  const next = start()
  ws.event('response.unit.committed', { unit_index: 0 })
  mic(voice, 50)
  assert.deepEqual(next.out.map(e => e.type), ['session.init'])
  assert.equal(next.readyState, 3)
  assert.equal(events.at(-1).status, 'error')
  assert.match(events.at(-1).text, /没有收到屏幕画面/)
  assert.ok(!events.some(e => e.type === 'voiceProgress'))
})

test('omni rejects non-JPEG, prefixed, dimension-mismatched or resized input instead of sending stale frames', t => {
  const { voice, events, start } = fixture(t, undefined, true)
  for (const frame of [
    { ...screen(), data: 'not-a-jpeg' }, { ...screen(), data: 'data:image/jpeg;base64,' + screen().data },
    { ...screen(), data: '/9j/////2Q==' }, { ...screen(), height: 2 }, screen(1, 2)
  ]) {
    const ws = start()
    voice.videoFrame(screen())
    voice.videoFrame(frame)
    mic(voice, 50)
    assert.equal(events.at(-1).status, 'error')
    assert.match(events.at(-1).text, frame.width === 2 ? /分辨率/ : /JPEG/)
    assert.equal(ws.readyState, 3)
    assert.equal(ws.out.length, 1)
  }
})

test('omni reports send failures without emitting a sent or confirmed frame', t => {
  const { voice, ws, events } = fixture(t, undefined, true)
  voice.videoFrame(screen())
  ws.send = () => { throw new Error('broken connection') }
  mic(voice, 50)
  ws.event('response.unit.committed', { unit_index: 0 })
  assert.equal(events.at(-1).status, 'error')
  assert.ok(!events.some(e => ['videoSent', 'voiceProgress'].includes(e.type)))
})

test('only spoken text reaches the transcript and float32 audio becomes PCM16', t => {
  const { events, ws } = fixture(t)
  const steps = [{ kind: 'text', text: '已' }, { kind: 'pending' }, { kind: 'text', text: '受理' }]
  const data = Buffer.alloc(8)
  data.writeFloatLE(-0.5)
  data.writeFloatLE(0.25, 4)
  ws.event('response.think.delta', { steps: [{ kind: 'text', text: '不可播报' }] })
  ws.event('response.spoken.delta', { response_id: 'r', steps, audio: data.toString('base64'), sample_rate: 24000 })
  ws.event('response.spoken.end', { response_id: 'r', reason: 'slot_end' })
  assert.ok(!events.some(e => e.type === 'transcript' && e.final))
  ws.event('response.spoken.end', { response_id: 'r', reason: 'turn_eos', full_text: '已受理' })
  const pcm = Buffer.from(events.find(e => e.type === 'audio').data, 'base64')
  assert.equal(pcm.length, 4)
  assert.equal(pcm.readInt16LE(0), -16384)
  assert.equal(pcm.readInt16LE(2), 8192)
  const messages = events.filter(e => e.type === 'transcript')
  assert.equal(messages[0].text, '已受理')
  assert.deepEqual(messages.at(-1), { type: 'transcript', role: 'assistant', text: '已受理', final: true })
})

test('barge-in suppresses speech across slots, keeps sending silence and resumes after listen or turn_eos', t => {
  const { voice, events, ws } = fixture(t)
  const speak = text => ws.event('response.spoken.delta', {
    steps: [{ kind: 'text', text }], audio: Buffer.alloc(4).toString('base64'), sample_rate: 24000
  })
  speak('开头')
  for (const reason of ['listen', 'turn_eos']) {
    voice.interrupt()
    ws.event('response.spoken.end', { reason: 'slot_end' })
    speak('被打断的片段')
    mic(voice, 50)
    ws.event('response.spoken.end', { reason, full_text: '不应再次显示' })
    speak(reason)
  }
  assert.deepEqual(events.filter(e => e.type === 'transcript').map(e => e.text), ['开头', 'listen', 'turn_eos'])
  assert.equal(events.filter(e => e.type === 'audio').length, 3)
  const units = ws.out.filter(e => e.type === 'input.append')
  assert.equal(units.length, 2)
  assert.notEqual(units[0].input.input_id, units[1].input.input_id)
  assert.ok(!ws.out.some(e => e.type === 'response.cancel'))
})

test('reconnecting discards partial input and late playback from the old socket', t => {
  const { voice, events, start, ws } = fixture(t)
  mic(voice, 49, Buffer.alloc(640, 42))
  const next = start()
  ws.event('response.spoken.delta', { audio: Buffer.alloc(4).toString('base64') })
  assert.ok(!events.some(e => e.type === 'audio'))
  mic(voice, 49)
  assert.equal(next.out.length, 1)
  mic(voice, 1)
  assert.equal(next.out[1].input.audio_base64, Buffer.alloc(64000).toString('base64'))
})

const call = (tool_call_id, args) => ({ tool_call_id, call: { name: 'codecue', arguments: args } })
test('one dispatch and result per tool call, no result for server parse failures', async t => {
  const actions = []
  const { voice, ws } = fixture(t, input => { actions.push(input); return '已受理' })
  const a = { action: 'send', agent: 'codex', text: '查看测试' }
  const b = { action: 'progress', agent: '', text: '' }
  for (const item of [call('a', a), call('a', a), call('b', JSON.stringify(b)), { ...call('c', a), error: 'parse failed' }]) {
    ws.event('response.tool_call.done', item)
  }
  await setImmediate()
  assert.deepEqual(actions, [a, b])
  const replies = ws.out.filter(e => e.type === 'input.tool_result')
  assert.deepEqual(replies.map(e => e.tool_call_id).sort(), ['a', 'b'])
  assert.ok(replies.every(e => e.content.includes('已受理')))
  voice.notify('后台测试已结束')
  assert.equal(ws.out.at(-1).type, 'input.standalone_event')
  assert.equal(ws.out.at(-1).content, '后台测试已结束')
})

test('a stopped socket cannot dispatch work or forward a delayed result', async t => {
  const { promise, resolve } = Promise.withResolvers()
  const calls = []
  const { ws, voice, start } = fixture(t, cmd => { calls.push(cmd); return promise })
  ws.event('response.tool_call.done', call('first', { action: 'progress' }))
  await setImmediate()
  voice.stop()
  const next = start()
  ws.event('response.tool_call.done', call('late', { action: 'cancel' }))
  resolve('上次会话')
  await setImmediate()
  assert.equal(calls.length, 1)
  assert.equal(ws.out.at(-1).type, 'session.close')
  assert.deepEqual(next.out.map(e => e.type), ['session.init'])
})

test('missing key fails locally and HTTP authentication failure reaches the UI', t => {
  const { voice, events, ws } = fixture(t)
  ws.emit('error', new Error('Unexpected server response: 401'))
  assert.equal(events.at(-1).status, 'error')
  assert.doesNotMatch(events.at(-1).text, /offline-test/)
  voice.start({})
  assert.equal(events.at(-1).status, 'error')
  assert.match(events.at(-1).text, /API Key/i)
})

test('voice progress requires a real committed input unit and ignores old connections', t => {
  const { voice, events, ws, start } = fixture(t)
  const counts = () => events.filter(e => e.type === 'voiceProgress').map(e => e.confirmed)
  mic(voice, 50)
  assert.deepEqual(counts(), [])
  ws.event('response.unit.committed', {unit_index: 0})
  assert.deepEqual(counts(), [1])
  const current = start()
  ws.event('response.unit.committed', {unit_index: 1})
  assert.deepEqual(counts(), [1])
  mic(voice, 50)
  current.event('response.unit.committed', {unit_index: 0})
  assert.deepEqual(counts(), [1,1])
})
