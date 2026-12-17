import assert from 'node:assert/strict'
import test from 'node:test'
import { normalizeConfig } from '../src/config.js'
import { createTurnGate } from '../src/gate.js'
import { createReceiptStore } from '../src/receipt.js'
import { createAgent, tempWorkspace } from './helpers.mjs'

function makeGate(options = {}) {
  const workspace = options.workspace || tempWorkspace()
  const records = []
  const config = normalizeConfig({
    backend: 'tool',
    workdir: workspace,
    maxAttempts: options.maxAttempts || 3,
    repeatLimit: options.repeatLimit || 2,
    allowDegraded: true,
    mode: 'enforce',
    activation: 'project',
    trigger: 'financial',
  })
  const receipts = options.receipts || createReceiptStore()
  const gate = createTurnGate({
    config,
    runtime: { command: 'fake', args: [], env: {}, hasHook: false },
    receipts,
    resolveWorkspace: async () => workspace,
    findHandoff: () => null,
    runHandoff: async () => ({ allow: true, status: 'PASS', reason: 'ok' }),
    appendAudit: async (_file, payload) => { records.push(payload); return true },
    auditPathFor: () => 'audit.jsonl',
  })
  return { gate, receipts, workspace, records }
}

function agentWith(question, answer, sessionId = 'session-1') {
  return createAgent(answer, {
    sessionId,
    deriveMessages: () => [
      { role: 'user', content: [{ type: 'text', text: question }] },
      { role: 'assistant', content: [{ type: 'text', text: answer }] },
    ],
  })
}

function signal() {
  return new AbortController().signal
}

const MARKET_ANSWER = '上证指数 3600.65 点，跌 0.50%；两市涨 1765 家、跌 3394 家；主力资金净流出 198.06 亿元。'
const DISCLOSED_MARKET_ANSWER = `以下数字未经 caliper 复算，出处：outputs/raw/intraday/cn_index_snapshot.json。\n\n${MARKET_ANSWER}`

test('大盘问题 + 带数字未披露的答复 → L302 要求披露，而不是索要个股 verdict', async () => {
  const { gate } = makeGate()
  const agent = agentWith('今天大盘怎么样', MARKET_ANSWER)
  await gate({ agent, turn: 1, signal: signal() })
  assert.equal(agent.steered.length, 1)
  const text = agent.steered[0].content[0].text
  assert.match(text, /L302/)
  assert.match(text, /未经独立复核/)
  assert.match(text, /直接回答/)
  assert.doesNotMatch(text, /verdict\.json/)
})

test('大盘问题 + 已披露的答复 → 放行并写 DOMAIN_OPEN 审计', async () => {
  const { gate, records } = makeGate()
  const agent = agentWith('今天大盘怎么样', DISCLOSED_MARKET_ANSWER)
  await gate({ agent, turn: 1, signal: signal() })
  assert.equal(agent.steered.length, 0)
  const open = records.find(item => item.status === 'DOMAIN_OPEN')
  assert.ok(open)
  assert.equal(open.reason, 'no-directional-claim')
})

test('大盘问题 + 答复夹带个股方向结论 → 仍须收据', async () => {
  const { gate } = makeGate()
  const agent = agentWith('今天大盘怎么样', `${DISCLOSED_MARKET_ANSWER}\n\n603738 建议卖出，看空。`)
  await gate({ agent, turn: 1, signal: signal() })
  assert.equal(agent.steered.length, 1)
  assert.doesNotMatch(agent.steered[0].content[0].text, /L302/)
  assert.match(agent.steered[0].content[0].text, /caliper_check/)
})

test('个股粘性不把后续大盘问题拉进无数据源的返修循环', async () => {
  const { gate } = makeGate({ maxAttempts: 5 })
  const first = agentWith('603738 怎么样', '603738 收盘 25.98 元，主力资金净流入，看多。')
  await gate({ agent: first, turn: 1, signal: signal() })
  assert.equal(first.steered.length, 1)

  const second = agentWith('今天大盘怎么样', DISCLOSED_MARKET_ANSWER)
  await gate({ agent: second, turn: 2, signal: signal() })
  assert.equal(second.steered.length, 0)
})

test('盘中问题按不可校验域处理', async () => {
  const { gate } = makeGate()
  const agent = agentWith('现在盘中走势如何', DISCLOSED_MARKET_ANSWER)
  await gate({ agent, turn: 1, signal: signal() })
  assert.equal(agent.steered.length, 0)
})

test('境外问题 + 已披露答复 → 放行', async () => {
  const { gate } = makeGate()
  const agent = agentWith('周末外盘有什么新消息', '以下未经 caliper 复算：纳指跌 2.36%，标普500 跌 1.50%。')
  await gate({ agent, turn: 1, signal: signal() })
  assert.equal(agent.steered.length, 0)
})

