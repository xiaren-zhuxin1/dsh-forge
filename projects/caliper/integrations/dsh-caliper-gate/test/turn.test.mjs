import assert from 'node:assert/strict'
import test from 'node:test'
import { resolveTurn } from '../src/turn.js'

test('优先使用会话投影的回合号', () => {
  const agent = { session: { id: 's1' } }
  const agents = { turnBoundaryOf: () => ({ lastTurn: 3 }) }
  const fallback = new Map([['s1', 1]])
  assert.equal(resolveTurn(agent, agents, fallback), 3)
})

test('投影不可用时回退到事件记录', () => {
  const agent = { session: { id: 's1' } }
  const agents = { turnBoundaryOf: () => { throw new Error('no projection') } }
  const fallback = new Map([['s1', 2]])
  assert.equal(resolveTurn(agent, agents, fallback), 2)
})

test('投影为 0 或缺失时回退，两者都没有则为 null', () => {
  const agent = { session: { id: 's1' } }
  assert.equal(resolveTurn(agent, { turnBoundaryOf: () => ({ lastTurn: 0 }) }, new Map([['s1', 4]])), 4)
  assert.equal(resolveTurn(agent, undefined, new Map()), null)
})
