import { Duplex } from './duplex.mjs'
import { MiniCPM } from './minicpm.mjs'
import { describeTeam } from './voice-tools.mjs'

const providers = new Map([['seeduplex', Duplex], ['minicpm', MiniCPM]])

// Each microphone session gets a separate provider instance and a Swift-issued ID.
// Closing one never calls Desk.stop or changes the CLI conversation.
export class VoiceRouter {
  constructor({ desk, emit, connect }) {
    this.desk = desk
    this.emit = emit
    this.connect = connect
  }

  start({ provider, voiceId, apiKey, autoSpeak, video }) {
    this.stop()
    const Provider = providers.get(provider)
    if (!Provider || typeof voiceId !== 'string' || !voiceId.trim()) {
      return this.emit({ type: 'cloud', voiceId, status: 'error', text: '请选择支持的语音服务。' })
    }
    const active = this.current = { voiceId, autoSpeak, video: provider === 'minicpm' && video === true }
    // The same utterance may produce several tool calls with different IDs.
    // Reuse the receipt until the next utterance, including for unnamed agents.
    active.receipts = new Map()
    const { desk } = this
    const context = () => active.local ?? active.target ?? desk.snapshot()
    active.roster = describeTeam(context())
    active.client = new Provider({
      connect: this.connect, context,
      emit: event => {
        if (this.current !== active) return
        if (event.type === 'barge') {
          active.target = active.local ?? desk.snapshot()
          active.local = null
        }
        if (event.type === 'cloud' && ['closed', 'error'].includes(event.status)) this.current = null
        this.emit({ ...event, voiceId })
      },
      dispatch: cmd => {
        if (this.current !== active) return '语音会话已结束。'
        const target = context()
        const key = JSON.stringify([target.cwd, cmd.action, cmd.field, cmd.agent || '', cmd.members, cmd.jobs, cmd.constraint,
          cmd.action === 'create' ? '' : cmd.text])
        const prior = active.receipts.get(key)
        if (prior && Date.now() - prior.at < 20000) return prior.result
        const result = desk.dispatch(cmd, target, true)
        if (cmd.action !== 'progress') active.receipts.set(key, { result, at: Date.now() })
        // A later call in the same conversation may already name a new member.
        if (cmd.action === 'create') active.local = active.target = null
        return result
      }
    })
    active.client.start({ apiKey, agent: desk.agent, video: active.video })
  }

  handle(m) {
    if (m.type === 'cloudStart') return this.start(m)
    const s = this.current
    if (!s || m.voiceId !== s.voiceId) return
    switch (m.type) {
      case 'speechStart':
        s.receipts.clear()
        s.local = this.desk.snapshot()
        return s.client.interrupt()
      case 'audio': return s.client.audio(m.data)
      case 'videoFrame':
        if (s.video) s.client.videoFrame(m)
        return
      case 'silence': return s.client.interrupt()
      case 'autoSpeak': s.autoSpeak = m.enabled; return
      case 'cloudStop': return this.stop()
    }
  }

  teamChanged() {
    const s = this.current
    if (!s) return
    const roster = describeTeam(this.desk.snapshot())
    if (s.roster === roster) return
    s.roster = roster
    if (s.autoSpeak) s.client.notify?.('成员更新。' + roster)
  }

  notify(content) {
    const s = this.current
    return !!(s?.autoSpeak && s.client.notify?.(content))
  }

  stop() {
    const previous = this.current
    this.current = null
    return previous?.client.stop()
  }
}
