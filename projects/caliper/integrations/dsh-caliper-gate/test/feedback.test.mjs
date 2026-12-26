import assert from 'node:assert/strict'
import test from 'node:test'
import { formatComposed, formatFailures, formatSteer, formatToolBlock } from '../src/feedback.js'

const failures = [
  {
    rule_id: 'F101',
    claim_idx: 0,
    field: 'evidence[0].value',
    hint: '数值与原始表不一致',
    expected: '10.5',
    actual: '11.2',
  },
  {
    rule_id: 'F106',
    claim_idx: 1,
    field: 'horizon',
    hint: '缺少数据包',
  },
]

test('格式化失败项包含规则、位置与提示', () => {
  const text = formatFailures(failures)
  assert.match(text, /F101 claim\[0\]\.evidence\[0\]\.value/)
  assert.match(text, /期望 10.5/)
  assert.match(text, /实际 11.2/)
})

test('失败项过多时截断并标注剩余数量', () => {
  const many = Array.from({ length: 12 }, (_, index) => ({ rule_id: `R${index}`, hint: 'x' }))
  const text = formatFailures(many, 5)
  assert.match(text, /另有 7 项/)
})

test('工具阻断文案区分观察模式', () => {
  const blocked = formatToolBlock({ status: 'REFUSED', failures, attempt: 1, maxAttempts: 3 })
  const observed = formatToolBlock({ status: 'REFUSED', failures, attempt: 1, maxAttempts: 3, observe: true })
  assert.match(blocked, /校验未通过/)
  assert.match(blocked, /重新调用 caliper_check/)
  assert.match(observed, /观察模式/)
  assert.doesNotMatch(observed, /重新调用 caliper_check/)
})

test('返修文案带答案哈希与重试次数', () => {
  const text = formatSteer({
    reason: '没有收据',
    failures,
    attempt: 2,
    maxAttempts: 3,
    answerHash: 'abc',
    hasHandoff: false,
  })
  assert.match(text, /第 2\/3 次/)
  assert.match(text, /abc/)
  assert.match(text, /caliper_check/)
  assert.match(text, /symbol \+ asof/)
  assert.doesNotMatch(text, /data_path/)
})

test('返修文案按数据模式给出可用路径', () => {
  const pathMode = formatSteer({
    reason: '没有收据',
    failures,
    attempt: 1,
    maxAttempts: 3,
    answerHash: 'abc',
    hasHandoff: false,
    dataMode: 'path',
  })
  assert.match(pathMode, /data_path/)
  assert.doesNotMatch(pathMode, /symbol \+ asof/)

  const allowedPath = formatSteer({
    reason: '没有收据',
    failures,
    attempt: 1,
    maxAttempts: 3,
    answerHash: 'abc',
    hasHandoff: false,
    allowDataPath: true,
  })
  assert.match(allowedPath, /data_path/)
})

test('自定义工具名贯穿阻断与返修文案', () => {
  const blocked = formatToolBlock({
    status: 'REFUSED',
    failures,
    attempt: 1,
    maxAttempts: 3,
    toolName: 'finance_gate',
  })
  const steer = formatSteer({
    reason: '没有收据',
    failures,
    attempt: 1,
    maxAttempts: 3,
    answerHash: 'abc',
    hasHandoff: false,
    toolName: 'finance_gate',
  })
  assert.match(blocked, /finance_gate/)
  assert.match(steer, /finance_gate/)
  assert.doesNotMatch(blocked, /caliper_check/)
})

test('失败项值为 0 时仍展示期望与实际', () => {
  const text = formatFailures([{
    rule_id: 'F101',
    claim_idx: 0,
    field: 'value',
    hint: '不一致',
    expected: 0,
    actual: 123,
  }])
  assert.match(text, /期望 0/)
  assert.match(text, /实际 123/)
})

test('不可校验域的返修文案指向直接回答与披露，而不是 verdict', () => {
  const text = formatSteer({
    reason: '没有披露',
    failures: [{ rule_id: 'L302', hint: '披露' }],
    attempt: 1,
    maxAttempts: 3,
    answerHash: 'abc',
    hasHandoff: false,
    openDomain: true,
  })
  assert.match(text, /直接回答/)
  assert.match(text, /未经独立复核/)
  assert.doesNotMatch(text, /verdict\.json/)
})

test('降级指令给出最后一次机会与降级形态', () => {
  const text = formatSteer({
    reason: '没有收据',
    failures,
    attempt: 2,
    maxAttempts: 3,
    answerHash: 'abc',
    hasHandoff: false,
    repeat: 2,
    downgrade: true,
  })
  assert.match(text, /最后一次机会/)
  assert.match(text, /降级答复/)
  assert.match(text, /以下未经校验/)
  assert.match(text, /终止本回合/)
})

test('section 模式的工具阻断文案要求逐字嵌入而不是整文替换', () => {
  const text = formatToolBlock({
    status: 'ANSWER_MISMATCH',
    failures: [{ rule_id: 'A002', hint: '缺块' }],
    attempt: 1,
    maxAttempts: 3,
    canonicalAnswer: 'canonical block',
    sectionMode: true,
  })
  assert.match(text, /逐字嵌入/)
  assert.match(text, /块附末尾/)
  assert.doesNotMatch(text, /全文原样作为最终答复/)
})

test('COMPOSED 文案明说：bash/编辑器处理文本会导致收据失配硬停（session-e9670ee3）', () => {
  const text = formatComposed({
    receipt_id: 'fb945722-1111-2222-3333-444444444444',
    canonical_answer: '正文。\n\n---\n\n> **📎 Caliper 校验附注（PASS）**',
  })
  assert.match(text, /fb945722/)
  assert.match(text, /bash/)
  assert.match(text, /硬停/)
})
