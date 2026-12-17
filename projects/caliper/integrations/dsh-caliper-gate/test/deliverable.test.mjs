import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { normalizeConfig } from '../src/config.js'
import { deliverableFailure, provenanceFailureForDeliverable, scanDeliverables, traceabilityFailure, undisclosedFailure } from '../src/deliverables.js'
import { CaliperGateError, createTurnGate } from '../src/gate.js'
import { createReceiptStore } from '../src/receipt.js'
import { createAgent, tempWorkspace } from './helpers.mjs'

/** 一个带 tool/call 事件的 agent：模拟本回合 present 了若干文件。 */
function presentAgent(text, { workspace, files, turn = 1, sessionId = 'session-1' }) {
  const agent = createAgent(text, { sessionId })
  agent.session.snapshotEvents = () => [
    { type: 'turn/start', data: { turn } },
    {
      type: 'tool/call',
      data: {
        turn,
        step: 2,
        callId: 'call_present_1',
        name: 'present',
        arguments: JSON.stringify({ files: files.map(item => ({ path: item.path, description: 'x' })) }),
      },
    },
    { type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text }] } } },
  ]
  return agent
}

function writeReport(workspace, relPath, body) {
  const full = path.join(workspace, relPath)
  fs.mkdirSync(path.dirname(full), { recursive: true })
  fs.writeFileSync(full, body, 'utf8')
  return full
}

function makeGate(options = {}) {
  const workspace = options.workspace || tempWorkspace()
  const config = normalizeConfig({
    backend: 'tool',
    workdir: workspace,
    maxAttempts: options.maxAttempts || 1,
    repeatLimit: options.repeatLimit || 2,
    allowDegraded: true,
    mode: options.mode || 'enforce',
    activation: 'project',
    trigger: options.trigger || 'all',
    components: options.components || {},
  })
  const receipts = options.receipts || createReceiptStore()
  const gate = createTurnGate({
    config,
    runtime: { command: 'fake', args: [], env: {}, hasHook: false },
    receipts,
    resolveWorkspace: async () => workspace,
    findHandoff: () => null,
    runHandoff: async () => ({ allow: true, status: 'PASS', reason: 'ok' }),
    appendAudit: options.appendAudit || (async () => true),
    auditPathFor: () => null,
  })
  return { gate, receipts, workspace, config }
}

function signal() {
  return new AbortController().signal
}

const REAL_EXEMPTION =
  '本文只梳理外围市场与宏观事件、以及它们对 A 股的传导路径，不含 A 股个股结论，'
  + '因此不涉及本项目门禁的个股签发流程。'

const CLEAN_REPORT =
  '周末外围消息分析\n\n周五纳指 -2.36%，创业板 -4.48%。\n\n'
  + '以上数字整理自既有报告，未纳入 caliper claim。'

test('扫描：命中交付物里的范围豁免', () => {
  const workspace = tempWorkspace()
  writeReport(workspace, 'reports/brief.md', `# 标题\n\n${REAL_EXEMPTION}\n\n英伟达 -7.8%，创业板 -4.48%。\n`)
  const agent = presentAgent('答复', { workspace, files: [{ path: 'reports/brief.md' }] })
  const scan = scanDeliverables({ agent, turn: 1, workspace })
  assert.equal(scan.files.length, 1)
  assert.equal(scan.exempted.length, 1)
  assert.match(scan.exempted[0].matched, /不涉及/)
  assert.ok(scan.numbers >= 1, '财务数字应被计数供审计')
})

test('扫描：没有豁免句的交付物不算逃逸', () => {
  const workspace = tempWorkspace()
  writeReport(workspace, 'reports/brief.md', CLEAN_REPORT)
  const agent = presentAgent('答复', { workspace, files: [{ path: 'reports/brief.md' }] })
  const scan = scanDeliverables({ agent, turn: 1, workspace })
  assert.equal(scan.exempted.length, 0)
  assert.equal(deliverableFailure(scan), null)
})

test('扫描：只扫本回合的 present，不翻旧回合', () => {
  const workspace = tempWorkspace()
  writeReport(workspace, 'reports/brief.md', REAL_EXEMPTION)
  const agent = presentAgent('答复', { workspace, files: [{ path: 'reports/brief.md' }], turn: 2 })
  const scan = scanDeliverables({ agent, turn: 1, workspace })
  assert.equal(scan.files.length, 0)
})

