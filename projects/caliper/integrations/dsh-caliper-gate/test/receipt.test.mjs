import assert from 'node:assert/strict'
import test from 'node:test'
import { createReceiptStore } from '../src/receipt.js'

test('签发收据后可按答案哈希取回并保留工作区', () => {
  const store = createReceiptStore({ now: () => 1000 })
  const receipt = store.issue({ sessionId: 's1', workspace: '/repo/a', turn: 2, answer: '结论', status: 'PASS', failures: [] })
  assert.equal(receipt.sessionId, 's1')
  assert.equal(receipt.workspace, '/repo/a')
  assert.equal(receipt.turn, 2)
  assert.equal(store.get('s1', '结论').status, 'PASS')
  assert.equal(store.get('s2', '结论'), null)
})

test('收据过期后不再命中', () => {
  let clock = 1000
  const store = createReceiptStore({ ttlMs: 100, now: () => clock })
  store.issue({ sessionId: 's1', turn: 1, answer: '结论', status: 'PASS', failures: [] })
  clock = 1200
  assert.equal(store.get('s1', '结论'), null)
})

test('收据只绑定正整数回合，0 和负数按未绑定处理', () => {
  const store = createReceiptStore()
  const zero = store.issue({ sessionId: 's1', workspace: '/repo/a', turn: 0, answer: '零', status: 'PASS', failures: [] })
  const negative = store.issue({ sessionId: 's1', workspace: '/repo/a', turn: -1, answer: '负', status: 'PASS', failures: [] })
  assert.equal(zero.turn, null)
  assert.equal(negative.turn, null)
})

test('按会话清理收据', () => {
  const store = createReceiptStore()
  store.issue({ sessionId: 's1', turn: 1, answer: 'a', status: 'PASS', failures: [] })
  store.issue({ sessionId: 's2', turn: 1, answer: 'b', status: 'PASS', failures: [] })
  store.clear('s1')
  assert.equal(store.get('s1', 'a'), null)
  assert.equal(store.get('s2', 'b').status, 'PASS')
})

test('latestForTurn：取本回合最近签发的收据，不看哈希（点名改字根因用）', () => {
  const store = createReceiptStore()
  const first = store.issue({ sessionId: 's1', turn: 2, answer: '成品A', status: 'PASS', failures: [] })
  const second = store.issue({ sessionId: 's1', turn: 2, answer: '成品B', status: 'PASS', failures: [] })
  store.issue({ sessionId: 's1', turn: 3, answer: '下一回合', status: 'PASS', failures: [] })
  store.issue({ sessionId: 's2', turn: 2, answer: '别的会话', status: 'PASS', failures: [] })

  const latest = store.latestForTurn('s1', 2)
  assert.equal(latest.id, second.id)
  assert.notEqual(latest.id, first.id)
  assert.equal(store.latestForTurn('s1', 99), null)
  assert.equal(store.latestForTurn('s9', 2), null)
})
