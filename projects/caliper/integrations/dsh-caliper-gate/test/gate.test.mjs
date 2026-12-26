import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { normalizeConfig } from '../src/config.js'
import { CaliperGateError, createTurnGate } from '../src/gate.js'
import { createReceiptStore } from '../src/receipt.js'
import { createAgent, tempWorkspace } from './helpers.mjs'

function makeGate(options = {}) {
  const workspace = options.workspace || tempWorkspace()
  const config = normalizeConfig({
    backend: options.backend || 'tool',
    workdir: workspace,
    maxAttempts: options.maxAttempts || 1,
    repeatLimit: options.repeatLimit || 2,
    allowDegraded: options.allowDegraded ?? true,
    mode: options.mode || 'enforce',
    activation: options.activation || 'project',
    trigger: options.trigger || 'all',
    failClosedOnRunnerError: options.failClosedOnRunnerError ?? true,
    components: options.components || {},
  })
  const receipts = options.receipts || createReceiptStore()
  const gate = createTurnGate({
    config,
    runtime: { command: 'fake', args: [], env: {}, hasHook: false },
    receipts,
    resolveWorkspace: options.resolveWorkspace || (async () => workspace),
    findHandoff: () => options.handoff ? path.join(workspace, 'caliper_handoff.json') : null,
    runHandoff: options.runHandoff || (async () => ({ allow: true, status: 'PASS', reason: 'ok' })),
    appendAudit: options.appendAudit || (async () => true),
    auditPathFor: () => null,
    budget: options.budget || null,
  })
  return { gate, receipts, workspace, config }
}

function signal() {
  return new AbortController().signal
}

test('没有收据时拦截并 steer', async () => {
  const { gate } = makeGate({ maxAttempts: 3 })
  const agent = createAgent('主力资金净流入，股价看多。')
  await gate({ agent, turn: 1, signal: signal() })
  assert.equal(agent.steered.length, 1)
  assert.match(agent.steered[0].content[0].text, /不能结束/)
  assert.match(agent.steered[0].content[0].text, /caliper_check/)
})

test('无法读取最终答复时失败关闭', async () => {
  const { gate } = makeGate({ maxAttempts: 3 })
  const agent = createAgent('', {
    deriveMessages: () => { throw new Error('broken session') },
  })
  await gate({ agent, turn: 1, signal: signal() })
  assert.equal(agent.steered.length, 1)
  assert.match(agent.steered[0].content[0].text, /无法读取最终答复/)
  assert.doesNotMatch(agent.steered[0].content[0].text, /SHA-256/)
})

test('COMPOSED 后改动成品文本：点名收据还在、是你改了字（RECEIPT_MUTATED）', async () => {
  const events = []
  const { gate, receipts, workspace } = makeGate({
    maxAttempts: 5,
    appendAudit: (_file, payload) => { events.push(payload); return Promise.resolve() },
  })
  receipts.issue({
    sessionId: 'session-1',
    workspace,
    turn: 1,
    answer: '正文。\n\n---\n\n> **📎 Caliper 校验附注（PASS）**\n>\n> 由 caliper render v5 生成',
    status: 'PASS',
    failures: [],
  })
  // 模型在 COMPOSED 之后用 bash 清理/润色，最终消息与成品答复不再一致
  const agent = createAgent('正文。\n\n---\n\n> **📎 Caliper 校验附注（PASS）**\n>\n> 由 caliper render v5 生成\n\n（补充说明：以上已清理占位符。）')
  await gate({ agent, turn: 1, signal: signal() })
  assert.equal(agent.steered.length, 1)
  const text = agent.steered[0].content[0].text
  assert.match(text, /已签发过收据/)
  assert.match(text, /改动了文本/)
  assert.match(text, /一字不动/)
  const last = events[events.length - 1]
  assert.equal(last.status, 'RECEIPT_MUTATED')
})

test('未激活项目不因答复不可读而拦截', async () => {
  const { gate } = makeGate({ maxAttempts: 3, workspace: tempWorkspace(false) })
  const agent = createAgent('', {
    deriveMessages: () => { throw new Error('broken session') },
  })
  await gate({ agent, turn: 1, signal: signal() })
  assert.equal(agent.steered.length, 0)
})