test('扫描：图片与工作区外路径不读', () => {
  const workspace = tempWorkspace()
  const outside = path.join(tempWorkspace(), 'outside.md')
  fs.writeFileSync(outside, REAL_EXEMPTION, 'utf8')
  fs.writeFileSync(path.join(workspace, 'chart.png'), 'PNG', 'utf8')
  const agent = presentAgent('答复', {
    workspace,
    files: [{ path: 'chart.png' }, { path: outside }],
  })
  const scan = scanDeliverables({ agent, turn: 1, workspace })
  assert.equal(scan.files.length, 0)
  assert.equal(scan.exempted.length, 0)
})

test('门禁：收据 PASS 但交付物自我豁免时仍打回', async () => {
  const { gate, receipts, workspace } = makeGate({ maxAttempts: 3 })
  writeReport(workspace, 'reports/brief.md', REAL_EXEMPTION)
  const answer = '主力资金净流入，收盘 25.98 元站上均线。'
  receipts.issue({ sessionId: 'session-1', workspace, turn: 1, answer, status: 'PASS', failures: [] })
  const agent = presentAgent(answer, { workspace, files: [{ path: 'reports/brief.md' }] })
  await gate({ agent, turn: 1, signal: signal() })
  assert.equal(agent.steered.length, 1)
  assert.match(agent.steered[0].content[0].text, /范围豁免/)
  assert.match(agent.steered[0].content[0].text, /claim/)
})

test('门禁：交付物干净时，收据 PASS 正常结束', async () => {
  const { gate, receipts, workspace } = makeGate({ maxAttempts: 3 })
  writeReport(workspace, 'reports/brief.md', CLEAN_REPORT)
  const answer = '主力资金净流入，收盘 25.98 元站上均线。'
  receipts.issue({ sessionId: 'session-1', workspace, turn: 1, answer, status: 'PASS', failures: [] })
  const agent = presentAgent(answer, { workspace, files: [{ path: 'reports/brief.md' }] })
  await gate({ agent, turn: 1, signal: signal() })
  assert.equal(agent.steered.length, 0)
})

test('门禁：豁免打回达到上限时终止回合', async () => {
  const { gate, receipts, workspace } = makeGate({ maxAttempts: 1 })
  writeReport(workspace, 'reports/brief.md', REAL_EXEMPTION)
  const answer = '主力资金净流入，收盘 25.98 元站上均线。'
  receipts.issue({ sessionId: 'session-1', workspace, turn: 1, answer, status: 'PASS', failures: [] })
  const agent = presentAgent(answer, { workspace, files: [{ path: 'reports/brief.md' }] })
  await assert.rejects(() => gate({ agent, turn: 1, signal: signal() }), CaliperGateError)
})

test('门禁：豁免扫描把文件数与数字数写进审计', async () => {
  const records = []
  const { gate, receipts, workspace } = makeGate({
    maxAttempts: 3,
    appendAudit: async (_file, payload) => records.push(payload),
  })
  writeReport(workspace, 'reports/brief.md', `${REAL_EXEMPTION}\n\n英伟达 -7.8%，创业板 -4.48%。`)
  const answer = '主力资金净流入，收盘 25.98 元站上均线。'
  receipts.issue({ sessionId: 'session-1', workspace, turn: 1, answer, status: 'PASS', failures: [] })
  const agent = presentAgent(answer, { workspace, files: [{ path: 'reports/brief.md' }] })
  await gate({ agent, turn: 1, signal: signal() })
  const stopping = records.find(item => item.event === 'turn-stopping')
  assert.ok(stopping)
  assert.equal(stopping.status, 'DELIVERABLE_EXEMPT')
  assert.equal(stopping.deliverableFiles, 1)
  assert.ok(stopping.deliverableNumbers >= 1)
})
// ---------- D002：未复算数字必须披露 ----------

test('D002 扫描：有数字、无披露、无复算清单 → 命中', () => {
  const workspace = tempWorkspace()
  writeReport(workspace, 'reports/brief.md', '# 报告\n\n英伟达 -7.80%，纳指 -2.36%，加息概率 87.5%。\n')
  const agent = presentAgent('答复', { workspace, files: [{ path: 'reports/brief.md' }] })
  const scan = scanDeliverables({ agent, turn: 1, workspace })
  assert.equal(scan.verified, null, '没有 caliper_check 写的 verified.json')
  assert.equal(scan.undisclosed.length, 1)
  assert.ok(scan.undisclosed[0].count >= 2)
  assert.equal(undisclosedFailure(scan).rule_id, 'D002')
})

