import assert from 'node:assert/strict'
import test from 'node:test'
import { hasStockDirection } from '../src/answer.js'
import { NEGATIVE, POSITIVE } from './fixtures/directional-samples.mjs'

test('CR-D01 正例：口语化买入建议必须判为方向结论', () => {
  const missed = POSITIVE.filter(text => !hasStockDirection(text))
  assert.deepEqual(missed, [], `漏判 ${missed.length}/${POSITIVE.length}：\n${missed.join('\n---\n')}`)
})

test('CR-D01 反例：劝退句/资金流/非金融/纯事实不得误杀', () => {
  const falsePositives = NEGATIVE.filter(text => hasStockDirection(text))
  assert.deepEqual(falsePositives, [], `误杀 ${falsePositives.length}/${NEGATIVE.length}：\n${falsePositives.join('\n---\n')}`)
})

test('CR-D01 出事原句必须命中（session-0062dbca turn 3）', () => {
  const sentence = '先说结论：**长白山行**——能参与，但要按「回踩低吸的强势股」做，不是按连板妖股做。'
  assert.equal(hasStockDirection(`长白山 603099。${sentence}`), true)
})
