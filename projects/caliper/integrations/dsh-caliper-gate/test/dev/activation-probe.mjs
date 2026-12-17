/** 验证 0.19.1 的工具侧按工作区激活：无标记的工作区应返回 NOT_ACTIVE。 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { apply } from '../../src/index.js'

const listeners = {}
const registered = []
const ctx = {
  tools: { register: (definition) => { registered.push(definition); return () => {} } },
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

const tool = registered.find((d) => d.name === 'caliper_check')
if (!tool) {
  console.log('工具未注册')
  process.exit(1)
}

const verdict = {
  schema_version: '1.0',
  asof: '2026-12-09',
  direction: 'neutral',
  confidence: 0.5,
  horizon: '5个交易日',
  summary: '工作区激活探测',
  claims: [
    {
      statement: '收盘价 10.32 高于 10.0',
      assertion: {
        op: 'gt',
        lhs: { fn: 'last', field: 'close', window: null, denominator: null, asof: null },
        rhs: 10.0,
        rhs_high: null,
        unit: 'CNY',
      },
      evidence: [{ kind: 'numeric', source: 'tdx', field: 'close', asof: '2026-12-09', value: 10.32 }],
      supports: 'direction',
      rule_id: 'ma_trend_v1',
    },
  ],
  invalidation: '若收盘价跌破 10.0 元则本判断失效',
  data_gaps: [],
  methodology: ['ma_trend_v1'],
}

// 工作区用临时目录造，避免写死某台机器的绝对路径（上一版写死 Windows 路径，
// 在 Linux 上两个工作区都不存在，探针把「目录不存在」误报成 NOT_ACTIVE）。
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'caliper-probe-'))
const plainWorkspace = path.join(root, 'dsh-workspace')
const markedWorkspace = path.join(root, 'caliper-workspace')
fs.mkdirSync(plainWorkspace, { recursive: true })
fs.mkdirSync(path.join(markedWorkspace, 'caliper'), { recursive: true })
fs.writeFileSync(path.join(markedWorkspace, 'caliper', 'enabled'), '')

for (const cwd of [plainWorkspace, markedWorkspace]) {
  const label = path.basename(cwd)
  try {
    const value = await tool.execute(
      { verdict, symbol: '600000', asof: '2026-12-09', answer: '探测' },
      { agent: { id: 'probe', session: { id: 'probe', header: { cwd } } }, signal: AbortSignal.timeout(60_000) },
    )
    console.log(`${label}: ${value.status}`)
  } catch (error) {
    console.log(`${label}: 抛出 ${error?.code ?? error?.message}`)
  }
}