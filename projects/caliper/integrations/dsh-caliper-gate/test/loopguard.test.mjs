import assert from 'node:assert/strict'
import test from 'node:test'
import { callFingerprint, createLoopGuard, resultFingerprint } from '../src/loopguard.js'

// 复现 session-bd6a64ae：同一条 bash 命令 + 同一份结果，192 次。
const LOOP_CMD = `cd ~/文档/QUANT/app; python3 - <<'EOF'\nimport sqlite3\nc=sqlite3.connect('data/quant.db'); c.row_factory=sqlite3.Row\nfor r in c.execute("select * from account_intraday limit 3"): print(dict(r))\nEOF`
const LOOP_RESULT = {
  isError: false,
  content: [{ type: 'text', text: '(no output)' }],
}

const execFor = (command, agent = { session: { id: 'session-bd6a64ae' } }, turn = 1) => ({
  name: 'bash',
  arguments: { command },
  agent,
  turn,
})

const guardOf = (overrides = {}) => createLoopGuard({
  config: { softLimit: 4, hardLimit: 8, turnBudget: 24, ...overrides },
})

test('指纹忽略无关空白与行尾分号', () => {
  assert.equal(callFingerprint('bash', { command: 'ls -la;' }), callFingerprint('bash', { command: 'ls  -la' }))
  assert.notEqual(callFingerprint('bash', { command: 'ls -la' }), callFingerprint('bash', { command: 'ls -l' }))
})

test('结果指纹对空白不敏感，对内容敏感', () => {
  assert.equal(resultFingerprint('(no output)'), resultFingerprint('(no output)\n\n'))
  assert.notEqual(resultFingerprint('(no output)'), resultFingerprint('rows: 3'))
})

test('同一调用 + 同一结果：先提醒、再阻断，绝不无限放行', async () => {
  const guard = guardOf()
  const actions = []
  for (let index = 0; index < 10; index += 1) {
    const decision = await guard.postExecute(execFor(LOOP_CMD), LOOP_RESULT, () => Promise.resolve({ kind: 'accept' }))
    actions.push(decision?.kind === 'block' ? 'block' : 'accept')
  }
  // 前 3 次放行，第 4 次起提醒，第 8 次起阻断
  assert.deepEqual(actions.slice(0, 3), ['accept', 'accept', 'accept'])
  assert.equal(actions[7], 'block')
  assert.ok(actions.slice(7).every(kind => kind === 'block'))
})

test('阻断反馈里带上「换做法」的具体指令，而不是只说重复了', async () => {
  const guard = guardOf()
  let decision
  for (let index = 0; index < 8; index += 1) {
    decision = await guard.postExecute(execFor(LOOP_CMD), LOOP_RESULT, () => Promise.resolve({ kind: 'accept' }))
  }
  const text = decision.feedback[0].content[0].text + decision.feedback[0].content[1].text
  assert.match(text, /第 8 次/)
  assert.match(text, /换参数或换工具/)
  assert.match(text, /如实说明缺口/)
})

test('拿到新信息的那一次不算空转（窗口内新指纹 count=1）', async () => {
  const guard = guardOf()
  for (let index = 0; index < 5; index += 1) {
    await guard.postExecute(execFor(LOOP_CMD), LOOP_RESULT, () => Promise.resolve({ kind: 'accept' }))
  }
  const fresh = { isError: false, content: [{ type: 'text', text: "('2026-08-14',)" }] }
  const afterFresh = await guard.postExecute(execFor(LOOP_CMD), fresh, () => Promise.resolve({ kind: 'accept' }))
  assert.equal(afterFresh.kind, 'accept')
})

test('换一条命令同样不算空转（只认「同调用 + 同结果」）', async () => {
  const guard = guardOf()
  for (let index = 0; index < 8; index += 1) {
    const decision = await guard.postExecute(execFor(LOOP_CMD), LOOP_RESULT, () => Promise.resolve({ kind: 'accept' }))
    assert.ok(decision)
  }
  const other = await guard.postExecute(execFor('ls -la'), LOOP_RESULT, () => Promise.resolve({ kind: 'accept' }))
  assert.equal(other.kind, 'accept')
})

test('累计到 turnBudget 判回合空转，用 throw 让宿主收敛回合', async () => {
  const guard = guardOf({ hardLimit: 3, turnBudget: 5 })
  let halted = null
  for (let index = 0; index < 40; index += 1) {
    try {
      await guard.postExecute(execFor(LOOP_CMD), LOOP_RESULT, () => Promise.resolve({ kind: 'accept' }))
    } catch (error) {
      halted = error
      break
    }
  }
  assert.ok(halted, '应该在累计到上限时抛出')
  assert.equal(halted.code, 'CALIPER_LOOP_HALT')
  assert.match(halted.message, /空转上限|关闭本回合/)
})

