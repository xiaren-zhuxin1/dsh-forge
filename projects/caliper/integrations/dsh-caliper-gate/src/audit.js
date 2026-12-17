import fs from 'node:fs'
import path from 'node:path'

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

function nearestExisting(value) {
  let current = value
  while (!fs.existsSync(current)) {
    const parent = path.dirname(current)
    if (parent === current) return current
    current = parent
  }
  return current
}

export function resolveAuditPath(config, workspace) {
  if (config.auditLog) {
    const configured = path.isAbsolute(config.auditLog)
      ? config.auditLog
      : path.resolve(workspace, config.auditLog)
    // 绝对路径是宿主显式配置；相对路径仍归工作区信任边界，防止模型用
    // `.caliper` 或审计文件的符号链接把 JSONL 追加到工作区外。
    if (path.isAbsolute(config.auditLog)) return configured
    const target = fs.existsSync(configured) ? configured : nearestExisting(path.dirname(configured))
    return insideWorkspace(workspace, target) ? configured : null
  }
  const stateDir = config.stateDir || '.caliper'
  const file = path.join(workspace, stateDir, 'dsh-audit.jsonl')
  const target = fs.existsSync(file) ? file : nearestExisting(path.dirname(file))
  return insideWorkspace(workspace, target) ? file : null
}

export async function appendAudit(file, record) {
  if (!file) return false
  try {
    await fs.promises.mkdir(path.dirname(file), { recursive: true })
    await fs.promises.appendFile(file, `${JSON.stringify(record)}\n`, 'utf8')
    return true
  } catch {
    return false
  }
}