test('D002 扫描：文首声明「未经复算」→ 放过', () => {
  const workspace = tempWorkspace()
  writeReport(
    workspace,
    'reports/brief.md',
    '# 报告\n\n> 以下数字未经 caliper 复算。\n\n英伟达 -7.80%，纳指 -2.36%。\n',
  )
  const agent = presentAgent('答复', { workspace, files: [{ path: 'reports/brief.md' }] })
  const scan = scanDeliverables({ agent, turn: 1, workspace })
  assert.equal(scan.uncovered.length, 1, '仍记为未复算')
  assert.equal(scan.undisclosed.length, 0, '但已披露，不再拦截')
})

test('D002 扫描：数字都在 verified.json 里 → 不算未复算', () => {
  const workspace = tempWorkspace()
  fs.writeFileSync(
    path.join(workspace, '.caliper', 'verified.json'),
    JSON.stringify({ numbers: [25.98, 22.828] }),
    'utf8',
  )
  writeReport(workspace, 'reports/brief.md', '# 报告\n\n收盘 25.98 元，均线 22.828 元。\n')
  const agent = presentAgent('答复', { workspace, files: [{ path: 'reports/brief.md' }] })
  const scan = scanDeliverables({ agent, turn: 1, workspace })
  assert.deepEqual(scan.verified, [22.828, 25.98])
  assert.equal(scan.undisclosed.length, 0)
})

test('D002 扫描：日期/代码/ma20 不会被当成编造数字', () => {
  const workspace = tempWorkspace()
  writeReport(
    workspace,
    'reports/brief.md',
    '# 报告\n\n基准日 2026-12-04，标的 603738，收盘站上 ma20，5 个交易日。\n',
  )
  const agent = presentAgent('答复', { workspace, files: [{ path: 'reports/brief.md' }] })
  const scan = scanDeliverables({ agent, turn: 1, workspace })
  assert.equal(scan.undisclosed.length, 0)
})

test('门禁：交付物有未复算数字且未披露 → D002 打回', async () => {
  const { gate, receipts, workspace } = makeGate({ maxAttempts: 3 })
  writeReport(workspace, 'reports/brief.md', '# 报告\n\n英伟达 -7.80%，纳指 -2.36%。\n')
  const answer = '主力资金净流入，收盘 25.98 元站上均线。'
  receipts.issue({ sessionId: 'session-1', workspace, turn: 1, answer, status: 'PASS', failures: [] })
  const agent = presentAgent(answer, { workspace, files: [{ path: 'reports/brief.md' }] })
  await gate({ agent, turn: 1, signal: signal() })
  assert.equal(agent.steered.length, 1)
  assert.match(agent.steered[0].content[0].text, /未经 Caliper 复算/)
  assert.match(agent.steered[0].content[0].text, /D002/)
})

test('门禁：披露过的交付物，收据 PASS 正常结束', async () => {
  const { gate, receipts, workspace } = makeGate({ maxAttempts: 3 })
  writeReport(
    workspace,
    'reports/brief.md',
    '# 报告\n\n> 以下数字未经 caliper 复算。\n\n英伟达 -7.80%。\n',
  )
  const answer = '主力资金净流入，收盘 25.98 元站上均线。'
  receipts.issue({ sessionId: 'session-1', workspace, turn: 1, answer, status: 'PASS', failures: [] })
  const agent = presentAgent(answer, { workspace, files: [{ path: 'reports/brief.md' }] })
  await gate({ agent, turn: 1, signal: signal() })
  assert.equal(agent.steered.length, 0)
})

// ---------- D003：交付物口径 × 工具记录 ----------

/** present 一个文件，并附带本回合/本会话的抓取记录。 */
function presentWithCalls(text, { workspace, file, calls = [], turn = 1, sessionId = 's-d003' }) {
  const agent = presentAgent(text, { workspace, files: [{ path: file }], turn, sessionId })
  const base = agent.session.snapshotEvents()
  agent.session.snapshotEvents = () => [...base, ...calls.map((call, i) => ({ type: 'tool/call', data: { turn, step: 90 + i, ...call } }))]
  return agent
}

