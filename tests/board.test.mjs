import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { Board } from '../engine/board.mjs'
import { Desk } from '../engine/desk.mjs'

const agents = ['kimi', 'codex', 'claude']
const read = dir => readFile(join(dir, 'file.txt'), 'utf8')
const write = (dir, text) => writeFile(join(dir, 'file.txt'), text)

// Only the CLI boundary is controlled. Real Desk, Board, Git and filesystem
// operations run against an isolated project containing an uncommitted edit.
async function fixture(t, text = 'Kimi 查日志，Codex 写测试，Claude 审查，共同要求：不提交') {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'codecue-board-')))
  const cwd = join(root, 'project')
  await mkdir(cwd)
  const events = [], runs = []
  const backend = {
    async open({ agent, cwd, key }) {
      return {
        id: key, steer: agent !== 'kimi',
        run(prompt, callbacks) {
          const { promise, resolve } = Promise.withResolvers()
          const steers = []
          runs.push({ agent, cwd, key, prompt, callbacks, steers, finish: () => resolve({ status: 'done' }) })
          return { result: promise, steer: async value => steers.push(value),
            cancel: async () => resolve({ status: 'cancelled' }) }
        }
      }
    },
    async shutdown() { await setImmediate() }
  }
  const desk = new Desk({ backend, stateDir: join(root, 'state'), emit: e => events.push(structuredClone(e)) })
  t.after(async () => {
    await desk.shutdown()
    await rm(root, { recursive: true, force: true })
  })
  const git = (...args) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], { cwd })
  git('init', '-q', '--template=')
  await write(cwd, 'staged\n')
  git('add', 'file.txt')
  await write(cwd, 'current edit\n')
  const board = new Board(desk, Object.fromEntries(agents.map(a => [a, a])))
  desk.select(cwd, 'kimi')
  desk.local(text)
  const proposal = events.find(e => e.type === 'proposal').payload
  assert.equal(runs.length, 0)
  const confirm = () => board.handle({ op: 'start', ...proposal })
  const started = confirm()
  await assert.rejects(confirm(), /准备工作区/)
  await started
  await setImmediate()
  const group = desk.group
  const state = agent => desk.room(cwd, agent, group).s
  const lane = agent => runs.findLast(r => r.agent === agent)
  const send = (agent, op, extra = {}) => board.handle({ cwd, group, agent, task: state(agent).task, op, ...extra })
  return { cwd, desk, events, runs, group, lane, proposal, send, state }
}

test('confirm starts exactly one concurrent turn per selected agent in independent snapshots', async t => {
  const { desk, group, cwd, runs, state, proposal } = await fixture(t)
  assert.ok(group)
  assert.equal(desk.pending.length, 0)
  assert.equal(runs.length, 3)
  assert.equal(new Set(runs.map(r => r.cwd)).size, 3)
  assert.equal(new Set(runs.map(r => r.key)).size, 3)
  for (const run of runs) {
    assert.equal(state(run.agent).phase, 'running')
    assert.equal(run.cwd, state(run.agent).dir)
    assert.notEqual(run.cwd, cwd)
    assert.equal(await read(run.cwd), 'current edit\n')
    assert.equal(run.prompt, proposal.jobs[run.agent] + '\n共同要求：不提交')
  }
  await write(runs[0].cwd, 'agent edit')
  for (const dir of [cwd, runs[1].cwd, runs[2].cwd]) assert.equal(await read(dir), 'current edit\n')
})

