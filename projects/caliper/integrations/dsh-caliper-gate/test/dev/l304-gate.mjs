/** 桩验证：L304 在 turn-stopping 里真的会拦编造数字。 */
import { readFileSync } from 'node:fs'

import { apply } from '../src/index.js'

const WORKSPACE = 'C:\\Users\\fore\\Documents\\caliper-workspace'
const listeners = {}
const ctx = {
  tools: { register: () => () => {} },
  on: (event, fn) => { listeners[event] = fn; return () => {} },
  effect: (fn) => fn(),
  workingDirectory: { ensure: async (agent) => agent.session.header.cwd },
  systemPrompt: { section: () => {}, getSectionOrder: () => 0 },
  agents: { turnBoundaryOf: () => ({ lastTurn: 1 }) },
  logger: { info: () => {} },
}

apply(ctx, {
  mode: 'enforce',
  activation: 'project',
  repoRoot: 'C:\\Users\\fore\\Documents\\dsh-workspace\\caliper-dsh',
  stateDir: 'caliper',
  projectMarker: 'caliper/enabled',
  answerBinding: 'section',
  trigger: 'financial',
  traceProvenance: 'block',
  maxAttempts: 3,
  repeatLimit: 2,
  components: { answerGate: true, toolGate: true, prompt: true, audit: true },
  tool: { name: 'caliper_check', deferLoading: false, allowOutsideWorkspace: false },
  data: { mode: 'auto', allowPath: false, days: 120 },
})

const gate = listeners['agent/turn-stopping']

// 让 looksFinancial 能命中：marker 至少两个
const toolEvents = [{
  type: 'tool/result',
  data: { turn: 1, message: { content: [{ type: 'text', text: '上证指数 last=3639.59 amt=743141960268.5' }] } },
}]

function agentWith(answer) {
  const steered = []
  return {
    id: 'probe-l304',
    session: {
      id: 'probe-l304',
      header: { cwd: WORKSPACE },
      snapshotEvents: () => toolEvents,
      deriveMessages: () => [
        { role: 'user', content: '今日A股复盘' },
        { role: 'assistant', content: answer },
      ],
    },
    steer: (m) => steered.push(m),
    steered,
  }
}

const cases = [
  ['真实读数', '以下数字未经独立复核，出处见文末。上证指数 3639.59 点，两市成交额 743141960268.5 元，涨跌幅 1.08%。'],
  ['编造数字', '以下数字未经独立复核，出处见文末。上证指数 4666.88 点，两市成交额 27788 亿元，涨跌幅 2.15%。'],
]

for (const [label, answer] of cases) {
  const agent = agentWith(answer)
  let code = ''
  try {
    await gate({ agent, turn: 9, signal: AbortSignal.timeout(20_000) })
  } catch (error) {
    code = String(error?.code ?? error?.message ?? '').slice(0, 40)
  }
  console.log(`${label}: steer=${agent.steered.length} throw=${code || '无'}`)
}

const audit = readFileSync(`${WORKSPACE}\\caliper\\dsh-audit.jsonl`, 'utf8').trim().split('\n').slice(-2)
console.log('\n审计：')
for (const line of audit) {
  const j = JSON.parse(line)
  console.log(` ${j.status} turn=${j.turn} rule=${j.failures?.[0]?.rule_id ?? ''} ${j.failures?.[0]?.actual ?? ''}`)
}