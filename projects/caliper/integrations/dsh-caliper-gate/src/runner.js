import { spawn } from 'node:child_process'

export function runCommand(command, args, options = {}) {
  const {
    cwd,
    env,
    signal,
    timeoutMs = 30_000,
    input,
    spawnImpl = spawn,
  } = options

  return new Promise((resolve) => {
    let child
    try {
      child = spawnImpl(command, args, {
        cwd,
        env: { ...process.env, PYTHONIOENCODING: 'utf-8', ...(env || {}) },
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      })
    } catch (error) {
      resolve({ ok: false, code: null, stdout: '', stderr: '', error })
      return
    }

    let stdout = ''
    let stderr = ''
    let settled = false
    let timer = null

    child.stdout?.setEncoding('utf8')
    child.stderr?.setEncoding('utf8')
    child.stdout?.on('data', chunk => { stdout += chunk })
    child.stderr?.on('data', chunk => { stderr += chunk })
    child.stdin?.on('error', () => {})

    const finish = (result) => {
      if (settled) return
      settled = true
      if (timer !== null) clearTimeout(timer)
      if (signal) signal.removeEventListener('abort', onAbort)
      resolve({ stdout, stderr, ...result })
    }

    const kill = () => {
      try { child.kill() } catch {}
    }

    const onAbort = () => {
      finish({ ok: false, code: null, aborted: true })
      kill()
    }

    if (signal) {
      if (signal.aborted) {
        onAbort()
        return
      }
      signal.addEventListener('abort', onAbort, { once: true })
    }

    timer = setTimeout(() => {
      finish({ ok: false, code: null, timedOut: true })
      kill()
    }, timeoutMs)

    child.on('error', error => finish({ ok: false, code: null, error }))
    child.on('close', code => finish({ ok: code === 0, code }))

    if (input !== undefined && child.stdin) {
      child.stdin.end(String(input))
    } else {
      child.stdin?.end()
    }
  })
}

export function summarizeProcessFailure(result, label = '命令') {
  if (result?.error) return `${label}启动失败：${result.error.message || String(result.error)}`
  if (result?.timedOut) return `${label}超时`
  if (result?.aborted) return `${label}被取消`
  const detail = (result?.stderr || result?.stdout || '').trim()
  return `${label}退出码 ${result?.code}${detail ? `：${detail}` : ''}`
}
