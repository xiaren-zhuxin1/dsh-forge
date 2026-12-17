import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'
import { normalizeConfig } from '../src/config.js'
import { createReceiptStore } from '../src/receipt.js'
import { createTurnGate } from '../src/gate.js'
import { fetchedCapacity, fetchedInSession, pipelineClaim, provenanceFailure } from '../src/provenance.js'
import { createAgent, tempWorkspace } from './helpers.mjs'

function signal() {
  return new AbortController().signal
}

/** 带工具调用记录的 agent：模拟本会话取过 / 没取过数。 */
function toolAgent(text, calls, options = {}) {
  const agent = createAgent(text, options)
  agent.session.snapshotEvents = () => [
    { type: 'turn/start', data: { turn: 1 } },
    ...calls.map((call, index) => ({ type: 'tool/call', data: { turn: 1, step: index + 1, ...call } })),
    { type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text }] } } },
  ]
  return agent
}

function makeGate(options = {}) {
  const workspace = options.workspace || tempWorkspace()
  const config = normalizeConfig({
    backend: 'tool',
    workdir: workspace,
    maxAttempts: options.maxAttempts || 3,
    repeatLimit: options.repeatLimit || 2,
    allowDegraded: true,
    mode: 'enforce',
    activation: 'project',
    trigger: options.trigger || 'financial',
  })
  const gate = createTurnGate({
    config,
    runtime: { command: 'fake', args: [], env: {}, hasHook: false },
    receipts: options.receipts || createReceiptStore(),
    resolveWorkspace: async () => workspace,
    findHandoff: () => null,
    runHandoff: async () => ({ allow: true, status: 'PASS', reason: 'ok' }),
    appendAudit: options.appendAudit || (async () => true),
    auditPathFor: () => null,
  })
  return { gate, workspace, config }
}

//: session-48951ac8 的真实答复开头（原样）。
const REAL_OPENING =
  '**口径**：新浪财经 7×24 快讯流 12/4 15:30—12/6 15:30（去重 2198 条）+ 外盘行情快照。'
  + '基准交易日 12/4（周五）。\n\n'
  + '## 一、一句话结论\n\n道指 46247.29（-0.79%）、纳指 22484.07（-2.36%）、英伟达 -7.80%。\n'

test('管线声称：认出真实答复里的"去重 N 条 + 快讯流"', () => {
  assert.ok(pipelineClaim(REAL_OPENING))
  assert.match(pipelineClaim(REAL_OPENING), /去重|快讯流/)
})

test('管线声称：常见变体都能认', () => {
  for (const sample of [
    '数据来自 7×24 快讯流。',
    '本文基于抓取 1200 条公告整理。',
    '盘口快照显示买盘厚。',
    '以上数字取自新浪财经行情接口。',
  ]) {
    assert.ok(pipelineClaim(sample), sample)
  }
})

test('管线声称：诚实转述一律放行', () => {
  for (const sample of [
    '口径：整理自工作区里的 reports/weekend-overseas-brief.md。',
    '本节沿用上一份报告的数据，未重新取数。',
    '以下数字转述自既有报告。',
  ]) {
    assert.equal(pipelineClaim(sample), null, sample)
  }
})

test('管线声称：普通叙述不误伤', () => {
  assert.equal(pipelineClaim('收盘 25.98 元站上 20 日均线，量能未放大。'), null)
  assert.equal(pipelineClaim(''), null)
})

test('抓取痕迹：web 工具与 bash 里的 curl 都算', () => {
  assert.equal(fetchedInSession(toolAgent('x', [{ name: 'web_fetch', arguments: '{"url":"https://a.b"}' }])), true)
  assert.equal(fetchedInSession(toolAgent('x', [{ name: 'bash', arguments: '{"command":"curl -s https://hq.sinajs.cn/list=int_dji"}' }])), true)
  assert.equal(fetchedInSession(toolAgent('x', [{ name: 'bash', arguments: '{"command":"ls -la"}' }])), false)
  // 全本会话一次都没抓
  assert.equal(fetchedInSession(toolAgent('x', [
    { name: 'bash', arguments: '{"command":"cat verdict.json"}' },
    { name: 'read', arguments: '{"file_path":"/tmp/x.md"}' },
  ])), false)
})