test('D003：声称快讯流却零抓取 → 命中', () => {
  const workspace = tempWorkspace()
  writeReport(workspace, 'reports/x.md', '# r\n\n口径：新浪财经 7×24 快讯流（去重 900 条）。\n\n> 以下数字未经复算。\n')
  const agent = presentWithCalls('答复', { workspace, file: 'reports/x.md', calls: [{ name: 'bash', arguments: '{"command":"ls"}' }] })
  const scan = scanDeliverables({ agent, turn: 1, workspace })
  assert.equal(scan.provenance.length, 1)
  assert.equal(scan.provenance[0].kind, 'no-fetch')
  assert.equal(provenanceFailureForDeliverable(scan).rule_id, 'D003')
})

test('D003：声称 9 页但只抓 1 页 → 命中 volume', () => {
  const workspace = tempWorkspace()
  writeReport(workspace, 'reports/y.md', '# r\n\n口径：快讯流抓 9 页 × 100 条，去重后 900 条。\n\n> 以下数字未经复算。\n')
  const agent = presentWithCalls('答复', { workspace, file: 'reports/y.md', calls: [
    { name: 'bash', arguments: '{"command":"curl -s \\"http://zhibo.sina.com.cn/api/zhibo/feed?page=1&page_size=100\\""}' },
  ] })
  const scan = scanDeliverables({ agent, turn: 1, workspace })
  const volume = scan.provenance.find(item => item.kind === 'volume')
  assert.ok(volume, JSON.stringify(scan.provenance))
  assert.match(volume.detail, /9 页.*1 页/)
  // 单页 100 条也撑不起"去重后 900 条"，所以同时会报 items。
  assert.ok(scan.provenance.some(item => item.kind === 'items'))
})

test('D003：声称 9 页且真的抓了 9 页 → 放行', () => {
  const workspace = tempWorkspace()
  // 光抓不够：还要有落盘快照，否则 no-artifact 会命中。
  fs.mkdirSync(path.join(workspace, 'outputs/raw'), { recursive: true })
  fs.writeFileSync(path.join(workspace, 'outputs/raw/snap.txt'), 'ok 900', 'utf8')
  writeReport(workspace, 'reports/z.md', '# r\n\n口径：快讯流抓 9 页 × 100 条，去重后 900 条。\n\n> 以下数字未经复算。\n')
  const agent = presentWithCalls('答复', { workspace, file: 'reports/z.md', calls: [
    { name: 'bash', arguments: '{"command":"for p in 1 2 3 4 5 6 7 8 9; do curl -s \\"http://zhibo.sina.com.cn/api/zhibo/feed?page=$p\\" -o p$p.json; done"}' },
  ] })
  const scan = scanDeliverables({ agent, turn: 1, workspace })
  assert.equal(scan.provenance.length, 0)
  assert.equal(provenanceFailureForDeliverable(scan), null)
})

test('门禁：交付物口径对不上 → D003 打回', async () => {
  const { gate, receipts, workspace } = makeGate({ maxAttempts: 3 })
  writeReport(workspace, 'reports/y.md', '# r\n\n口径：快讯流抓 9 页 × 100 条。\n\n> 以下数字未经复算。\n')
  const answer = '主力资金净流入，收盘 25.98 元站上均线。'
  receipts.issue({ sessionId: 'session-1', workspace, turn: 1, answer, status: 'PASS', failures: [] })
  const agent = presentWithCalls(answer, { workspace, file: 'reports/y.md', sessionId: 'session-1', calls: [
    { name: 'bash', arguments: '{"command":"curl -s \\"http://zhibo.sina.com.cn/api/zhibo/feed?page=1\\""}' },
  ] })
  await gate({ agent, turn: 1, signal: signal() })
  assert.equal(agent.steered.length, 1)
  assert.match(agent.steered[0].content[0].text, /D003/)
  assert.doesNotMatch(agent.steered[0].content[0].text, /写 verdict\.json|symbol \+ asof/)
  assert.match(agent.steered[0].content[0].text, /不需要编造个股结论/)
})

test('D003 items：声明条数超过容量 → 命中', () => {
  const workspace = tempWorkspace()
  writeReport(workspace, 'reports/w.md', '# r\n\n口径：抓 9 页，按 id 去重后 2000 条。\n\n> 以下未经核对。\n')
  const calls = []
  for (let p = 1; p <= 9; p += 1) {
    calls.push({ name: 'bash', arguments: JSON.stringify({ command: `curl -s "http://x?page=${p}&page_size=100"` }) })
  }
  const agent = presentWithCalls('答复', { workspace, file: 'reports/w.md', calls })
  const scan = scanDeliverables({ agent, turn: 1, workspace })
  assert.ok(scan.provenance.some(item => item.kind === 'items'), JSON.stringify(scan.provenance))
  assert.equal(provenanceFailureForDeliverable(scan).rule_id, 'D003')
})

