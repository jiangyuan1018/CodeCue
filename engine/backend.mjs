import {sessionOptions,setSessionOptions} from './session-options.mjs';
import {ModelCatalogs} from './catalogs.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { accessSync, constants, realpathSync } from 'node:fs';
import { basename, isAbsolute, resolve } from 'node:path';
import { createAcpRuntime, createAgentRegistry, createFileSessionStore } from 'acpx/runtime';

function executable(path, name) {
  try {
    if (path && isAbsolute(path)) {
      accessSync(path, constants.X_OK);
      return path;
    }
  } catch {}
  throw new Error(`未找到可执行的 ${name}，请检查安装路径。`);
}

// Keep distinct option IDs even when several choices share one permission kind.
function permissionHandler(onPermission, edits) {
  return async ({raw}, {signal}) => {
    const tool = raw.toolCall ?? {};
    // Codex ACP sends the diff on tool_call and only references that tool
    // on requestPermission. Never use a diff from another turn or tool.
    const content = tool.content?.length ? tool.content : edits.get(tool.toolCallId) ?? [];
    const options = raw.options
      .filter(o => !['allow_always', 'reject_always'].includes(o.kind))
      .map(o => ({id: o.optionId, label: o.name || o.optionId}));
    const detail = [
      ...(content.map(c => c.type === 'diff'
        ? `${c.path}\n修改前\n${c.oldText ?? ''}\n修改后\n${c.newText}`
        : c.content?.text)),
      tool.rawInput && JSON.stringify(tool.rawInput, null, 2)
    ].filter(Boolean).join('\n') || (tool.locations ?? []).map(l => l.path).filter(Boolean).join('\n');
    const optionId = await onPermission?.({title: tool.title || '请求确认', detail, options}, signal);
    return !signal.aborted && options.some(o => o.id === optionId)
      ? {outcome: 'selected', optionId} : {outcome: 'cancel'};
  };
}

async function consume(events, {onText, onTool}, edits) {
  const tools = new Map();
  for await (const e of events) {
    if (e.type === 'text_delta' && e.stream !== 'thought' && e.tag !== 'agent_thought_chunk') {
      onText?.(e.text);
    } else if (e.type === 'tool_call') {
      const id = e.toolCallId ?? randomUUID();
      if (e.toolCallId) {
        const diffs = e.content?.filter(c => c.type === 'diff');
        if (['completed','failed','cancelled'].includes(e.status)) edits.delete(id);
        else if (diffs?.length) edits.set(id, diffs);
      }
      const last = tools.get(id);
      const tool = {
        id, title: e.title || last?.title || e.text || '工具',
        status: e.status || last?.status || 'pending',
        kind: e.kind || last?.kind || 'other'
      };
      tools.set(id, tool);
      onTool?.(tool);
    }
  }
}

// Some servers reject session/new, others report expired credentials only
// when the first prompt is submitted. Do not turn unrelated errors into logins.
export function loginHint(agent, message, command = 'trae-cli') {
  if (agent === 'trae' && /Your Trae access token has expired and cannot be refreshed/i.test(message)) {
    return `TRAE 登录已过期。请在终端依次运行 ${command} logout 和 ${command} login，登录后重新发送任务。`;
  }
  if (!/^Authentication required(?:[.:：\s]|$)/i.test(message)) return '';
  if (agent === 'doubao') return '豆包 CLI 需要登录。请在终端运行 doubao login，登录后重新发送任务。';
  if (agent === 'cursor') return 'Cursor Agent 需要登录。请在终端运行 cursor-agent login，登录后重新发送任务。';
  return '';
}

function finish(outcome) {
  if (outcome.status === 'failed') {
    const {message, acp} = outcome.error;
    const detail = acp?.data?.details || acp?.data?.message;
    return {status: 'failed', error: detail && detail !== message ? `${message} · ${detail}` : message};
  }
  if (outcome.status === 'cancelled') return {status: 'cancelled'};
  if (outcome.stopReason && outcome.stopReason !== 'end_turn') {
    return {status: 'failed', error: `本轮提前结束（${outcome.stopReason}）`};
  }
  return {status: 'done'};
}