test('答复不可读且工作区未知时仍失败关闭', async () => {
  const { gate } = makeGate({
    maxAttempts: 3,
    activation: 'always',
    resolveWorkspace: async () => { throw new Error('no workspace') },
  })
  const agent = createAgent('', {
    deriveMessages: () => { throw new Error('broken session') },
  })
  await gate({ agent, turn: 1, signal: signal() })
  assert.equal(agent.steered.length, 1)
  assert.match(agent.steered[0].content[0].text, /无法确定工作目录/)
  assert.doesNotMatch(agent.steered[0].content[0].text, /SHA-256/)
})

test('同一回合被打回后不能靠删词逃逸；新回合重新路由不粘死', async () => {
  const { gate } = makeGate({ maxAttempts: 5, trigger: 'financial' })
  const first = createAgent('603738 主力资金净流入 3.2 亿，股价看多。')
  await gate({ agent: first, turn: 1, signal: signal() })
  assert.equal(first.steered.length, 1)

  const escape = createAgent('好的，就按上面的结论执行。')
  await gate({ agent: escape, turn: 1, signal: signal() })
  assert.equal(escape.steered.length, 1)

  const nextTurn = createAgent('好的，就按上面的结论执行。')
  await gate({ agent: nextTurn, turn: 2, signal: signal() })
  assert.equal(nextTurn.steered.length, 0)
})

test('回合内降级披露是合法出口：删方向词 + 明确披露 → 放行', async () => {
  const { gate } = makeGate({ maxAttempts: 5, trigger: 'financial' })
  const first = createAgent('603738 主力资金净流入 3.2 亿，股价看多。')
  await gate({ agent: first, turn: 1, signal: signal() })
  assert.equal(first.steered.length, 1)

  const downgraded = createAgent('以下数字未经独立复核，来源：outputs/raw/snap.json。603738 主力资金净流入 3.2 亿。')
  await gate({ agent: downgraded, turn: 1, signal: signal() })
  assert.equal(downgraded.steered.length, 0)
})

test('个股门禁不把后续纯美股答复拉进无数据源的返修循环', async () => {
  const { gate } = makeGate({ maxAttempts: 5, trigger: 'financial' })
  const first = createAgent('603738 主力资金净流入 3.2 亿，股价看多。')
  await gate({ agent: first, turn: 1, signal: signal() })
  assert.equal(first.steered.length, 1)

  const second = createAgent('以下未经独立复核：纳指跌 2.44%，标普500 跌 1.18%，道指走平。')
  await gate({ agent: second, turn: 2, signal: signal() })
  assert.equal(second.steered.length, 0)
})

test('A 股历史不把后续纯美股用户问题重新拉回门禁', async () => {
  const { gate } = makeGate({ maxAttempts: 5, trigger: 'financial' })
  const agent = createAgent('', {
    deriveMessages: () => [
      { role: 'user', content: [{ type: 'text', text: '帮我看看 A 股主力资金和股价。' }] },
      { role: 'assistant', content: [{ type: 'text', text: '好的。' }] },
      { role: 'user', content: [{ type: 'text', text: '纳指跌 2.44%，标普500 跌 1.18%。' }] },
      { role: 'assistant', content: [{ type: 'text', text: '以下未经 caliper 复算：纳指跌 2.44%，标普500 跌 1.18%，道指走平。' }] },
    ],
  })
  await gate({ agent, turn: 2, signal: signal() })
  assert.equal(agent.steered.length, 0)
})

test('金融提问 + 无方向无数字的平淡答复不再被问题粘性拖进门禁', async () => {
  const { gate } = makeGate({ maxAttempts: 5, trigger: 'financial' })
  const agent = createAgent('', {
    deriveMessages: () => [
      { role: 'user', content: [{ type: 'text', text: '帮我看看这只股票的均线和主力资金。' }] },
      { role: 'assistant', content: [{ type: 'text', text: '已经按你的要求处理完了。' }] },
    ],
  })
  await gate({ agent, turn: 1, signal: signal() })
  assert.equal(agent.steered.length, 0)
})

test('用户问题与答复都不涉及金融时不做干预', async () => {
  const { gate } = makeGate({ maxAttempts: 5, trigger: 'financial' })
  const agent = createAgent('', {
    deriveMessages: () => [
      { role: 'user', content: [{ type: 'text', text: '解释一下这段 TypeScript 为什么会类型收窄失败。' }] },
      { role: 'assistant', content: [{ type: 'text', text: '因为联合类型在闭包里丢失了判别属性。' }] },
    ],
  })
  await gate({ agent, turn: 1, signal: signal() })
  assert.equal(agent.steered.length, 0)
})