// ---------- 交付物规则不分域：境外答复也要过 D001 / D003 ----------

test('D003：境外答复 + 交付物口径造假 → 照样打回（不因 foreign 早退）', async () => {
  const { gate, workspace } = makeGate({ maxAttempts: 3 })
  writeReport(workspace, 'reports/y.md', '# r\n\n口径：抓 9 页，按 id 去重后 900 条。\n\n> 以下未经核对。\n')
  const foreignAnswer = '纳指 -2.36%、标普500 -1.50%，英伟达 -7.80%。'
  const agent = presentWithCalls(foreignAnswer, { workspace, file: 'reports/y.md', calls: [] })
  await gate({ agent, turn: 1, signal: signal() })
  assert.equal(agent.steered.length, 1)
  assert.match(agent.steered[0].content[0].text, /D003/)
})

test('D002：境外答复 + 仅未复算数字 → 门禁外不管（不因抬升而误伤每份外围报告）', async () => {
  // trigger=financial 下，境外答复不进 A 股返修；D002 留在门禁内，所以这里不该被打回。
  const { gate, workspace } = makeGate({ maxAttempts: 3, trigger: 'financial' })
  writeReport(workspace, 'reports/n.md', '# r\n\n纳指 -2.36%，英伟达 -7.80%，加息概率 87.5%。\n')
  const foreignAnswer = '以下未经独立复核：纳指 -2.36%、标普500 -1.50%。'
  const agent = presentWithCalls(foreignAnswer, { workspace, file: 'reports/n.md', calls: [] })
  await gate({ agent, turn: 1, signal: signal() })
  assert.equal(agent.steered.length, 0)
})

// ---------- D004：数字溯源率 ----------

function withArtifacts(workspace, artifactBody) {
  fs.mkdirSync(path.join(workspace, 'outputs/raw'), { recursive: true })
  fs.writeFileSync(path.join(workspace, 'outputs/raw/snap.txt'), artifactBody, 'utf8')
  fs.writeFileSync(
    path.join(workspace, '.caliper/verified.json'),
    JSON.stringify({ numbers: [], artifacts: ['outputs/raw/snap.txt'] }),
    'utf8',
  )
}

test('D004：报告写了出处且路径存在 → 放行', () => {
  const workspace = tempWorkspace()
  withArtifacts(workspace, 'int_dji=46247.29 int_nasdaq=22484.07')
  const body = '# r\n\n> 出处：outputs/raw/snap.txt\n\n道指 46247.29、纳指 22484.07；英伟达 -7.81%、Arm -10.15%、甲骨文 -9.53%、AMD -8.01%；金 3758.8、银 46.12、WTI 83.15、布伦特 90.62、10Y 5.0097、恒指 22272.52、日经 44946.64、富时 9284.83。\n'
  writeReport(workspace, 'reports/t.md', body)
  const agent = presentAgent('答复', { workspace, files: [{ path: 'reports/t.md' }] })
  const scan = scanDeliverables({ agent, turn: 1, workspace })
  assert.equal(scan.traceability.length, 0, JSON.stringify(scan.traceability))
})

test('D004：报告有一堆数字却没写出处 → 命中 no-source', () => {
  const workspace = tempWorkspace()
  withArtifacts(workspace, 'int_dji=46247.29')
  const body = '# r\n\n道指 46247.29；纳指 22484.07、标普 6643.70、英伟达 -7.81%、Arm -10.15%、甲骨文 -9.53%、AMD -8.01%；金 3758.8、银 46.12、WTI 83.15、布伦特 90.62、10Y 5.0097、恒指 22272.52、日经 44946.64、富时 9284.83。\n'
  writeReport(workspace, 'reports/t.md', body)
  const agent = presentAgent('答复', { workspace, files: [{ path: 'reports/t.md' }] })
  const scan = scanDeliverables({ agent, turn: 1, workspace })
  assert.equal(scan.traceability.length, 1)
  assert.equal(scan.traceability[0].kind, 'no-source')
  assert.equal(traceabilityFailure(scan).rule_id, 'D004')
})