test('大盘问题 + 非金融答复 → 不干预', async () => {
  const { gate } = makeGate()
  const agent = agentWith('大盘指数数据在哪个目录', '数据在 outputs/raw 目录下。')
  await gate({ agent, turn: 1, signal: signal() })
  assert.equal(agent.steered.length, 0)
})

test('个股问题不受域路由影响，仍须收据', async () => {
  const { gate } = makeGate()
  const agent = agentWith('603738 现在能不能进', '603738 收盘 25.98 元，主力资金净流入，看多。')
  await gate({ agent, turn: 1, signal: signal() })
  assert.equal(agent.steered.length, 1)
  assert.match(agent.steered[0].content[0].text, /caliper_check/)
})

test('大盘问题 + 个股方向结论拿到 PASS 收据后放行', async () => {
  const { gate, receipts, workspace } = makeGate()
  const answer = `${DISCLOSED_MARKET_ANSWER}\n\n603738 建议卖出，看空。`
  receipts.issue({ sessionId: 'session-1', workspace, turn: 1, answer, status: 'PASS', failures: [] })
  const agent = agentWith('今天大盘怎么样，603738 呢', answer)
  await gate({ agent, turn: 1, signal: signal() })
  assert.equal(agent.steered.length, 0)
})

test('无提问上下文时，纯大盘答复也走披露路径而不是个股门禁', async () => {
  const { gate } = makeGate()
  const agent = createAgent(DISCLOSED_MARKET_ANSWER)
  await gate({ agent, turn: 1, signal: signal() })
  assert.equal(agent.steered.length, 0)
})

test('个股事实查询 + 数字未披露 → 只要求披露，不索要 verdict', async () => {
  const { gate } = makeGate()
  const agent = agentWith('603738 是做什么的', '603738 主营石英材料，去年营收 12.3 亿元。')
  await gate({ agent, turn: 1, signal: signal() })
  assert.equal(agent.steered.length, 1)
  assert.match(agent.steered[0].content[0].text, /L302/)
  assert.doesNotMatch(agent.steered[0].content[0].text, /verdict\.json/)
})

test('个股事实查询 + 已披露 → 放行', async () => {
  const { gate } = makeGate()
  const agent = agentWith('603738 是做什么的', '以下未经独立复核：603738 主营石英材料，去年营收 12.3 亿元。')
  await gate({ agent, turn: 1, signal: signal() })
  assert.equal(agent.steered.length, 0)
})

test('大盘答复只有定性描述没有数字 → 不干预', async () => {
  const { gate } = makeGate()
  const agent = agentWith('今天大盘怎么样', '大盘指数普跌，市场宽度偏弱，情绪谨慎。')
  await gate({ agent, turn: 1, signal: signal() })
  assert.equal(agent.steered.length, 0)
})

const EMBEDDED_BLOCK = [
  '# 校验附注（PASS）',
  '',
  '模型陈述。',
  '',
  '方向：看空 · 置信度：70% · 基准日：2026-12-04',
  '口径：A 股个股日线，截至基准日；盘中与实时变化不在本校验范围',
  '',
  '## 已校验事实',
  '',
  '1. last(close) < ma(close, 20)',
  '',
  '## 模型陈述（未经校验）',
  '',
  '- claim[1]：603738 收盘低于 20 日均线。',
  '- 失效条件：站上 20 日均线。',
  '',
  '---',
  '',
  '由 caliper render v3 生成。方向、置信度与「已校验事实」来自结构化复算；「模型陈述」是模型原文，未经语义校验。',
].join('\n')

test('大盘复盘 + 内嵌个股校验附注块（块内含方向）→ 块内方向不触发个股门禁', async () => {
  const { gate, records } = makeGate()
  const agent = agentWith('今日A股复盘', `${DISCLOSED_MARKET_ANSWER}\n\n${EMBEDDED_BLOCK}`)
  await gate({ agent, turn: 1, signal: signal() })
  assert.equal(agent.steered.length, 0)
  const open = records.find(item => item.status === 'DOMAIN_OPEN')
  assert.ok(open)
  assert.equal(open.reason, 'no-directional-claim')
})

test('块外另有方向结论 → 仍须收据，块不豁免块外判断', async () => {
  const { gate } = makeGate()
  const agent = agentWith('今日A股复盘', `${DISCLOSED_MARKET_ANSWER}\n\n603738 看空。\n\n${EMBEDDED_BLOCK}`)
  await gate({ agent, turn: 1, signal: signal() })
  assert.equal(agent.steered.length, 1)
  assert.match(agent.steered[0].content[0].text, /caliper_check/)
})