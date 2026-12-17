/**
 * 复盘类答复的披露要求（L303）。
 *
 * 实测 session-f11e639c：用户只说「今日大盘复盘」，模型回了一份纯数字罗列、
 * 不给方向的答复，旧逻辑记 DOMAIN_OPEN 直接放行 —— 时钟读数与成交额被读者
 * 当成已校验事实。这里守住：只报数字也要明说没复算。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { needsMarketDisclosure } from '../src/answer.js'
import { DISCLOSURE } from '../src/deliverables.js'

test('未披露的市场复盘被要求披露', () => {
  const answer = '今日大盘复盘：上证 3618.69，深成 10701.06，两市成交 2.04 万亿。'
  assert.equal(needsMarketDisclosure(answer, DISCLOSURE), true)
})

test('写了「未经独立复核」就放行', () => {
  const answer = '以下数字未经独立复核。今日大盘复盘：上证 3618.69，成交 2.04 万亿。'
  assert.equal(needsMarketDisclosure(answer, DISCLOSURE), false)
})

test('没有数字的答复不要求披露', () => {
  assert.equal(needsMarketDisclosure('今日大盘复盘：指数走弱。', DISCLOSURE), false)
})

test('记忆语境里的数字不当成市场读数', () => {
  assert.equal(needsMarketDisclosure('上次说的 5302 亿我还记得。', DISCLOSURE), false)
})

test('非金融文本不触发', () => {
  assert.equal(needsMarketDisclosure('今天天气 25 度，适合出门。', DISCLOSURE), false)
})