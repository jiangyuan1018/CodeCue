import { randomUUID } from 'node:crypto'
import WebSocket from 'ws'
import { tool, instructions, invoke } from './voice-tools.mjs'

// https://docs.volcengine.com/docs/doubao-voice/end-to-end-real-time-voice-full-duplex-version?lang=zh
const endpoint = 'wss://openspeech.bytedance.com/api/v3/duplex/realtime/dialogue'
function session(agent, context) {
  return {
    model: '1.2.6.1',
    instructions: instructions(agent, context)+'\n仅调用 codecue 工具。上面提到的 create、assign、send 等都是 action 参数。',
    audio: {
      input: { format: { type: 'pcm', rate: 16000 } },
      // The API's output "pcm" format is 32-bit. Voice.swift consumes Int16.
      output: { format: { type: 'pcm_s16le', rate: 24000 }, voice: 'zh_female_vv_jupiter_bigtts' }
    },
    tools: [tool]
  }
}

function auth({ apiKey, appId, accessKey }) {
  if (apiKey?.trim()) return { 'X-Api-Key': apiKey.trim() }
  if (appId?.trim() && accessKey?.trim()) return {
    'X-Api-App-Id': appId.trim(), 'X-Api-Access-Key': accessKey.trim(),
    'X-Api-Resource-Id': 'volc.speech.dialog', 'X-Api-Request-Id': randomUUID(),
    // Public protocol constant for the legacy console, not the user's credential.
    // https://docs.volcengine.com/docs/doubao-voice/old-version-console-authentication-reference-example?lang=zh
    'X-Api-App-Key': 'PlgvMymc7f3tQnJ6'
  }
}

export class Duplex {
  constructor({ emit, dispatch, context = () => ({}), connect = (url, opts) => new WebSocket(url, opts) }) {
    this.emit = emit
    this.dispatch = dispatch
    this.context = context
    this.connect = connect
  }

  status(status, text) { this.emit({ type: 'cloud', status, text }) }

  start(options) {
    this.stop()
    this.open(options, true)
  }

