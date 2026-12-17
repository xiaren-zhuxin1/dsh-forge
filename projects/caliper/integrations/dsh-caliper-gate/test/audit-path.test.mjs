/**
 * stateDir 配置必须真的决定审计落点。
 *
 * 此前 resolveAuditPath 写死 .caliper/，config.stateDir 形同虚设 ——
 * 实测 session-2d4bf616：配置写了 caliper，7 条 turn-stopping 却全落进 .caliper/。
 */
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { resolveAuditPath } from '../src/audit.js'

function workspace() {
  const root = mkdtempSync(join(tmpdir(), 'caliper-audit-'))
  return root
}

test('stateDir 写了就落在该目录', () => {
  const ws = workspace()
  mkdirSync(join(ws, 'caliper'), { recursive: true })
  const path = resolveAuditPath({ stateDir: 'caliper' }, ws)
  assert.equal(path, join(ws, 'caliper', 'dsh-audit.jsonl'))
})

test('未写 stateDir 退回 .caliper', () => {
  const ws = workspace()
  mkdirSync(join(ws, '.caliper'), { recursive: true })
  const path = resolveAuditPath({}, ws)
  assert.equal(path, join(ws, '.caliper', 'dsh-audit.jsonl'))
})

test('auditLog 显式指定优先于 stateDir', () => {
  const ws = workspace()
  mkdirSync(join(ws, 'out'), { recursive: true })
  const path = resolveAuditPath({ stateDir: 'caliper', auditLog: 'out/a.jsonl' }, ws)
  assert.equal(path, join(ws, 'out', 'a.jsonl'))
})

test('显式绝对路径按原样返回（调用方自负其责）', () => {
  const ws = workspace()
  // Windows 风格路径在 POSIX 上不构成 path.isAbsolute 的绝对路径，走盘符判断
  // 的用例只在 win32 下成立；POSIX 用真实的绝对路径等价验证。
  const winPath = 'C:\\Windows\\x.jsonl'
  const posixPath = '/tmp/caliper-audit-absolute/x.jsonl'
  const isWin = process.platform === 'win32'
  const path = resolveAuditPath({ auditLog: isWin ? winPath : posixPath }, ws)
  assert.equal(path, isWin ? winPath : posixPath)
})

test('相对路径解析到工作区外时拒绝', () => {
  const ws = workspace()
  // 同上：POSIX 上用 ../ 越界等价验证 Windows 的 ..\ 越界。
  const escape = process.platform === 'win32' ? '..\\..\\outside\\a.jsonl' : '../../outside/a.jsonl'
  const path = resolveAuditPath({ auditLog: escape }, ws)
  assert.equal(path, null)
})