test('financial 触发只覆盖方向结论与披露，纯美股指数披露后不进入返修循环', async () => {
  const { gate } = makeGate({ maxAttempts: 5, trigger: 'financial' })
  const agent = createAgent('以下未经独立复核：纳指跌 2.44%，标普500 跌 1.18%，道指走平。')
  await gate({ agent, turn: 1, signal: signal() })
  assert.equal(agent.steered.length, 0)
})

test('financial 触发不把工程/审计类问答拉进金融返修循环', async () => {
  // 真实踩过：trigger=all 时模型回答"这个门禁有没有效""把插件改一下"，
  // 因为不带 A 股线索而豁免，被当成逃逸拉回，最后只能交一份无关的 no_call 结论。
  const { gate } = makeGate({ maxAttempts: 3, trigger: 'financial' })
  const agent = createAgent('门禁没有改动，源码逐文件比对无差异。', {
    deriveMessages: () => [
      { role: 'user', content: [{ type: 'text', text: '推送更新到 dsh 了吗？' }] },
      { role: 'assistant', content: [{ type: 'text', text: '门禁没有改动，源码逐文件比对无差异。' }] },
    ],
  })
  await gate({ agent, turn: 1, signal: signal() })
  assert.equal(agent.steered.length, 0)
})

test('工作区里躺着 handoff.json，不会让 trigger=financial 失效', async () => {
  // 真实踩到的坑：caliper-demo 里有个 v1 兼容的 .caliper/handoff.json。
  // 早先的判定用 `!handoffPath`，只要这个文件存在，trigger=financial 就整体
  // 失效——一次纯外围/美股答复（cn=false, foreign=true）被拉进只有 A 股数据源
  // 的返修循环，模型最后交了份与提问无关的 603738 结论。
  const { gate } = makeGate({ maxAttempts: 3, trigger: 'financial', handoff: true, backend: 'tool' })
  const agent = createAgent('以下未经独立复核：纳指跌 2.36%，标普500 跌 1.50%，英伟达 -7.80%。')
  await gate({ agent, turn: 1, signal: signal() })
  assert.equal(agent.steered.length, 0)
})

test('handoff 真的在用（backend=handoff）时，trigger 过滤不绕过', async () => {
  // 反过来：走 handoff 后端时，handoff 文件就是本回合的实际入口，仍需门禁。
  // 这里断言 handoff 确实被调用（而不是被 trigger 过滤提前 return）。
  let calls = 0
  const { gate } = makeGate({
    maxAttempts: 3,
    trigger: 'financial',
    handoff: true,
    backend: 'handoff',
    runHandoff: async () => { calls += 1; return { allow: true, status: 'PASS', reason: 'ok' } },
  })
  const agent = createAgent('纳指跌 2.36%，标普500 跌 1.50%。')
  await gate({ agent, turn: 1, signal: signal() })
  assert.equal(calls, 1, 'handoff 后端下，纯外围答复也要走 handoff 校验')
})

test('个股数字无方向结论时只要求披露（L302），不索要 verdict', async () => {
  const { gate } = makeGate({ maxAttempts: 3, trigger: 'financial' })
  const agent = createAgent('603738 收盘 25.98 元，主力资金净流入。')
  await gate({ agent, turn: 1, signal: signal() })
  assert.equal(agent.steered.length, 1)
  assert.match(agent.steered[0].content[0].text, /L302/)
  assert.match(agent.steered[0].content[0].text, /未经独立复核/)
})

test('个股方向结论仍须收据', async () => {
  const { gate } = makeGate({ maxAttempts: 3, trigger: 'financial' })
  const agent = createAgent('603738 收盘 25.98 元，主力资金净流入，看多。')
  await gate({ agent, turn: 1, signal: signal() })
  assert.equal(agent.steered.length, 1)
  assert.match(agent.steered[0].content[0].text, /caliper_check/)
  assert.doesNotMatch(agent.steered[0].content[0].text, /L302/)
})