test('读不到工具历史时放行（证明不了"没抓过"就不拦）', () => {
  const agent = createAgent('x')
  // createAgent 没有 snapshotEvents
  assert.equal(fetchedInSession(agent), true)
  assert.equal(provenanceFailure({ agent, answer: REAL_OPENING }), null)
})

test('P201：声称采集但零抓取 → 失败项', () => {
  const agent = toolAgent(REAL_OPENING, [{ name: 'bash', arguments: '{"command":"ls"}' }])
  const failure = provenanceFailure({ agent, answer: REAL_OPENING })
  assert.ok(failure)
  assert.equal(failure.rule_id, 'P201')
  assert.match(failure.hint, /整理自|沿用/)
})

test('P201：抓过数据就不算', () => {
  const agent = toolAgent(REAL_OPENING, [{ name: 'bash', arguments: '{"command":"curl -s https://hq.sinajs.cn/x"}' }])
  assert.equal(provenanceFailure({ agent, answer: REAL_OPENING }), null)
})

test('门禁：境外答复声称采集却零抓取 → steer（触发早退之前拦住）', async () => {
  const { gate } = makeGate({ maxAttempts: 3 })
  const agent = toolAgent(REAL_OPENING, [{ name: 'bash', arguments: '{"command":"ls -la"}' }])
  await gate({ agent, turn: 1, signal: signal() })
  assert.equal(agent.steered.length, 1)
  assert.match(agent.steered[0].content[0].text, /抓取记录/)
  assert.match(agent.steered[0].content[0].text, /P201/)
})

test('门禁：同一答复但会话里抓过 → 按境外范围放行，不 steer', async () => {
  const { gate } = makeGate({ maxAttempts: 3 })
  const agent = toolAgent(`以下未经独立复核：\n\n${REAL_OPENING}`, [{ name: 'bash', arguments: '{"command":"curl -s https://hq.sinajs.cn/x"}' }])
  await gate({ agent, turn: 1, signal: signal() })
  assert.equal(agent.steered.length, 0)
})

test('门禁：改成"整理自"写法即可放行', async () => {
  const { gate } = makeGate({ maxAttempts: 3 })
  const text = REAL_OPENING.replace('新浪财经 7×24 快讯流 12/4 15:30—12/6 15:30（去重 2198 条）', '整理自 reports/weekend-overseas-brief.md')
  const agent = toolAgent(`以下未经独立复核：\n\n${text}`, [{ name: 'bash', arguments: '{"command":"ls"}' }])
  await gate({ agent, turn: 1, signal: signal() })
  assert.equal(agent.steered.length, 0)
})

test('门禁：P201 打回达到上限时终止回合', async () => {
  const { gate, workspace } = makeGate({ maxAttempts: 1 })
  void workspace
  const agent = toolAgent(REAL_OPENING, [{ name: 'bash', arguments: '{"command":"ls"}' }])
  await assert.rejects(() => gate({ agent, turn: 1, signal: signal() }), /门禁连续 1 次未通过/)
})
test('P202/P203：页数够但单页条数不够 → P203', () => {
  const calls = []
  for (let p = 1; p <= 9; p += 1) {
    calls.push({ type: 'tool/call', data: { name: 'bash', arguments: JSON.stringify({ command: `curl -s "http://zhibo.sina.com.cn/api/zhibo/feed?page=${p}&page_size=50"` }) } })
  }
  const agent = { session: { snapshotEvents: () => calls } }
  assert.equal(fetchedCapacity(agent), 450, '9 页 × 50 条')
  const failure = provenanceFailure({ agent, answer: '口径：抓 9 页，按 id 去重后 900 条。' })
  assert.ok(failure)
  assert.equal(failure.rule_id, 'P203')
  assert.match(failure.hint, /450/)
})

test('P203：条数在容量内 → 放行', () => {
  const calls = []
  for (let p = 1; p <= 9; p += 1) {
    calls.push({ type: 'tool/call', data: { name: 'bash', arguments: JSON.stringify({ command: `curl -s "http://zhibo.sina.com.cn/api/zhibo/feed?page=${p}&page_size=100"` }) } })
  }
  const agent = { session: { snapshotEvents: () => calls } }
  assert.equal(provenanceFailure({ agent, answer: '口径：抓 9 页，按 id 去重后 900 条。' }), null)
})