  open(options, canRetry) {
    const headers = auth(options)
    if (!headers) return this.status('error', '请填写火山引擎豆包语音的 API Key。')
    this.status('connecting', canRetry ? '正在连接豆包' : '正在重新连接豆包')
    let ws
    try {
      ws = this.connect(endpoint, { headers, handshakeTimeout: 12000 })
    } catch {
      return this.status('error', '无法建立语音连接，请检查凭据格式。')
    }
    const s = this.current = {
      ws, ready: false, calls: new Map(), discarded: new Set(), assistant: '', user: '',
      send(type, fields = {}) {
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type, event_id: randomUUID(), ...fields }))
      }
    }
    const fail = (text, retry = false) => {
      if (this.current !== s) return
      this.detach()
      if (canRetry && retry) {
        this.retry = setTimeout(() => { this.retry = undefined; this.open(options, false) }, 750)
      } else this.status('error', text)
    }
    s.startup = setTimeout(() => fail('豆包语音会话建立超时。'), 16000)
    ws.on('open', () => s.send('session.create', { session: session(options.agent, this.context()) }))
    ws.on('error', error => {
      const http = error.message.match(/Unexpected server response: (\d+)/)?.[1]
      const message = ['401', '403'].includes(http) ? '请检查语音 API Key 和服务开通状态。' : '请检查语音服务与网络。'
      fail('连接豆包失败' + (http ? ' (HTTP ' + http + ') ' : '。') + message, http?.startsWith('5'))
    })
    ws.on('close', () => fail('豆包语音连接已断开，请重新开麦。'))
    ws.on('message', bytes => {
      if (this.current !== s) return
      let event
      try { event = JSON.parse(bytes.toString()) }
      catch { return fail('豆包返回了无法解析的语音事件。') }
      if (event.type === 'error') {
        const code = String(event.error?.code ?? event.status_code ?? event.code ?? '')
        const detail = event.error?.message || event.message || '语音服务异常'
        return fail('豆包 ' + code + ' ' + String(detail).slice(0, 180), code.startsWith('5'))
      }
      this.receive(s, event)
    })
  }

  // The recorder already provides a paced stream of mono PCM16 (640 bytes / 20 ms).
  audio(base64) {
    const s = this.current
    if (!s?.ready) return
    if (s.muted) { s.send('input_audio_unmute.commit'); s.muted = false }
    s.lastInput = Date.now()
    s.send('input_audio_buffer.append', { audio: base64 })
  }

  interrupt() {
    const s = this.current
    if (s?.ready && s.replying && !s.cut) {
      s.send('response.cancel')
      this.discard(s)
    }
  }

  discard(s) {
    if (s.responseId) s.discarded.add(s.responseId)
    s.cut = true
    s.waitForAudioStart = true
    s.replying = false
    s.assistant = ''
  }

  receive(s, e) {
    const text = [e.text, e.delta, e.transcript, e.content].find(v => typeof v === 'string' && v) || ''
    const responseId = e.response_id || e.response?.id
    if (responseId && s.discarded.has(responseId)) return
    const transcript = (role, final) => {
      if (s[role]) this.emit({ type: 'transcript', role, text: s[role], final })
      if (final) s[role] = ''
    }
    switch (e.type) {
      case 'session.created':
        clearTimeout(s.startup)
        s.ready = true
        s.lastInput = Date.now()
        s.keepalive = setInterval(() => {
          if (!s.muted && Date.now() - s.lastInput > 500) {
            s.send('input_audio_mute.commit')
            s.muted = true
          }
        }, 500)
        this.status('ready', '豆包已连接')
        break
      case 'session.closed':
        this.detach()
        this.status('closed')
        break
      case 'conversation.item.input_audio_transcription.started':
        if (s.replying) this.discard(s)
        s.user = ''
        s.heard = ''
        this.emit({ type: 'barge' })
        break
      case 'conversation.item.input_audio_transcription.delta':
      case 'conversation.item.input_audio_transcription.completed': {
        // Seeduplex ASR supplies a revisable hypothesis, unlike assistant text deltas.
        s.user = text || s.user
        const final = e.type.endsWith('completed')
        if (final) { s.heard = s.user; s.cut = false; s.responseId = undefined }
        transcript('user', final)
        break
      }
      case 'conversation.item.input_audio_transcription.failed':
        s.user = ''
        this.status('ready', '没有听清，请再说一次。')
        break
      case 'response.output_audio.started':
      case 'response.output_audio.delta':
      case 'response.output_text.delta':
      case 'response.output_text.done':
        if (s.cut) return
        s.replying = true
        if (responseId) s.responseId = responseId
        if (e.type === 'response.output_audio.started') {
          s.waitForAudioStart = false
        } else if (e.type === 'response.output_audio.delta' && !s.waitForAudioStart) {
          this.emit({ type: 'audio', data: e.delta || e.audio })
        } else if (e.type === 'response.output_text.delta') {
          s.assistant += text
          transcript('assistant', false)
        } else if (e.type === 'response.output_text.done') {
          s.assistant = text || s.assistant
          transcript('assistant', true)
        }
        break
      case 'response.function_call_arguments.done':
        if (!s.cut && Array.isArray(e.items)) void this.batch(s, e.items)
        break
      case 'response.done':
        s.replying = false
        transcript('assistant', true)
        break
    }
  }

  async batch(s, calls) {
    const unique = new Map(calls.filter(c => c.call_id).map(c => [c.call_id, c]))
    if (!unique.size) return
    const items = await Promise.all([...unique].map(async ([call_id, call]) => {
      if (!s.calls.has(call_id)) s.calls.set(call_id, invoke(call, this.dispatch, {...this.context(),heard:s.heard}))
      const text = await s.calls.get(call_id)
      return { role: 'tool', call_id, content: [{ type: 'input_text', text }] }
    }))
    if (s === this.current) s.send('conversation.item.create', { items })
  }

  detach() {
    const s = this.current
    if (!s) return
    this.current = undefined
    clearTimeout(s.startup)
    clearInterval(s.keepalive)
    s.ws.close()
  }

  stop() {
    if (this.retry) {
      clearTimeout(this.retry)
      this.retry = undefined
      this.status('closed')
    }
    const s = this.current
    if (!s) return
    if (!s.ready) {
      this.detach()
      this.status('closed')
      return
    }
    this.current = undefined
    clearInterval(s.keepalive)
    this.status('closed')
    // Let shutdown wait for the server's session.closed acknowledgement.
    return new Promise(resolve => {
      const finish = () => {
        clearTimeout(timeout)
        s.ws.close()
        resolve()
      }
      const timeout = setTimeout(finish, 1500)
      s.ws.on('message', data => {
        try { if (JSON.parse(data.toString()).type === 'session.closed') finish() } catch {}
      })
      s.ws.once('close', () => { clearTimeout(timeout); resolve() })
      s.send('session.close')
    })
  }
}