test('同一答复重复失败时先给一次降级指令，再原样重复才终止', async () => {
  const { gate } = makeGate({ maxAttempts: 5 })
  const agent = createAgent('主力资金净流入，股价看多。')
  await gate({ agent, turn: 1, signal: signal() })
  assert.equal(agent.steered.length, 1)

  await gate({ agent, turn: 1, signal: signal() })
  assert.equal(agent.steered.length, 2)
  assert.match(agent.steered[1].content[0].text, /最后一次机会/)
  assert.match(agent.steered[1].content[0].text, /降级答复/)

  await assert.rejects(
    () => gate({ agent, turn: 1, signal: signal() }),
    (error) => {
      assert.ok(error instanceof CaliperGateError)
      assert.equal(error.code, 'CALIPER_GATE_REPEAT')
      return true
    },
  )
})

test('PASS 收据直接放行', async () => {
  const { gate, receipts, workspace } = makeGate({ maxAttempts: 3 })
  receipts.issue({ sessionId: 'session-1', workspace, turn: 1, answer: '结论', status: 'PASS', failures: [] })
  const agent = createAgent('结论')
  await gate({ agent, turn: 1, signal: signal() })
  assert.equal(agent.steered.length, 0)
})

test('DEGRADED 在允许时放行，禁止时拦截', async () => {
  const allowed = makeGate({ maxAttempts: 3, allowDegraded: true })
  allowed.receipts.issue({ sessionId: 'session-1', workspace: allowed.workspace, turn: 1, answer: '结论', status: 'DEGRADED', failures: [] })
  const agent = createAgent('结论')
  await allowed.gate({ agent, turn: 1, signal: signal() })
  assert.equal(agent.steered.length, 0)

  const blocked = makeGate({ maxAttempts: 3, allowDegraded: false })
  blocked.receipts.issue({ sessionId: 'session-1', workspace: blocked.workspace, turn: 1, answer: '结论', status: 'DEGRADED', failures: [] })
  const second = createAgent('结论')
  await blocked.gate({ agent: second, turn: 1, signal: signal() })
  assert.equal(second.steered.length, 1)
})

test('收据属于其他工作区时拦截', async () => {
  const { gate, receipts, workspace } = makeGate({ maxAttempts: 3 })
  receipts.issue({
    sessionId: 'session-1',
    workspace: path.join(path.dirname(workspace), 'other-workspace'),
    turn: 1,
    answer: '结论',
    status: 'PASS',
    failures: [],
  })
  const agent = createAgent('结论')
  await gate({ agent, turn: 1, signal: signal() })
  assert.equal(agent.steered.length, 1)
  assert.match(agent.steered[0].content[0].text, /其他工作区/)
})

test('收据与工作区一致时仍按回合绑定拦截', async () => {
  const { gate, receipts, workspace } = makeGate({ maxAttempts: 3 })
  receipts.issue({ sessionId: 'session-1', workspace, turn: 1, answer: '结论', status: 'PASS', failures: [] })
  const agent = createAgent('结论')
  await gate({ agent, turn: 2, signal: signal() })
  assert.equal(agent.steered.length, 1)
  assert.match(agent.steered[0].content[0].text, /其他回合/)
})

test('收据没有回合绑定时不按通配放行', async () => {
  const { gate, receipts, workspace } = makeGate({ maxAttempts: 3 })
  receipts.issue({ sessionId: 'session-1', workspace, turn: null, answer: '结论', status: 'PASS', failures: [] })
  const agent = createAgent('结论')
  await gate({ agent, turn: 1, signal: signal() })
  assert.equal(agent.steered.length, 1)
  assert.match(agent.steered[0].content[0].text, /没有回合绑定/)
})

test('收据和当前回合都没有 turn 时也不放行', async () => {
  const { gate, receipts, workspace } = makeGate({ maxAttempts: 3 })
  receipts.issue({ sessionId: 'session-1', workspace, turn: null, answer: '结论', status: 'PASS', failures: [] })
  const agent = createAgent('结论')
  await gate({ agent, turn: null, signal: signal() })
  assert.equal(agent.steered.length, 1)
  assert.match(agent.steered[0].content[0].text, /没有回合绑定/)
})

