import assert from 'node:assert/strict'
import test from 'node:test'
import { createTurnBudget } from '../src/budget.js'

function clock(start) {
  let current = start
  return {
    now: () => current,
    advance: (ms) => { current += ms },
  }
}

test('未越预算：exceeded 为假，elapsed 如实', () => {
  const time = clock(1_000)
  const budget = createTurnBudget({ turnBudgetMinutes: 45 }, { now: time.now })
  budget.start('s1', 1)
  time.advance(10 * 60_000)
  assert.equal(budget.exceeded('s1', 1), false)
  assert.equal(budget.elapsedMs('s1', 1), 10 * 60_000)
  assert.equal(budget.budgetMs, 45 * 60_000)
})

test('越预算：exceeded 为真', () => {
  const time = clock(1_000)
  const budget = createTurnBudget({ turnBudgetMinutes: 45 }, { now: time.now })
  budget.start('s1', 1)
  time.advance(45 * 60_000)
  assert.equal(budget.exceeded('s1', 1), false)
  time.advance(1)
  assert.equal(budget.exceeded('s1', 1), true)
})

test('负预算视为关闭', () => {
  const time = clock(1_000)
  const budget = createTurnBudget({ turnBudgetMinutes: -1 }, { now: time.now })
  budget.start('s1', 1)
  time.advance(10 * 60_000)
  assert.equal(budget.exceeded('s1', 1), false)
})

test('未开始计时不判超预算（不误伤第一次调用）', () => {
  const budget = createTurnBudget({ turnBudgetMinutes: 1 })
  assert.equal(budget.exceeded('s-never', 3), false)
  assert.equal(budget.elapsedMs('s-never', 3), 0)
})

test('按 session+turn 隔离，clear 只清本回合', () => {
  const time = clock(1_000)
  const budget = createTurnBudget({ turnBudgetMinutes: 45 }, { now: time.now })
  budget.start('s1', 1)
  budget.start('s1', 2)
  budget.start('s2', 1)
  time.advance(60_000)
  budget.clear('s1', 1)
  assert.equal(budget.elapsedMs('s1', 1), 0)
  assert.equal(budget.elapsedMs('s1', 2), 60_000)
  assert.equal(budget.elapsedMs('s2', 1), 60_000)
})

test('clearSession 清光该会话全部回合', () => {
  const time = clock(1_000)
  const budget = createTurnBudget({ turnBudgetMinutes: 45 }, { now: time.now })
  budget.start('s1', 1)
  budget.start('s1', 2)
  budget.start('s2', 1)
  budget.clearSession('s1')
  assert.equal(budget.elapsedMs('s1', 1), 0)
  assert.equal(budget.elapsedMs('s1', 2), 0)
  assert.equal(budget.elapsedMs('s2', 1), 0)
})

test('clearAll 清光全部会话', () => {
  const time = clock(1_000)
  const budget = createTurnBudget({ turnBudgetMinutes: 45 }, { now: time.now })
  budget.start('s1', 1)
  budget.start('s2', 1)
  time.advance(60_000)
  budget.clearAll()
  assert.equal(budget.elapsedMs('s1', 1), 0)
  assert.equal(budget.elapsedMs('s2', 1), 0)
})

test('budgetMs 为 0 时整体关闭（不停回合）', () => {
  const budget = createTurnBudget({ turnBudgetMinutes: 0 })
  budget.start('s1', 1)
  assert.equal(budget.budgetMs, 0)
  assert.equal(budget.exceeded('s1', 1), false)
})
