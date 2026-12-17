/** 校准：拿真实会话的答复与工具返回，看 L304 会不会误杀。 */
import { readFileSync } from 'node:fs'

import { turnToolTexts, untracedNumbers } from '../src/tracescan.js'

const file = process.argv[2]
if (!file) {
  console.error('用法: node calibrate.mjs <session.jsonl>')
  process.exit(1)
}

const events = readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l))

// 造一个只给 turnToolTexts 用的假 agent
const agent = { session: { snapshotEvents: () => events } }

let turn = 0
for (const e of events) if (e.type === 'turn/start') turn = e.data?.turn ?? turn

const texts = turnToolTexts(agent, turn)
const answers = []
for (const e of events) {
  if (e.type !== 'assistant/message') continue
  if (e.data?.turn !== turn) continue
  const txt = (e.data?.message?.content || [])
    .filter((b) => b?.type === 'text')
    .map((b) => b.text)
    .join('')
  if (txt.trim()) answers.push(txt)
}
const answer = answers.at(-1) || ''
const misses = untracedNumbers(answer, texts)

console.log(`会话 ${file.split('\\').pop()}  turn=${turn}`)
console.log(`答复 ${answer.length} 字，工具返回 ${texts.length} 条（${texts.join('').length} 字符）`)
console.log(`查不到出处的大数字：${misses.length ? misses.join(', ') : '无'}`)