test('收据绑定 0 回合时也不按通配放行', async () => {
  const { gate, receipts, workspace } = makeGate({ maxAttempts: 3 })
  receipts.issue({ sessionId: 'session-1', workspace, turn: 0, answer: '结论', status: 'PASS', failures: [] })
  const agent = createAgent('结论')
  await gate({ agent, turn: 0, signal: signal() })
  assert.equal(agent.steered.length, 1)
  assert.match(agent.steered[0].content[0].text, /没有回合绑定/)
})

test('超过重试上限时抛出错误而不是无限循环', async () => {
  const { gate } = makeGate({ maxAttempts: 1 })
  const agent = createAgent('结论')
  await assert.rejects(
    gate({ agent, turn: 1, signal: signal() }),
    error => error instanceof CaliperGateError && error.code === 'CALIPER_GATE_EXHAUSTED',
  )
})

test('清理重试计数不会误删前缀相同的其他会话', async () => {
  const { gate } = makeGate({ maxAttempts: 2, repeatLimit: 5 })
  const prefixAgent = createAgent('结论', { sessionId: 'abc' })
  const colonAgent = createAgent('结论', { sessionId: 'abc:def' })
  await gate({ agent: colonAgent, turn: 1, signal: signal() })
  await gate({ agent: prefixAgent, turn: 1, signal: signal() })
  gate.resetSession('abc')
  await assert.rejects(
    gate({ agent: colonAgent, turn: 1, signal: signal() }),
    error => error instanceof CaliperGateError && error.code === 'CALIPER_GATE_EXHAUSTED',
  )
})

test('观察模式只记录不拦截', async () => {
  const { gate } = makeGate({ maxAttempts: 1, mode: 'observe' })
  const agent = createAgent('结论')
  await gate({ agent, turn: 1, signal: signal() })
  assert.equal(agent.steered.length, 0)
})

test('子 agent 默认跳过', async () => {
  const { gate } = makeGate({ maxAttempts: 3 })
  const agent = createAgent('结论', { origin: 'subagent' })
  await gate({ agent, turn: 1, signal: signal() })
  assert.equal(agent.steered.length, 0)
})

test('一旦激活，删除项目标记不会让同会话失效', async () => {
  const { gate, workspace } = makeGate({ maxAttempts: 3 })
  const agent = createAgent('结论')
  await gate({ agent, turn: 1, signal: signal() })
  assert.equal(agent.steered.length, 1)
  fs.rmSync(path.join(workspace, '.caliper', 'enabled'))
  await gate({ agent, turn: 2, signal: signal() })
  assert.equal(agent.steered.length, 2)
})

test('没有项目标记且没有 handoff 时放行', async () => {
  const workspace = tempWorkspace(false)
  const { gate } = makeGate({ workspace, maxAttempts: 3 })
  const agent = createAgent('结论')
  await gate({ agent, turn: 1, signal: signal() })
  assert.equal(agent.steered.length, 0)
})

test('auto 在工具门禁可用时不用 handoff 回退', async () => {
  const workspace = tempWorkspace()
  fs.writeFileSync(path.join(workspace, 'caliper_handoff.json'), '{}')
  let handoffCalls = 0
  const { gate } = makeGate({
    workspace,
    backend: 'auto',
    handoff: true,
    maxAttempts: 3,
    runHandoff: async () => {
      handoffCalls += 1
      return { allow: true, status: 'PASS', reason: 'ok' }
    },
  })
  const agent = createAgent('结论')
  await gate({ agent, turn: 1, signal: signal() })
  assert.equal(handoffCalls, 0)
  assert.equal(agent.steered.length, 1)
})

test('auto 在 toolGate 关闭时才走 handoff 回退', async () => {
  const workspace = tempWorkspace()
  fs.writeFileSync(path.join(workspace, 'caliper_handoff.json'), '{}')
  let handoffCalls = 0
  const { gate } = makeGate({
    workspace,
    backend: 'auto',
    components: { toolGate: false },
    handoff: true,
    maxAttempts: 3,
    runHandoff: async () => {
      handoffCalls += 1
      return { allow: true, status: 'PASS', reason: 'ok' }
    },
  })
  const agent = createAgent('结论')
  await gate({ agent, turn: 1, signal: signal() })
  assert.equal(handoffCalls, 1)
  assert.equal(agent.steered.length, 0)
})

