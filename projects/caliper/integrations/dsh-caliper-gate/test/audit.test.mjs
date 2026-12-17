import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { appendAudit, resolveAuditPath } from '../src/audit.js'
import { normalizeConfig } from '../src/config.js'
import { createReceiptStore } from '../src/receipt.js'
import { createCaliperTool } from '../src/tool.js'
import { tempWorkspace } from './helpers.mjs'

function runnerFor(status, failures = []) {
  return async (_command, args) => {
    if (args[0] === 'data') {
      const out = args[args.indexOf('-o') + 1]
      fs.writeFileSync(out, '{"dates":[],"bars":{},"docs":{}}', 'utf8')
      return { ok: true, code: 0 }
    }
    const out = args[args.indexOf('--out') + 1]
    fs.writeFileSync(out, JSON.stringify({ status, failures }), 'utf8')
    return { ok: true, code: status === 'PASS' ? 0 : 2 }
  }
}

function readRecords(file) {
  return fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map(line => JSON.parse(line))
}

test('默认审计路径落在工作区 .caliper 下', () => {
  const workspace = tempWorkspace()
  const config = normalizeConfig({ workdir: workspace })
  assert.equal(resolveAuditPath(config, workspace), path.join(workspace, '.caliper', 'dsh-audit.jsonl'))
})

test('审计路径支持相对工作区和绝对路径', () => {
  const workspace = tempWorkspace()
  const relative = normalizeConfig({ workdir: workspace, auditLog: 'logs/gate.jsonl' })
  assert.equal(resolveAuditPath(relative, workspace), path.join(workspace, 'logs', 'gate.jsonl'))

  const absolutePath = path.join(workspace, 'absolute.jsonl')
  const absolute = normalizeConfig({ workdir: workspace, auditLog: absolutePath })
  assert.equal(resolveAuditPath(absolute, workspace), absolutePath)
})

test('相对审计路径的符号链接越界时关闭审计落盘', (t) => {
  const workspace = tempWorkspace(false)
  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'caliper-audit-outside-'))
  fs.mkdirSync(path.join(outsideDir, 'caliper'))
  try {
    fs.symlinkSync(path.join(outsideDir, 'caliper'), path.join(workspace, '.caliper'), 'dir')
  } catch {
    t.skip('当前系统不允许创建目录符号链接')
    return
  }
  const config = normalizeConfig({ workdir: workspace })
  assert.equal(resolveAuditPath(config, workspace), null)
})

test('审计写入失败时静默返回 false', async () => {
  assert.equal(await appendAudit(null, { event: 'tool-check' }), false)
})

test('工具调用把 tool-check 记录真实写入 JSONL', async () => {
  const workspace = tempWorkspace()
  fs.writeFileSync(path.join(workspace, 'data.json'), '{"dates":[],"bars":{},"docs":{}}', 'utf8')
  const config = normalizeConfig({
    backend: 'tool',
    workdir: workspace,
    answerBinding: 'unbound',
    data: { allowPath: true },
  })
  const tool = createCaliperTool({
    config,
    runtime: { command: 'fake', args: [], env: {}, hasHook: false },
    receipts: createReceiptStore(),
    resolveWorkspace: async () => workspace,
    turnOf: () => 2,
    appendAudit,
    auditPathFor: target => resolveAuditPath(config, target),
    runCommandImpl: runnerFor('REFUSED', [{ rule_id: 'F101', claim_idx: 0, field: 'value', hint: '数值不一致' }]),
  })

  await tool.definition.execute(
    { answer: '答复', verdict: {}, data_path: 'data.json' },
    { agent: { id: 's9', session: { id: 's9' } }, signal: new AbortController().signal },
  )

  const file = path.join(workspace, '.caliper', 'dsh-audit.jsonl')
  const records = readRecords(file)
  assert.equal(records.length, 1)
  assert.equal(records[0].event, 'tool-check')
  assert.equal(records[0].session_id, 's9')
  assert.equal(records[0].turn, 2)
  assert.equal(records[0].status, 'REFUSED')
  assert.equal(records[0].receipt_id, null)
  assert.equal(records[0].reused_receipt, false)
  assert.deepEqual(records[0].failures, ['F101'])
  assert.match(records[0].answer_sha256, /^[0-9a-f]{64}$/)
  assert.ok(records[0].duration_ms >= 0)
})

test('复用收据时审计标记 reused_receipt', async () => {
  const workspace = tempWorkspace()
  fs.writeFileSync(path.join(workspace, 'data.json'), '{"dates":[],"bars":{},"docs":{}}', 'utf8')
  const config = normalizeConfig({
    backend: 'tool',
    workdir: workspace,
    answerBinding: 'unbound',
    data: { allowPath: true },
  })
  const tool = createCaliperTool({
    config,
    runtime: { command: 'fake', args: [], env: {}, hasHook: false },
    receipts: createReceiptStore(),
    resolveWorkspace: async () => workspace,
    turnOf: () => 4,
    appendAudit,
    auditPathFor: target => resolveAuditPath(config, target),
    runCommandImpl: runnerFor('PASS'),
  })
  const ctx = { agent: { id: 's8', session: { id: 's8' } }, signal: new AbortController().signal }

  await tool.definition.execute({ answer: '答复', verdict: {}, data_path: 'data.json' }, ctx)
  await tool.definition.execute({ answer: '答复', verdict: {}, data_path: 'data.json' }, ctx)

  const records = readRecords(path.join(workspace, '.caliper', 'dsh-audit.jsonl'))
  assert.equal(records.length, 2)
  assert.equal(records[0].reused_receipt, false)
  assert.equal(records[1].reused_receipt, true)
  assert.equal(records[1].turn, 4)
})
