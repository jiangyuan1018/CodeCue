import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { setImmediate } from 'node:timers/promises'
import { Duplex } from '../engine/duplex.mjs'

// Verify the event protocol offline. No microphone, live account, CLI or external access.
function fixture(t, dispatch, options = { apiKey: 'test-token' }) {
  const out = [], events = []
  const socket = new EventEmitter()
  socket.readyState = 1
  socket.send = data => out.push(JSON.parse(data))
  socket.close = () => { socket.readyState = 3; socket.emit('close') }
  const event = (type, fields = {}) => socket.emit('message', JSON.stringify({ type, ...fields }))
  let request
  const voice = new Duplex({
    emit: e => events.push(e), dispatch,
    connect: (url, opts) => { request = { url, ...opts }; return socket }
  })
  voice.start(options)
  socket.emit('open')
  event('session.created', { session: { id: 's1' } })
  t.after(() => { voice.stop(); event('session.closed') })
  return { voice, socket, event, request, out, events }
}

test('Seeduplex selects PCM16 playback and hands off a paced mic frame unchanged', t => {
  const { request, events, voice, out, event, socket } = fixture(t)
  assert.equal(request.headers['X-Api-Key'], 'test-token')
  assert.equal(events.at(-1).status, 'ready')
  assert.equal(out[0].type, 'session.create')
  assert.equal(out[0].session.model, '1.2.6.1')
  assert.deepEqual(out[0].session.audio.output.format, { type: 'pcm_s16le', rate: 24000 })
  assert.equal(out[0].session.tools[0].name, 'codecue')
  const audio = Buffer.alloc(640).toString('base64')
  voice.audio(audio)
  assert.equal(out.at(-1).audio, audio)
  voice.stop()
  assert.equal(out.at(-1).type, 'session.close')
  assert.equal(socket.readyState, 1)
  event('session.closed')
  assert.equal(socket.readyState, 3)
})

test('ASR replaces hypotheses, assistant text accumulates, interrupt discards old audio', t => {
  const { event, events, out, voice } = fixture(t)
  const asr = 'conversation.item.input_audio_transcription.'
  event(asr + 'started')
  assert.equal(events.at(-1).type, 'barge')
  event(asr + 'delta', { delta: '现在' })
  event(asr + 'delta', { delta: '现在进度' })
  event(asr + 'completed')
  assert.deepEqual(events.at(-1), { type: 'transcript', text: '现在进度', role: 'user', final: true })
  event('response.output_text.delta', { delta: '正在' })
  event('response.output_text.delta', { delta: '查找' })
  event('response.output_text.done')
  assert.equal(events.at(-1).text, '正在查找')
  event('response.output_audio.started', { response_id: 'first' })
  event('response.output_audio.delta', { delta: 'a' })
  voice.interrupt()
  assert.equal(out.at(-1).type, 'response.cancel')
  event('response.output_audio.delta', { delta: 'dropped' })
  event(asr + 'started')
  event(asr + 'completed', { transcript: '继续' })
  event('response.output_audio.delta', { delta: 'late untagged frame' })
  event('response.output_audio.started', { response_id: 'next' })
  event('response.output_audio.delta', { response_id: 'first', delta: 'too late' })
  event('response.output_audio.delta', { response_id: 'next', delta: 'b' })
  assert.deepEqual(events.filter(e => e.type === 'audio').map(e => e.data), ['a', 'b'])
})

test('one batch pairs all tool results with call IDs, deduplicates dispatch, rejects invalid CLI', async t => {
  const actions = []
  const { event, out } = fixture(t, input => {
    actions.push(input)
    return '已受理'
  })
  const items = [
    { call_id: 'a', name: 'codecue', arguments: JSON.stringify({ action: 'send', agent: 'codex', text: '只读检查' }) },
    { call_id: 'b', name: 'codecue', arguments: JSON.stringify({ action: 'progress' }) },
    { call_id: 'c', name: 'codecue', arguments: JSON.stringify({ action: 'cancel', agent: 'unknown' }) }
  ]
  event('response.function_call_arguments.done', { items })
  await setImmediate()
  assert.equal(out.length, 2)
  assert.equal(out[1].type, 'conversation.item.create')
  assert.deepEqual(out[1].items.map(i => i.call_id), ['a', 'b', 'c'])
  assert.deepEqual(out[1].items[0].content, [{ type: 'input_text', text: '已受理' }])
  assert.match(out[1].items[2].content[0].text, /未执行/)
  event('response.function_call_arguments.done', { items })
  await setImmediate()
  assert.deepEqual(actions, [
    { action: 'send', agent: 'codex', text: '只读检查' },
    { action: 'progress', agent: '', text: '' }
  ])
})

test('missing key fails locally before opening a connection', () => {
  let result
  const voice = new Duplex({ emit: e => { result = e }, connect: () => assert.fail('network access') })
  voice.start({})
  assert.equal(result.status, 'error')
  assert.match(result.text, /API Key/)
})

test('a pending function result cannot leak into a replacement session', async t => {
  const { promise, resolve } = Promise.withResolvers()
  const { voice, event, out, request } = fixture(t, () => promise, { appId: 'test-app', accessKey: 'test-key' })
  assert.equal(request.headers['X-Api-App-Id'], 'test-app')
  event('response.function_call_arguments.done', {
    items: [{ call_id: 'q', name: 'codecue', arguments: JSON.stringify({ action: 'progress' }) }]
  })
  voice.stop()
  resolve('只交给原会话')
  await setImmediate()
  assert.equal(out.at(-1).type, 'session.close')
})