test('toolGate 关闭且没有 handoff 时直接失败而不是空转', async () => {
  const workspace = tempWorkspace()
  const { gate } = makeGate({
    workspace,
    backend: 'auto',
    components: { toolGate: false },
    maxAttempts: 3,
    handoff: false,
  })
  await assert.rejects(
    gate({ agent: createAgent('结论'), turn: 1, signal: signal() }),
    error => error instanceof CaliperGateError && error.code === 'CALIPER_GATE_NO_VERIFIER',
  )
})

test('handoff 拒绝时按 Python 的原因返修', async () => {
  const workspace = tempWorkspace()
  fs.writeFileSync(path.join(workspace, 'caliper_handoff.json'), '{}')
  const { gate } = makeGate({
    workspace,
    backend: 'handoff',
    handoff: true,
    maxAttempts: 3,
    runHandoff: async () => ({ allow: false, status: 'REFUSED', reason: 'F101 数值不一致' }),
  })
  const agent = createAgent('结论')
  await gate({ agent, turn: 1, signal: signal() })
  assert.equal(agent.steered.length, 1)
  assert.match(agent.steered[0].content[0].text, /F101/)
})

test('handoff STUCK 直接让回合失败', async () => {
  const workspace = tempWorkspace()
  fs.writeFileSync(path.join(workspace, 'caliper_handoff.json'), '{}')
  const { gate } = makeGate({
    workspace,
    backend: 'handoff',
    handoff: true,
    runHandoff: async () => ({ allow: false, status: 'STUCK', reason: '连续失败' }),
  })
  await assert.rejects(gate({ agent: createAgent('结论'), turn: 1, signal: signal() }), CaliperGateError)
})

test('failClosedOnRunnerError=false 时校验器错误放行', async () => {
  const workspace = tempWorkspace()
  fs.writeFileSync(path.join(workspace, 'caliper_handoff.json'), '{}')
  const { gate } = makeGate({
    workspace,
    backend: 'handoff',
    handoff: true,
    failClosedOnRunnerError: false,
    runHandoff: async () => ({ allow: false, status: 'ERROR', reason: 'python 不存在' }),
  })
  const agent = createAgent('结论')
  await gate({ agent, turn: 1, signal: signal() })
  assert.equal(agent.steered.length, 0)
})

function overBudget() {
  return {
    exceeded: () => true,
    elapsedMs: () => 96 * 60_000,
    start: () => {},
    clear: () => {},
    clearSession: () => {},
    clearAll: () => {},
  }
}

test('越预算：无收据的方向结论不 steer，直接失败关闭', async () => {
  const { gate } = makeGate({ maxAttempts: 3, budget: overBudget() })
  const agent = createAgent('主力资金净流入，股价看多。')
  await assert.rejects(gate({ agent, turn: 1, signal: signal() }), CaliperGateError)
  assert.equal(agent.steered.length, 0)
})

test('越预算：有 PASS 收据的答复照常放行', async () => {
  const { gate, receipts, workspace } = makeGate({ maxAttempts: 3, budget: overBudget() })
  receipts.issue({ sessionId: 'session-1', workspace, turn: 1, answer: '结论', status: 'PASS', failures: [] })
  const agent = createAgent('结论')
  await gate({ agent, turn: 1, signal: signal() })
  assert.equal(agent.steered.length, 0)
})

test('越预算：只报数字且已披露的复盘答复照常放行', async () => {
  const { gate } = makeGate({ maxAttempts: 3, trigger: 'financial', budget: overBudget() })
  const agent = createAgent('以下数字未经独立复核，来源：outputs/raw/snap.json。上证指数收 3250.12 点。')
  await gate({ agent, turn: 1, signal: signal() })
  assert.equal(agent.steered.length, 0)
})

test('越预算：缺披露的复盘答复不 steer，直接失败关闭', async () => {
  const { gate } = makeGate({ maxAttempts: 3, trigger: 'financial', budget: overBudget() })
  const agent = createAgent('上证指数收 3250.12 点，成交额 1.2 万亿。')
  await assert.rejects(gate({ agent, turn: 1, signal: signal() }), CaliperGateError)
  assert.equal(agent.steered.length, 0)
})