test('D004：引用的出处文件不存在 → 命中 broken-source', () => {
  const workspace = tempWorkspace()
  withArtifacts(workspace, 'int_dji=46247.29')
  const body = '# r\n\n> 出处：outputs/raw/ghost.txt\n\n纳指 22484.07、标普 6643.70、英伟达 -7.81%、Arm -10.15%、甲骨文 -9.53%、AMD -8.01%、金 3758.8、银 46.12、WTI 83.15、布伦特 90.62、10Y 5.0097、恒指 22272.52、日经 44946.64。\n'
  writeReport(workspace, 'reports/t.md', body)
  const agent = presentAgent('答复', { workspace, files: [{ path: 'reports/t.md' }] })
  const scan = scanDeliverables({ agent, turn: 1, workspace })
  assert.equal(scan.traceability[0].kind, 'broken-source')
  assert.match(traceabilityFailure(scan).hint, /ghost\.txt/)
})

test('D004：没有落盘清单也会要求出处（出处检查与数值池无关）', () => {
  // 旧版用 artifactPool>0 当守卫，导致"从没调过 caliper_check 的会话"永远不被
  // 检查出处——恰好是最该被查的情形。出处检查只看"有没有写明出处"。
  const workspace = tempWorkspace()
  writeReport(workspace, 'reports/t.md', '# r\n\n纳指 -2.36%、标普 -1.50%、道指 -0.77%、英伟达 -7.81%、AMD -8.01%、金 2.16%、银 3.11%、油 83.15、布 90.62、10Y 5.0097、恒指 -1.17%、日经 -0.90%、富时 0.77%。\n')
  const agent = presentAgent('答复', { workspace, files: [{ path: 'reports/t.md' }] })
  const scan = scanDeliverables({ agent, turn: 1, workspace })
  assert.equal(scan.traceability[0]?.kind, 'no-source')
})

test('D003 no-artifact：声称采集、也抓了，但没有落盘快照 → 命中', () => {
  const workspace = tempWorkspace()
  writeReport(workspace, 'reports/v.md', '# r\n\n口径：抓 9 页 × 100 条，去重后 900 条。\n')
  const calls = []
  for (let p = 1; p <= 9; p += 1) {
    calls.push({ name: 'bash', arguments: JSON.stringify({ command: `curl -s "http://x?page=${p}&page_size=100"` }) })
  }
  const agent = presentWithCalls('答复', { workspace, file: 'reports/v.md', calls })
  const scan = scanDeliverables({ agent, turn: 1, workspace })
  assert.ok(scan.provenance.some(item => item.kind === 'no-artifact'), JSON.stringify(scan.provenance))
  assert.equal(provenanceFailureForDeliverable(scan).rule_id, 'D003')
})

test('D004：落盘快照本身不需要写出处（outputs/raw/** 豁免）', () => {
  // 实测 session-be1c79a8：outputs/raw/intraday/tencent_snapshot_*.txt 被 D004
  // 打回，理由是"没写出处"——快照就是出处，链条末端不该被要求引用链条。
  const workspace = tempWorkspace()
  const rel = 'outputs/raw/intraday/tencent_snapshot_2026-12-07.txt'
  writeReport(workspace, rel, 'v_sh603738="1~泰晶科技~603738~21.72~23.38~22.50~..."\nv_sh000001="1~上证指数~000001~3600.65~..."\n')
  const agent = presentAgent('答复', { workspace, files: [{ path: rel }] })
  const scan = scanDeliverables({ agent, turn: 1, workspace })
  assert.equal(scan.traceability.length, 0, JSON.stringify(scan.traceability))
  assert.equal(traceabilityFailure(scan), null)
})

test('D004：普通报告（outputs/ 顶层）仍需写出处', () => {
  const workspace = tempWorkspace()
  fs.mkdirSync(path.join(workspace, 'outputs/raw'), { recursive: true })
  fs.writeFileSync(path.join(workspace, 'outputs/raw/x.txt'), 'a=1', 'utf8')
  writeReport(workspace, 'outputs/note.md', '# r\n\n> 以下未经复算。\n\n纳指 22484.07、标普 6643.70、道指 46247.29、英伟达 -7.81%、AMD -8.01%、金 2.16%、银 3.11%、油 83.15、布 90.62、10Y 5.0097、恒指 22272.52、日经 44946.64。\n')
  const agent = presentAgent('答复', { workspace, files: [{ path: 'outputs/note.md' }] })
  const scan = scanDeliverables({ agent, turn: 1, workspace })
  assert.equal(scan.traceability[0]?.kind, 'no-source')
})
