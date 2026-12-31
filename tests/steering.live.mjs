// Explicit integration test. Uses the locally signed-in CLIs and their model quotas.
// node tests/steering.live.mjs [codex|claude]
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Backend } from '../engine/backend.mjs'
import { paths } from '../engine/paths.mjs'

process.env.ACPX_CLAUDE_INCLUDE_USER_SETTINGS = '1'

async function check(agent) {
  assert.ok(['codex', 'claude'].includes(agent))
  const stateDir = await mkdtemp(join(tmpdir(), 'codecue-steer-'))
  const cwd = join(stateDir, 'empty')
  const backend = new Backend({ stateDir, paths })
  const start = Date.now()
  const log = (...args) => console.log(agent, Date.now() - start + 'ms', ...args)
  try {
    await mkdir(cwd)
    const session = await backend.open({ agent, cwd, key: 'steering-live' })
    log('声明同轮追加', session.steer)
    assert.ok(session.steer, '未声明同轮追加能力')
    let receipt, phrase, output = '', completed = false, duringTool
    function append() {
      if (receipt || completed) return
      // The original prompt, environment and directory never contain this value.
      phrase = 'CUE-' + randomUUID().slice(0, 12)
      log('向当前轮追加随机短语', phrase)
      receipt = turn.steer('更新要求，请等当前只读工具结束后，只原样回复这个短语 ' + phrase)
        .then(() => { log('收到同轮追加回执'); return { ok: true } },
          error => ({ ok: false, error: error.message }))
    }
    const instruction = (agent === 'claude'
      ? '请使用 Bash 工具在前台原样运行一条只读命令 sleep 6 && ls -A . 等待六秒后列出当前目录文件。'
      : '只在当前空目录里依次执行三次独立的只读文件名搜索，先找 *.md，然后 *.ts，最后 *.swift。') +
      '不要访问其他目录，不要读文件内容、联网或修改文件。完成后只回复搜索到的文件总数。如果收到新要求则优先遵循新要求。'
    const turn = session.run(instruction, {
      onText: delta => { output += delta },
      async onPermission({ detail, options }) {
        // Only Claude's literal single-directory listing in the fresh fixture.
        if (agent !== 'claude') return null
        try {
          const request = JSON.parse(detail)
          if (request.command === 'sleep 6 && ls -A .' && !request.run_in_background) {
            return options.find(o => o.id === 'allow-once')?.id ?? null
          }
        } catch {}
        log('拒绝非预期请求')
        return null
      },
      onTool(tool) {
        log('工具', tool.kind, tool.status, tool.title.slice(0, 90))
        if (tool.status === 'in_progress') append()
        // Claude 2.1.270 reports pending → completed even while Bash is running.
        // Wait into the command instead of preempting the streaming tool arguments.
        if (agent === 'claude' && tool.status === 'pending' && tool.title === 'sleep 6 && ls -A .')
          duringTool ??= setTimeout(append, 3000)
        if (tool.status === 'completed') completed = true
      }
    })
    const timeout = setTimeout(() => void turn.cancel().catch(() => {}), 90000)
    const result = await turn.result.finally(() => { clearTimeout(timeout); clearTimeout(duringTool) })
    const ack = await receipt
    log('本轮终态', result.status, '回复包含追加短语', !!phrase && output.includes(phrase))
    assert.equal(result.status, 'done', result.error)
    assert.ok(ack?.ok, ack?.error || '未收到正在执行的工具事件')
    assert.ok(completed, '没有工具完成事件')
    assert.ok(output.includes(phrase), '同一轮输出中没有追加的短语')
    assert.deepEqual(await readdir(cwd), [], '测试目录发生变化')
  } finally {
    await backend.shutdown()
    await rm(stateDir, { recursive: true, force: true })
  }
}

for (const agent of process.argv[2] ? [process.argv[2]] : ['codex', 'claude']) {
  try { await check(agent) }
  catch (error) { console.error(agent, error.message); process.exitCode = 1 }
}