function session(runtime, handle, steer, hint) {
  let closed = false;
  let active;
  return {
    id: handle.backendSessionId,
    steer,
    async options() {
      if (closed) throw Error('会话已关闭');
      return sessionOptions(await runtime.getStatus({handle}));
    },
    async configure(wanted) {
      if (closed || active) throw Error('请在空闲会话中修改设置。');
      return setSessionOptions(runtime,handle,wanted);
    },
    async close() {
      if (closed) return;
      closed = true;
      await runtime.prepareFreshSession({handle});
    },
    run(text, listeners = {}) {
      if (closed) throw new Error('会话已关闭');
      if (active) throw new Error('上一轮还未结束');
      const edits = new Map();
      const turn = runtime.startTurn({
        handle, text, mode: 'prompt', requestId: randomUUID(),
        timeoutMs: 0, // Limit setup time, not the duration of the coding task.
        onPermissionRequest: permissionHandler(listeners.onPermission, edits)
      });
      active = turn;
      const result = Promise.all([turn.result, consume(turn.events, listeners, edits)])
        .then(([outcome]) => finish(outcome))
        .catch(error => ({status: 'failed', error: error.message}))
        .then(end => end.status === 'failed' ? {...end, error: hint(end.error) || end.error} : end)
        .finally(() => { active = undefined; });
      return {
        result,
        cancel: () => turn.cancel(),
        async steer(text) {
          if (!steer) throw new Error('该会话不支持执行中追加');
          await turn.promptStarted;
          const assertActive = () => {
            if (closed || active !== turn) throw new Error('目标轮次已结束');
          };
          assertActive();
          await runtime.steerTurn({handle, text, requestId: randomUUID(), assertActive});
        }
      };
    }
  };
}

export class Backend {
  constructor({stateDir, paths}) {
    this.paths = paths;
    this.catalogs = new ModelCatalogs(paths, stateDir);
    this.live = new Map();
    const bin = resolve(import.meta.dirname, '../node_modules/.bin');
    this.launchers = {
      codex: [paths.codexACP || resolve(bin, 'codex-acp')],
      claude: [paths.claudeACP || resolve(bin, 'claude-agent-acp')],
      kimi: [paths.kimi, 'acp'],
      doubao: [paths.doubao, 'acp', 'serve'],
      dsh: [paths.dsh, '--profile', 'acp'],
      trae: [paths.trae, 'acp', 'serve'],
      cursor: [paths.cursor, 'acp'],
      gemini: [paths.gemini, '--acp'],
      opencode: [paths.opencode, 'acp']
    };
    this.runtime = createAcpRuntime({
      cwd: process.cwd(),
      sessionStore: createFileSessionStore({stateDir}),
      agentRegistry: createAgentRegistry({overrides: this.launchers}),
      processLifecycle: {
        onSpawned: ({scope, pid}) => { this.live.set(scope.sessionKey, pid); },
        onExit: ({scope, pid}) => {
          if (this.live.get(scope.sessionKey) === pid) this.live.delete(scope.sessionKey);
        }
      },
      timeoutMs: 30_000,
      permissionMode: 'approve-reads',
      nonInteractivePermissions: 'deny',
      agentProcessEnv: {
        ...(paths.codex && {CODEX_PATH: paths.codex}),
        ...(paths.claude && {CLAUDE_CODE_EXECUTABLE: paths.claude}),
        INITIAL_AGENT_MODE: 'read-only',
        CLAUDE_AGENT_ACP_PROTOCOL: 'v1',
        CHECK_CLI_UPDATE: 'false',
        DOUBAO_CLI_NO_UPDATE_CHECK: '1',
        NO_COLOR: '1'
      }
    });
  }

  async open({agent, cwd, key}) {
    if (!Object.hasOwn(this.launchers, agent)) throw new Error('未知 CLI');
    executable(this.paths[agent], agent);
    executable(this.launchers[agent][0], `${agent} ACP`);
    cwd = realpathSync(cwd);
    const sessionKey = createHash('sha256').update(JSON.stringify([agent, cwd, key])).digest('hex');
    const runtime = this.runtime;
    const target = {sessionKey, agent, cwd, mode: 'persistent'};
    const hint = message => loginHint(agent, message, basename(this.paths[agent]));
    const handle = await runtime.ensureSession(target).catch(error => {
      const message = hint(error.message);
      if (message) throw new Error(message, {cause: error});
      if (/session\/(new|load|resume).*?(?:within \d+ms|timed out|timeout)/i.test(error.message)) {
        throw Error('连接 CLI 会话超时，未发送任务。请查看 macOS 是否在等待文件夹授权，或在终端检查该 CLI 能否正常启动。', {cause:error});
      }
      throw error;
    });
    const capabilities = await runtime.getCapabilities({handle});
    return session(runtime, handle, capabilities.steer === true, hint);
  }

  shutdown() {
    return Promise.all([this.catalogs.close(), this.runtime.shutdown()]);
  }
}