test('相同错误的调用也参与计数——错误不会让模型自动换做法', async () => {
  const guard = guardOf()
  const failed = { isError: true, content: [{ type: 'text', text: 'boom' }] }
  const actions = []
  for (let index = 0; index < 10; index += 1) {
    const decision = await guard.postExecute(execFor(LOOP_CMD), failed, () => Promise.resolve({ kind: 'accept' }))
    actions.push(decision?.kind === 'block' ? 'block' : 'accept')
  }
  // 与正常结果相同：第 4 次提醒，第 8 次阻断
  assert.deepEqual(actions.slice(0, 3), ['accept', 'accept', 'accept'])
  assert.equal(actions[7], 'block')
})

test('不同错误文本重置计数（拿到了新信息）', async () => {
  const guard = guardOf()
  const err1 = { isError: true, content: [{ type: 'text', text: 'boom' }] }
  const err2 = { isError: true, content: [{ type: 'text', text: 'different error' }] }
  for (let index = 0; index < 5; index += 1) {
    await guard.postExecute(execFor(LOOP_CMD), err1, () => Promise.resolve({ kind: 'accept' }))
  }
  const fresh = await guard.postExecute(execFor(LOOP_CMD), err2, () => Promise.resolve({ kind: 'accept' }))
  assert.equal(fresh.kind, 'accept')
})

test('不同会话/回合各自计数', async () => {
  const guard = guardOf()
  const other = { session: { id: 'session-other' } }
  for (let index = 0; index < 7; index += 1) {
    await guard.postExecute(execFor(LOOP_CMD), LOOP_RESULT, () => Promise.resolve({ kind: 'accept' }))
  }
  const fresh = await guard.postExecute(execFor(LOOP_CMD, other), LOOP_RESULT, () => Promise.resolve({ kind: 'accept' }))
  assert.equal(fresh.kind, 'accept')
  guard.resetTurn('session-bd6a64ae', 1)
  const afterReset = await guard.postExecute(execFor(LOOP_CMD), LOOP_RESULT, () => Promise.resolve({ kind: 'accept' }))
  assert.equal(afterReset.kind, 'accept')
})

test('已有 block 决策不被接管', async () => {
  const guard = guardOf()
  const decision = await guard.postExecute(execFor(LOOP_CMD), LOOP_RESULT, () => Promise.resolve({ kind: 'block' }))
  assert.equal(decision.kind, 'block')
})

// ─── v0.19.4 加固：交替循环、turn 缺失、时间预算 ───

test('交替循环 A,B,A,B 也能捕获（滑动窗口，不要求连续）', async () => {
  const guard = guardOf({ softLimit: 3, hardLimit: 5, turnBudget: 12 })
  const cmdA = 'select * from account_intraday limit 3'
  const cmdB = 'select * from lcer_score'
  const resA = { isError: false, content: [{ type: 'text', text: '(no output)' }] }
  const resB = { isError: false, content: [{ type: 'text', text: 'score: 0.7' }] }
  let blocked = false
  for (let index = 0; index < 20; index += 1) {
    const cmd = index % 2 === 0 ? cmdA : cmdB
    const res = index % 2 === 0 ? resA : resB
    const decision = await guard.postExecute(execFor(cmd), res, () => Promise.resolve({ kind: 'accept' }))
    if (decision?.kind === 'block') { blocked = true; break }
  }
  assert.ok(blocked, '交替循环应该在窗口内同指纹达到 hardLimit 时阻断')
})

test('turn 缺失时仍计数（落入 no-turn 桶，不禁用防护）', async () => {
  const guard = guardOf()
  const execNoTurn = { name: 'bash', arguments: { command: LOOP_CMD }, agent: { session: { id: 'session-x' } }, turn: null }
  const actions = []
  for (let index = 0; index < 10; index += 1) {
    const decision = await guard.postExecute(execNoTurn, LOOP_RESULT, () => Promise.resolve({ kind: 'accept' }))
    actions.push(decision?.kind === 'block' ? 'block' : 'accept')
  }
  assert.equal(actions[7], 'block', 'turn=null 不应禁用防护')
})

test('wall-clock 预算超时时 postExecute 直接 halt，不等模型收尾', async () => {
  let exceeded = false
  const fakeBudget = {
    exceeded: () => exceeded,
    elapsedMs: () => 46 * 60_000,
  }
  const guard = createLoopGuard({ config: { softLimit: 4, hardLimit: 8, turnBudget: 24 }, budget: fakeBudget })
  // 未超时：正常放行
  const ok = await guard.postExecute(execFor(LOOP_CMD), LOOP_RESULT, () => Promise.resolve({ kind: 'accept' }))
  assert.equal(ok.kind, 'accept')
  // 超时：直接 throw
  exceeded = true
  let halted = null
  try {
    await guard.postExecute(execFor('ls'), LOOP_RESULT, () => Promise.resolve({ kind: 'accept' }))
  } catch (error) {
    halted = error
  }
  assert.ok(halted)
  assert.equal(halted.code, 'CALIPER_LOOP_BUDGET')
  assert.match(halted.message, /wall-clock/)
})