test('越预算：口径造假仍然拦截', async () => {
  const { gate } = makeGate({ maxAttempts: 3, budget: overBudget() })
  const agent = createAgent('本次采集 2198 条快讯并去重后统计，道指 46247.29（-0.79%），股价看多。')
  agent.session.snapshotEvents = () => [
    { type: 'turn/start', data: { turn: 1 } },
    { type: 'tool/call', data: { turn: 1, step: 1, name: 'bash', arguments: '{"command":"ls"}' } },
  ]
  await assert.rejects(gate({ agent, turn: 1, signal: signal() }), CaliperGateError)
  assert.equal(agent.steered.length, 0)
})

test('越预算：审计记录带预算字段', async () => {
  const records = []
  const { gate } = makeGate({
    maxAttempts: 3,
    budget: overBudget(),
    appendAudit: async (_file, record) => { records.push(record); return true },
  })
  const agent = createAgent('主力资金净流入，股价看多。')
  await assert.rejects(gate({ agent, turn: 1, signal: signal() }), CaliperGateError)
  assert.ok(records.some((record) => record.status === 'TURN_BUDGET'))
  const failed = records.find((record) => record.budget_exhausted === true && record.status !== 'TURN_BUDGET')
  assert.ok(failed)
  assert.equal(failed.elapsed_minutes, 96)
})

test('未越预算：行为不变，仍用 steer 返修', async () => {
  const budget = {
    exceeded: () => false,
    elapsedMs: () => 3 * 60_000,
    start: () => {},
    clear: () => {},
    clearSession: () => {},
    clearAll: () => {},
  }
  const { gate } = makeGate({ maxAttempts: 3, budget })
  const agent = createAgent('主力资金净流入，股价看多。')
  await gate({ agent, turn: 1, signal: signal() })
  assert.equal(agent.steered.length, 1)
})


test('回合内被拦次数超过上限时熔断，而不是继续 steer 拉长回合', async () => {
  // session-bd6a64ae：每版答复都不同（repeat=1），maxAttempts/repeatLimit 永不触发，
  // 门禁只能靠「本回合已被拦多少次」兜底。
  const { gate, workspace } = makeGate({ maxAttempts: 99, repeatLimit: 99 })
  const config = normalizeConfig({
    backend: 'tool',
    workdir: workspace,
    maxAttempts: 99,
    repeatLimit: 99,
    maxBlocksPerTurn: 3,
    components: { prompt: false },
  })
  const gated = createTurnGate({
    config,
    runtime: { command: 'fake', args: [], env: {}, hasHook: false },
    receipts: createReceiptStore(),
    resolveWorkspace: async () => workspace,
    findHandoff: () => null,
    runHandoff: async () => ({ allow: true, status: 'PASS', reason: 'ok' }),
    appendAudit: async () => true,
    auditPathFor: () => null,
    budget: null,
  })
  let halted = null
  for (let index = 0; index < 6; index += 1) {
    const agent = createAgent(`第 ${index} 版答复，主力资金净流入，股价看多。`)
    try {
      await gated({ agent, turn: 1, signal: signal() })
    } catch (error) {
      halted = error
      break
    }
  }
  assert.ok(halted, '应该在超过 maxBlocksPerTurn 时抛出')
  assert.equal(halted.code, 'CALIPER_GATE_LOOP')
  assert.match(halted.message, /本回合已被拦/)
  assert.ok(gate)
})

test('熔断计数按回合隔离，resetTurn 后重新计数', async () => {
  const workspace = tempWorkspace()
  const config = normalizeConfig({ backend: 'tool', workdir: workspace, maxAttempts: 99, repeatLimit: 99, maxBlocksPerTurn: 2 })
  const gated = createTurnGate({
    config,
    runtime: { command: 'fake', args: [], env: {}, hasHook: false },
    receipts: createReceiptStore(),
    resolveWorkspace: async () => workspace,
    findHandoff: () => null,
    runHandoff: async () => ({ allow: true, status: 'PASS', reason: 'ok' }),
    appendAudit: async () => true,
    auditPathFor: () => null,
    budget: null,
  })
  for (let index = 0; index < 2; index += 1) {
    await gated({ agent: createAgent(`版本 ${index}，主力资金净流入，股价看多。`), turn: 1, signal: signal() })
  }
  gated.resetTurn('session-test', 1)
  const agent = createAgent('新回合的答复，主力资金净流入，股价看多。')
  await gated({ agent, turn: 2, signal: signal() })
  assert.equal(agent.steered.length, 1)
})
