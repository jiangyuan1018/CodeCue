import { Duplex } from './duplex.mjs'
import { MiniCPM } from './minicpm.mjs'
import { describeTeam } from './voice-tools.mjs'
import { memberQuestion, nextReference } from './commands.mjs'

const providers = new Map([['seeduplex', Duplex], ['minicpm', MiniCPM]])
const changesWork = new Set(['send','queue','redirect','cancel','create','assign'])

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
    // The subject of a question can differ from the selected work recipient.
    // Keep a member ID and the last question type, never CLI output.
    const context = () => {
      const target = active.local ?? active.target ?? desk.snapshot()
      const subject = active.subject
      if (subject && subject.revision === desk.focusRevision && target.team.some(m => m.id === subject.agent))
        return { ...target, subject: subject.agent, field: subject.field }
      return target
    }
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
        if (memberQuestion(cmd) && !cmd.agent) cmd = { ...cmd, agent: target.subject || target.agent }
        const key = JSON.stringify([target.cwd, target.group, cmd.action, cmd.field, cmd.agent || '', cmd.members, cmd.jobs, cmd.constraint,
          cmd.action === 'create' ? '' : cmd.text])
        if (active.receipts.has(key)) return active.receipts.get(key)
        if (!desk.currentTarget(target)) return '未执行。目标已经变更，请重新指定。'
        const writes = changesWork.has(cmd.action)
        if (writes && active.submitted) return '未执行额外指令。同一句已经处理过一次，请先核对面板。'
        const result = desk.dispatch(cmd, target, true)
        // Remember invocation order, not the order asynchronous quota checks finish.
        active.subject = nextReference(cmd, target, desk.focusRevision)
        if (writes) active.submitted = true
        if (cmd.action !== 'progress') active.receipts.set(key, result)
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
        s.submitted = false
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
