// Run explicitly. Uses the selected, logged-in CLI and may consume model quota.
// node tests/backend.live.mjs codex "$(command -v codex)"
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Backend } from '../engine/backend.mjs';

const [, , agent, path] = process.argv;
const stateDir = await mkdtemp(join(tmpdir(), 'codecue-live-'));
const cwd = join(stateDir, 'demo');
const config = {stateDir, paths: {[agent]: path}};
let backend = new Backend(config);

try {
  const word = randomUUID().slice(0, 8);
  await mkdir(cwd);
  await writeFile(join(cwd, 'sample.txt'), word + '\n');
  const target = {agent, cwd, key: 'live'};
  let session = await backend.open(target);
  console.log(agent, '已连接，支持同轮追加', session.steer);
  let count = 0;
  async function ask(text) {
    let reply = '';
    const task = session.run(text, {
      onText: delta => { reply += delta; },
      onTool: tool => { count++; console.log('工具', tool.kind, tool.status); },
      onPermission: async () => null
    });
    const result = await task.result;
    assert.equal(result.status, 'done', result.error);
    assert.ok(reply.includes(word), '回复没有包含预期的随机短语');
  }
  await ask('请只使用只读工具读取当前目录的 sample.txt，只回复该文件内容。不要修改任何文件。');
  assert.ok(count > 0, '缺少工具事件');
  await ask('不再调用工具，请直接重复上一轮读出的字符串。');
  if (process.argv.includes('--lifecycle')) {
    let cancelling;
    const task = session.run('请分三次独立使用只读工具读取当前目录 sample.txt，每次读取都详细说明内容。不要修改文件。', {
      onTool: () => { cancelling ??= task.cancel(); },
      onPermission: async () => null
    });
    const end = await task.result;
    await cancelling;
    assert.equal(end.status, 'cancelled', end.error);
    await ask('不用工具，直接回复第一轮所读到的字符串。');
    console.log('已验证工具执行中取消、等待终态后继续');
    const previous = session.id;
    await backend.shutdown();
    backend = new Backend(config);
    session = await backend.open(target);
    assert.equal(session.id, previous);
    const previousCount = count;
    await ask('不要调用工具，直接回复第一次读取文件时返回的字符串。如果没有上下文则回复没有上下文。');
    assert.equal(count, previousCount, '进程重启后不应再次读取文件');
    console.log('已验证进程重启后回忆随机短语');
  }
  await session.close();
  const next = await backend.open(target);
  assert.notEqual(next.id, session.id);
  console.log('已验证读取、工具进度、会话内追问和重置');
} finally {
  await backend.shutdown();
  await rm(stateDir, {recursive: true, force: true});
}