test('directed steering, queueing, progress and cancellation do not cross lanes or change focus', async t => {
  const { desk, lane, state, send, runs } = await fixture(t)
  send('claude', 'focus')
  send('codex', 'message', { action: 'send', text: '只测刷新逻辑' })
  desk.local('让 Kimi 也查服务端')
  assert.match(send('codex', 'progress'), /Codex/)
  await setImmediate()
  assert.deepEqual(lane('codex').steers, ['只测刷新逻辑'])
  assert.deepEqual(lane('claude').steers, [])
  assert.deepEqual(state('kimi').queue, ['也查服务端'])
  assert.equal(desk.agent, 'claude')
  send('codex', 'cancel')
  await setImmediate()
  assert.equal(state('codex').phase, 'cancelled')
  assert.equal(state('claude').phase, 'running')
  assert.equal(state('kimi').phase, 'running')
  lane('kimi').finish()
  await setImmediate()
  assert.equal(runs.length, 4)
  assert.equal(lane('kimi').prompt, '也查服务端')
})

test('stale UI actions, late output and an old cancel-all cannot affect a replacement turn', async t => {
  const { desk, send, lane, state } = await fixture(t)
  const old = desk.snapshot()
  const first = lane('kimi')
  send('kimi', 'message', { action: 'queue', text: '新一轮' })
  first.finish()
  await setImmediate()
  assert.notEqual(old.turns.kimi, state('kimi').task)
  first.callbacks.onText('stale message')
  first.callbacks.onTool({ id: 'old-tool', status: 'completed' })
  assert.equal(await first.callbacks.onPermission({ title: '过期审批' }), null)
  assert.ok(!state('kimi').messages.some(m => m.text === 'stale message' || m.toolId === 'old-tool'))
  assert.throws(() => send('kimi', 'cancel', { task: old.turns.kimi }), /轮次/)
  assert.throws(() => send('codex', 'cancel', { group: 'old-group' }), /任务/)
  assert.match(desk.dispatch({ action: 'cancel', agent: 'kimi' }, old, true), /变更/)
  send('kimi', 'cancelAll', { turns: old.turns })
  await setImmediate()
  assert.equal(state('kimi').phase, 'running')
  assert.equal(state('codex').phase, 'cancelled')
  assert.equal(state('claude').phase, 'cancelled')
})

test('permission replies belong to one task and request, including simultaneous prompts', async t => {
  const { send, lane, state } = await fixture(t, 'Kimi 查日志，Codex 查注册')
  const options = [{ id: 'one', label: '甲' }, { id: 'two', label: '乙' }]
  const ask = agent => lane(agent).callbacks.onPermission({ title: '选择文件', options })
  const a = ask('kimi'), b = ask('codex')
  const id = state('kimi').permission.id
  send('codex', 'reply', { id, option: 'one' })
  assert.equal(state('codex').phase, 'permission')
  send('kimi', 'reply', { id, option: 'two' })
  assert.equal(await a, 'two')
  assert.equal(state('kimi').phase, 'running')
  send('codex', 'cancel')
  assert.equal(await b, null)
  assert.throws(() => send('claude', 'message', { action: 'send', text: '查文档' }), /未分派/)
})

test('a reviewed diff is bound to one lane and the exact reviewed version', async t => {
  const { cwd, lane, events, send } = await fixture(t, 'Codex 写测试，Claude 查文档')
  const inspect = async () => {
    await send('codex', 'inspect')
    return events.findLast(e => e.payload?.kind === 'changes').payload
  }
  await assert.rejects(inspect(), /等待/)
  lane('codex').finish()
  await setImmediate()
  await write(lane('codex').cwd, 'first version\n')
  const draft = await inspect()
  assert.deepEqual(draft.files, ['file.txt'])
  assert.match(draft.diff, /first version/)
  await write(lane('codex').cwd, 'second version\n')
  await assert.rejects(send('codex', 'apply', { reviewId: draft.reviewId }), /重新查看/)
  assert.equal(await read(cwd), 'current edit\n')
  const fresh = await inspect()
  assert.notEqual(fresh.reviewId, draft.reviewId)
  await send('codex', 'apply', { reviewId: fresh.reviewId })
  assert.equal(await read(cwd), 'second version\n')
  assert.equal(await read(lane('claude').cwd), 'current edit\n')
  await assert.rejects(send('codex', 'apply', { reviewId: fresh.reviewId }), /重新查看/)
})
