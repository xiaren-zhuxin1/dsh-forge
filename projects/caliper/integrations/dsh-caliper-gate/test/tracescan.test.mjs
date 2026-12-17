/**
 * L304 数字溯源：答复里的数字必须能在本会话的工具返回里找到。
 *
 * 校准自两条真实复盘（session-447ad8eb / session-827709e1）：真实答复零误杀，
 * 编造的大数会被指出。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { numbersWithScale, proseOf, turnToolTexts, untracedNumbers } from '../src/tracescan.js'

const CORPUS = [
  '上证指数 last=3639.59 chg%=1.08 amt=743141960268.5',
  '深证成指 last=10768.18 chg%=1.59 amt=814598757759.0',
  '两市成交额 15577 亿元，较上日放大 24%',
]

test('真实读数不误杀', () => {
  const answer = '上证 3639.59 点，深成 10768.18 点；两市成交 743141960268.5 元。'
  assert.deepEqual(untracedNumbers(answer, CORPUS), [])
})

test('和的推导不算编造', () => {
  const answer = '两市成交 15577 亿元。'
  assert.deepEqual(untracedNumbers(answer, CORPUS), [])
})

test('编造的大数会被指出', () => {
  const answer = '上证收于 4666.88 点，两市成交 27788 亿元。'
  const miss = untracedNumbers(answer, CORPUS)
  assert.ok(miss.includes('4666.88'), miss.join(','))
  assert.ok(miss.some((m) => m.startsWith('27788')), miss.join(','))
})

test('整百关口属于判断，不拦', () => {
  assert.deepEqual(untracedNumbers('支撑位看 3300 点，压力 3600 点。', CORPUS), [])
})

test('小数字不参与拦截', () => {
  assert.deepEqual(untracedNumbers('涨 1.08%，跌停 77 家。', CORPUS), [])
})

test('proseOf 去掉日期与字段名', () => {
  const prose = proseOf('2026-12-08 收盘 ma20=3618.69 index_ma60=4198.55')
  assert.ok(!prose.includes('2026-12-08'), prose)
  assert.ok(!prose.includes('ma20'), prose)
})

test('带单位换算：2.04 万亿与 20400 亿等价', () => {
  const nums = numbersWithScale('2.04 万亿')
  assert.equal(nums[0].value, 2.04e12)
})

test('turnToolTexts 汇总整个会话的工具返回', () => {
  const events = [
    { type: 'tool/result', data: { turn: 1, message: { content: [{ type: 'text', text: 'A=1.2345' }] } } },
    { type: 'tool/result', data: { turn: 2, message: { content: [{ type: 'text', text: 'B=6.7890' }] } } },
  ]
  const texts = turnToolTexts({ session: { snapshotEvents: () => events } }, undefined)
  assert.equal(texts.length, 2)
  assert.ok(texts.join('').includes('1.2345'))
})