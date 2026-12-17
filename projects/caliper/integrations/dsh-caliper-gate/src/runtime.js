import fs from 'node:fs'
import path from 'node:path'

function executable(pathname) {
  try {
    fs.accessSync(pathname, fs.constants.X_OK)
    return true
  } catch {
    return false
  }
}

export function detectRepoRoot(pluginDir) {
  // index.js passes its own directory (`src`), while tests and some callers pass
  // the plugin root. Try both depths so `link:` installs do not silently lose
  // PYTHONPATH/.venv detection because of one missing `..`.
  const candidates = [
    path.resolve(pluginDir, '../..'),
    path.resolve(pluginDir, '../../..'),
  ]
  for (const root of candidates) {
    if (fs.existsSync(path.join(root, 'src', 'caliper'))) return root
  }
  return null
}

export function detectPython(repoRoot) {
  if (repoRoot) {
    const candidates = process.platform === 'win32'
      ? [path.join(repoRoot, '.venv', 'Scripts', 'python.exe')]
      : [path.join(repoRoot, '.venv', 'bin', 'python3'), path.join(repoRoot, '.venv', 'bin', 'python')]
    for (const candidate of candidates) {
      if (executable(candidate)) return candidate
    }
  }
  return process.platform === 'win32' ? 'python' : 'python3'
}

function toArgv(value) {
  if (Array.isArray(value)) return value.slice()
  return value.split(/\s+/).filter(Boolean)
}

export function resolveRuntime(config, pluginDir, env = process.env) {
  const repoRoot = config.repoRoot || env.CALIPER_REPO_ROOT || detectRepoRoot(pluginDir)
  const python = config.python || env.CALIPER_PYTHON || detectPython(repoRoot)
  const hookScript = config.hookScript || env.CALIPER_HOOK_SCRIPT
    || (repoRoot ? path.join(repoRoot, 'integrations', 'workbuddy-stop-hook', 'stop_hook.py') : null)

  const argv = config.command ? toArgv(config.command) : [python, '-m', 'caliper.cli']
  if (argv.length === 0) throw new Error('command 不能为空')

  const childEnv = {}
  if (!config.command && repoRoot) {
    const sourceRoot = path.join(repoRoot, 'src')
    if (fs.existsSync(path.join(sourceRoot, 'caliper'))) {
      childEnv.PYTHONPATH = [sourceRoot, env.PYTHONPATH].filter(Boolean).join(path.delimiter)
    }
  }

  return {
    repoRoot,
    python,
    hookScript,
    command: argv[0],
    args: argv.slice(1),
    env: childEnv,
    hasHook: Boolean(hookScript && fs.existsSync(hookScript)),
  }
}

export function caliperInvocation(runtime, args) {
  return { command: runtime.command, args: [...runtime.args, ...args] }
}
