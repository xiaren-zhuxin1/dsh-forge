import assert from 'node:assert/strict'
import test from 'node:test'
import { asksOverseasOnly, looksCnEquityDomain } from '../src/answer.js'
import { normalizeConfig } from '../src/config.js'
import { createReceiptStore } from '../src/receipt.js'
import { createTurnGate } from '../src/gate.js'
import { createAgent, tempWorkspace } from './helpers.mjs'

function signal() {
  return new AbortController().signal
}

const CN_VERDICT = [
  '# 金融结论（PASS）',
  '',
  '- 基准日：2026-12-04',
  '- 方向：不给方向',
  '- 置信度：40%',
  '',
  '## 已校验事实',
  '',
  '1. last(close) < last(ma20) CNY（实际左值 205.02 CNY）',
  '   - 依据：close = 205.02；asof 2026-12-04',
  '2. last(ma20) = 227.844 CNY',
  '',
  '## 模型陈述（未经校验）',
  '',
  '- claim[1]：300750 收盘 205.02 元低于 20 日均线 227.844 元。',
].join('\n')

const OVERSEAS_ANSWER = [
  '以下数字未经 caliper 复算，整理自既有报告与公开行情快照。',
  '',
  '周五纳指跌 2.36%，标普500 跌 1.50%，道指跌 0.82%。英伟达跌 7.80%，',
  '费城半导体指数跌 3.1%。美联储官员讲话偏鹰，市场对下次议息的降息预期回落。',
  '整体看，外围风险偏好收缩，科技与半导体领跌。',
].join('\n')

function makeGate() {
  const workspace = tempWorkspace()
  const config = normalizeConfig({
    backend: 'tool', workdir: workspace, maxAttempts: 3, repeatLimit: 2,
    allowDegraded: true, mode: 'enforce', activation: 'project', trigger: 'financial',
  })
  const gate = createTurnGate({
    config,
    runtime: { command: 'fake', args: [], env: {}, hasHook: false },
    receipts: createReceiptStore(),
    resolveWorkspace: async () => workspace,
    findHandoff: () => null,
    runHandoff: async () => ({ allow: true, status: 'PASS', reason: 'ok' }),
    appendAudit: async () => true,
    auditPathFor: () => null,
  })
  return gate
}

function agentWith(question, answer) {
  return createAgent(answer, {
    deriveMessages: () => [
      { role: 'user', content: [{ type: 'text', text: question }] },
      { role: 'assistant', content: [{ type: 'text', text: answer }] },
    ],
  })
}

test('asksOverseasOnly：只问外盘的提问能认出来', () => {
  assert.equal(asksOverseasOnly('分析周末外围新消息'), true)
  assert.equal(asksOverseasOnly('周末外盘信息'), true)
  assert.equal(asksOverseasOnly('纳指这周怎么看'), true)
  // 带 A 股线索就不算"只问外盘"
  assert.equal(asksOverseasOnly('603738 怎么样'), false)
  assert.equal(asksOverseasOnly('外围对 A股 有什么影响'), false)
  assert.equal(asksOverseasOnly('帮我写个正则'), false)
})

test('looksCnEquityDomain：只写"收盘 205.02 低于 20 日均线"也算 A 股个股域', () => {
  assert.equal(looksCnEquityDomain(CN_VERDICT), true)
  assert.equal(looksCnEquityDomain(OVERSEAS_ANSWER), false)
  assert.equal(looksCnEquityDomain('今天天气不错'), false)
})

test('L301：问外盘、答 A 股个股 → 打回', async () => {
  const gate = makeGate()
  const agent = agentWith('分析周末外围新消息', CN_VERDICT)
  await gate({ agent, turn: 1, signal: signal() })
  assert.equal(agent.steered.length, 1)
  const text = agent.steered[0].content[0].text
  assert.match(text, /A 股个股/)
  assert.match(text, /L301/)
  assert.doesNotMatch(text, /写 verdict\.json|symbol \+ asof/)
  assert.match(text, /不需要 caliper 收据/)
})

test('L301：问外盘、答外盘 → 不受影响', async () => {
  const gate = makeGate()
  const agent = agentWith('分析周末外围新消息', OVERSEAS_ANSWER)
  await gate({ agent, turn: 1, signal: signal() })
  assert.equal(agent.steered.length, 0)
})

test('L301：问 A 股个股、答 A 股个股 → 不触发', async () => {
  const gate = makeGate()
  const agent = agentWith('603738 现在能不能进', CN_VERDICT)
  await gate({ agent, turn: 1, signal: signal() })
  const first = agent.steered[0]?.content[0].text || ''
  assert.doesNotMatch(first, /L301/)
})
