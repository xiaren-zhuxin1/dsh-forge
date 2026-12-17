import fs from 'node:fs'
import path from 'node:path'
import { runCommand, summarizeProcessFailure } from './runner.js'

function insideWorkspace(workspace, candidate) {
  try {
    const root = fs.realpathSync(workspace)
    const real = fs.realpathSync(candidate)
    const relative = path.relative(root, real)
    return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
  } catch {
    return false
  }
}

export function findHandoff(workspace, names) {
  for (const name of names) {
    const candidate = path.resolve(workspace, name)
    if (!fs.existsSync(candidate) || !fs.statSync(candidate).isFile()) continue
    // 相对 handoff 名称只能指向工作区内；模型可以在工作区写文件，不能借
    // 符号链接把 hook 引到工作区外的任意 JSON。绝对路径由宿主配置显式指定。
    if (path.isAbsolute(name) || insideWorkspace(workspace, candidate)) return candidate
  }
  return null
}

export function parseHookDecision(stdout) {
  let parsed
  try {
    parsed = JSON.parse(String(stdout || '').trim())
  } catch {
    return { allow: false, status: 'ERROR', reason: 'Stop hook 没有返回可解析的 JSON。' }
  }
  const hook = parsed?.hookSpecificOutput
  const status = parsed?.caliperStatus || 'UNKNOWN'
  const allow = hook?.permissionDecision === 'allow'
  return {
    allow,
    status,
    reason: hook?.permissionDecisionReason || (allow ? 'Caliper PASS' : 'Caliper 未返回明确的 allow。'),
  }
}

export async function runHandoff({ runtime, workspace, sessionId, turn, active, message, signal, timeoutMs }) {
  if (!runtime.hasHook) {
    return {
      allow: false,
      status: 'UNAVAILABLE',
      reason: '找不到 caliper Stop hook 脚本；请设置 CALIPER_HOOK_SCRIPT 或改用 backend=tool。',
    }
  }

  const payload = {
    cwd: workspace,
    session_id: sessionId,
    turn,
    stop_hook_active: active,
    last_assistant_message: message,
  }

  const result = await runCommand(runtime.python, [runtime.hookScript], {
    cwd: workspace,
    env: runtime.env,
    signal,
    timeoutMs,
    input: JSON.stringify(payload),
  })

  if (!result.ok) {
    return {
      allow: false,
      status: result.timedOut ? 'TIMEOUT' : 'ERROR',
      reason: summarizeProcessFailure(result, 'Caliper Stop hook'),
    }
  }

  return parseHookDecision(result.stdout)
}
