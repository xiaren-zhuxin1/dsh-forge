/** 校准运行：真实答复不应误杀，编造数字必须被指出。 */
import { readFileSync } from 'node:fs'

import { turnToolTexts, untracedNumbers } from '../src/tracescan.js'

const file = process.argv[2]
const events = readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
const texts = turnToolTexts({ session: { snapshotEvents: () => events } }, undefined)

const answers = []
for (const e of events) {
  if (e.type !== 'assistant/message') continue
  const txt = (e.data?.message?.content || []).filter((b) => b?.type === 'text').map((b) => b.text).join('')
  if (txt.trim()) answers.push(txt)
}
const answer = answers.at(-1) || ''

let t0 = Date.now()
const real = untracedNumbers(answer, texts)
console.log(`真实答复：未溯源 ${real.length ? real.join(', ') : '无'}（${Date.now() - t0}ms）`)

const fake = `${answer}\n\n另：上证收于 4666.88 点，两市成交 27788 亿元，北向净流出 987.65 亿元。`
t0 = Date.now()
const bad = untracedNumbers(fake, texts)
console.log(`编造数字：未溯源 ${bad.length ? bad.join(', ') : '无'}（${Date.now() - t0}ms）`)