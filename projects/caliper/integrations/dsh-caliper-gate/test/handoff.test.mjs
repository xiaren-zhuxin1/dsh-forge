import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { findHandoff, parseHookDecision, runHandoff } from '../src/handoff.js'
import { tempWorkspace } from './helpers.mjs'

test('解析 allow 与 deny', () => {
  const allow = parseHookDecision(JSON.stringify({
    caliperStatus: 'PASS',
    hookSpecificOutput: { permissionDecision: 'allow', permissionDecisionReason: 'ok' },
  }))
  assert.equal(allow.allow, true)
  assert.equal(allow.status, 'PASS')

  const deny = parseHookDecision(JSON.stringify({
    caliperStatus: 'REFUSED',
    hookSpecificOutput: { permissionDecision: 'deny', permissionDecisionReason: 'no' },
  }))
  assert.equal(deny.allow, false)
  assert.equal(deny.status, 'REFUSED')
})

test('无法解析的输出按失败处理', () => {
  const decision = parseHookDecision('not json')
  assert.equal(decision.allow, false)
  assert.equal(decision.status, 'ERROR')
})

test('按顺序查找 handoff 文件', () => {
  const workspace = tempWorkspace(false)
  fs.writeFileSync(path.join(workspace, 'caliper_handoff.json'), '{}')
  assert.equal(findHandoff(workspace, ['caliper_handoff.json', '.caliper/handoff.json']), path.join(workspace, 'caliper_handoff.json'))
})

test('拒绝指向工作区外的 handoff 符号链接', (t) => {
  const workspace = tempWorkspace(false)
  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'caliper-handoff-outside-'))
  const outside = path.join(outsideDir, 'handoff.json')
  fs.writeFileSync(outside, '{}')
  const link = path.join(workspace, 'caliper_handoff.json')
  try {
    fs.symlinkSync(outside, link, 'file')
  } catch {
    t.skip('当前系统不允许创建文件符号链接')
    return
  }
  assert.equal(findHandoff(workspace, ['caliper_handoff.json']), null)
})

test('允许指向工作区内的 handoff 符号链接', (t) => {
  const workspace = tempWorkspace(false)
  const target = path.join(workspace, 'real-handoff.json')
  fs.writeFileSync(target, '{}')
  const link = path.join(workspace, 'caliper_handoff.json')
  try {
    fs.symlinkSync(target, link, 'file')
  } catch {
    t.skip('当前系统不允许创建文件符号链接')
    return
  }
  assert.equal(findHandoff(workspace, ['caliper_handoff.json']), link)
})

test('缺少 hook 脚本时不冒充通过', async () => {
  const decision = await runHandoff({
    runtime: { hasHook: false },
    workspace: process.cwd(),
    sessionId: 's1',
    turn: 1,
    active: false,
    message: 'x',
  })
  assert.equal(decision.allow, false)
  assert.equal(decision.status, 'UNAVAILABLE')
})
