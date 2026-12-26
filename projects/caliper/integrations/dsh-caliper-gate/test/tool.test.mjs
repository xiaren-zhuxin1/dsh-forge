import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { normalizeConfig } from '../src/config.js'
import { createReceiptStore } from '../src/receipt.js'
import { createCaliperTool } from '../src/tool.js'
import { tempWorkspace } from './helpers.mjs'

function runnerFor(status, failures = [], canonical = 'canonical answer') {
  return async (_command, args) => {
    if (args[0] === 'data') {
      const out = args[args.indexOf('-o') + 1]
      fs.writeFileSync(out, '{"dates":[],"bars":{},"docs":{}}', 'utf8')
      return { ok: true, code: 0 }
    }
    if (args[0] === 'render') {
      const out = args[args.indexOf('-o') + 1]
      fs.writeFileSync(out, canonical, 'utf8')
      return { ok: status === 'PASS', code: status === 'PASS' ? 0 : 1 }
    }
    const out = args[args.indexOf('--out') + 1]
    fs.writeFileSync(out, JSON.stringify({ status, failures }), 'utf8')
    return { ok: true, code: status === 'PASS' ? 0 : status === 'DEGRADED' ? 1 : 2 }
  }
}

function setup(options = {}) {
  const workspace = tempWorkspace()
  fs.writeFileSync(path.join(workspace, 'data.json'), '{"dates":[],"bars":{},"docs":{}}', 'utf8')
  const config = normalizeConfig({
    backend: 'tool',
    workdir: workspace,
    answerBinding: options.answerBinding || 'unbound',
    allowDegraded: options.allowDegraded ?? true,
    maxAttempts: options.maxAttempts || 3,
    mode: options.mode || 'enforce',
    data: options.data || { allowPath: true },
    ...(options.tool ? { tool: options.tool } : {}),
  })
  const receipts = createReceiptStore()
  const tool = createCaliperTool({
    config,
    runtime: { command: 'fake', args: [], env: {}, hasHook: false },
    receipts,
    resolveWorkspace: async () => workspace,
    turnOf: () => 3,
    appendAudit: options.appendAudit || null,
    auditPathFor: options.auditPathFor || null,
    budget: options.budget || null,
    runCommandImpl: options.runner || runnerFor(options.status || 'PASS', options.failures),
  })
  return { workspace, config, receipts, tool }
}

function execContext() {
  return {
    agent: { id: 's1', session: { id: 's1' } },
    signal: new AbortController().signal,
  }
}

function todayIso() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date())
  const value = type => parts.find(part => part.type === type)?.value
  return `${value('year')}-${value('month')}-${value('day')}`
}

function shiftIso(iso, days) {
  const [year, month, day] = iso.split('-').map(Number)
  const date = new Date(Date.UTC(year, month - 1, day + days))
  return date.toISOString().slice(0, 10)
}

test('默认开启数字溯源，配置 tool.provenance=false 才关闭', async () => {
  const calls = []
  const runner = async (_command, args) => {
    calls.push(args)
    const out = args[args.indexOf('--out') + 1]
    fs.writeFileSync(out, JSON.stringify({ status: 'PASS', failures: [] }), 'utf8')
    return { ok: true, code: 0 }
  }
  const first = setup({ runner, answerBinding: 'unbound' })
  await first.tool.definition.execute(
    { answer: '答复', verdict: {}, data_path: 'data.json' },
    execContext(),
  )
  assert.ok(calls.at(-1).includes('--provenance'))

  const second = setup({ runner, answerBinding: 'unbound', tool: { provenance: false } })
  await second.tool.definition.execute(
    { answer: '答复', verdict: {}, data_path: 'data.json' },
    execContext(),
  )
  assert.equal(calls.at(-1).includes('--provenance'), false)
})

test('模型不能通过参数关闭数字溯源', async () => {
  const calls = []
  const runner = async (_command, args) => {
    calls.push(args)
    const out = args[args.indexOf('--out') + 1]
    fs.writeFileSync(out, JSON.stringify({ status: 'PASS', failures: [] }), 'utf8')
    return { ok: true, code: 0 }
  }
  const { tool } = setup({ runner, answerBinding: 'unbound' })
  await tool.definition.execute(
    { answer: '答复', verdict: {}, data_path: 'data.json', provenance: false },
    execContext(),
  )
  assert.ok(calls.at(-1).includes('--provenance'))
})

test('render 默认也开启数字溯源，配置 tool.provenance=false 才关闭', async () => {
  function runnerForRender(calls) {
    return async (_command, args) => {
      calls.push(args)
      if (args[0] === 'render') {
        const out = args[args.indexOf('-o') + 1]
        fs.writeFileSync(out, 'canonical answer', 'utf8')
        return { ok: true, code: 0 }
      }
      const out = args[args.indexOf('--out') + 1]
      fs.writeFileSync(out, JSON.stringify({ status: 'PASS', failures: [] }), 'utf8')
      return { ok: true, code: 0 }
    }
  }

  const calls = []
  const first = setup({ answerBinding: 'render', runner: runnerForRender(calls) })
  await first.tool.definition.execute(
    { answer: 'canonical answer', verdict: {}, data_path: 'data.json' },
    execContext(),
  )
  const renderArgs = calls.find((args) => args[0] === 'render')
  assert.ok(renderArgs.includes('--provenance'))

  const secondCalls = []
  const second = setup({
    answerBinding: 'render',
    runner: runnerForRender(secondCalls),
    tool: { provenance: false },
  })
  await second.tool.definition.execute(
    { answer: 'canonical answer', verdict: {}, data_path: 'data.json' },
    execContext(),
  )
  const withoutProvenance = secondCalls.find((args) => args[0] === 'render')
  assert.equal(withoutProvenance.includes('--provenance'), false)
})

test('render 不支持 --provenance 时自动降级并继续签发收据', async () => {
  const calls = []
  const runner = async (_command, args) => {
    calls.push(args)
    if (args[0] === 'render') {
      if (args.includes('--provenance')) {
        return {
          ok: false,
          code: 3,
          stdout: '',
          stderr: 'caliper render: error: unrecognized arguments: --provenance',
        }
      }
      const out = args[args.indexOf('-o') + 1]
      fs.writeFileSync(out, 'canonical answer', 'utf8')
      return { ok: true, code: 0 }
    }
    const out = args[args.indexOf('--out') + 1]
    fs.writeFileSync(out, JSON.stringify({ status: 'PASS', failures: [] }), 'utf8')
    return { ok: true, code: 0 }
  }

  const { tool, receipts } = setup({ answerBinding: 'render', runner })
  const value = await tool.definition.execute(
    { answer: 'canonical answer', verdict: {}, data_path: 'data.json' },
    execContext(),
  )

  const renderCalls = calls.filter((args) => args[0] === 'render')
  assert.equal(renderCalls.length, 2)
  assert.ok(renderCalls[0].includes('--provenance'))
  assert.equal(renderCalls[1].includes('--provenance'), false)
  assert.equal(value.status, 'PASS')
  assert.ok(receipts.get('s1', 'canonical answer'))
})

test('旧版 render 遇到 DEGRADED 时失败关闭，不再把 DEGRADED 渲染成 PASS', async () => {
  const runner = async (_command, args) => {
    if (args[0] === 'render') {
      if (args.includes('--provenance')) {
        return { ok: false, code: 3, stdout: '', stderr: 'error: unrecognized arguments: --provenance' }
      }
      const out = args[args.indexOf('-o') + 1]
      fs.writeFileSync(out, 'canonical answer', 'utf8')
      return { ok: true, code: 0 }
    }
    const out = args[args.indexOf('--out') + 1]
    fs.writeFileSync(out, JSON.stringify({ status: 'DEGRADED', failures: [] }), 'utf8')
    return { ok: true, code: 1 }
  }

  const { tool } = setup({ answerBinding: 'render', runner, allowDegraded: true })
  await assert.rejects(
    () => tool.definition.execute(
      { answer: 'canonical answer', verdict: {}, data_path: 'data.json' },
      execContext(),
    ),
    /render 退出码 0 与 verify 状态 DEGRADED 不一致/,
  )
})

test('工具总超时覆盖数据构建、校验与渲染三段子命令', () => {
  const { tool } = setup()
  assert.equal(tool.definition.timeoutMs, 120_000 * 3 + 1_000)
})

test('render 绑定要求答复与 caliper render 产物一致', async () => {
  const { tool, receipts } = setup({ answerBinding: 'render' })
  const value = await tool.definition.execute(
    { answer: 'canonical answer\r\n', verdict: {}, data_path: 'data.json' },
    execContext(),
  )
  assert.equal(value.status, 'PASS')
  assert.ok(value.receipt_id)
  assert.equal(receipts.get('s1', 'canonical answer').status, 'PASS')
})

test('render 绑定不一致时不签发收据并展示 canonical_answer', async () => {
  const { tool, receipts } = setup({ answerBinding: 'render' })
  const value = await tool.definition.execute(
    { answer: '我自己改写的答复', verdict: {}, data_path: 'data.json' },
    execContext(),
  )
  assert.equal(value.status, 'ANSWER_MISMATCH')
  assert.equal(value.receipt_id, null)
  assert.equal(value.canonical_answer, 'canonical answer')
  assert.equal(receipts.get('s1', '我自己改写的答复'), null)
  assert.match(value.failures[0].rule_id, /A001/)

  const decision = await tool.postExecute(
    { name: 'caliper_check' },
    { isError: false, value },
    async () => ({ kind: 'accept' }),
  )
  assert.equal(decision.kind, 'block')
  assert.match(decision.feedback[0].text, /canonical_answer/)
  assert.match(decision.feedback[0].text, /canonical answer/)
  assert.equal(decision.info.code, 'CALIPER_ANSWER_MISMATCH')
})

test('拒绝通过符号链接读取工作区外的 verdict/data', async (t) => {
  const { tool, workspace } = setup()
  const outside = path.join(tempWorkspace(), 'outside.json')
  fs.writeFileSync(outside, '{"outside":true}', 'utf8')
  const link = path.join(workspace, 'inside.json')
  try {
    fs.symlinkSync(outside, link, 'file')
  } catch {
    t.skip('当前系统不允许创建符号链接')
    return
  }
  await assert.rejects(
    tool.definition.execute({ answer: '最终答复', verdict: {}, data_path: 'inside.json' }, execContext()),
    /必须位于工作目录内/,
  )
})

test('清理收据不会误删前缀相同的其他会话', () => {
  const receipts = createReceiptStore()
  receipts.issue({ sessionId: 'abc', workspace: 'w', turn: 1, answer: 'a', status: 'PASS' })
  receipts.issue({ sessionId: 'abc:def', workspace: 'w', turn: 1, answer: 'b', status: 'PASS' })
  receipts.clear('abc')
  assert.equal(receipts.get('abc', 'a'), null)
  assert.ok(receipts.get('abc:def', 'b'))
})

test('不覆盖其他插件的 post-execute block', async () => {
  const { tool } = setup()
  const prior = { kind: 'block', feedback: [{ type: 'text', text: '另一个门禁已阻断' }] }
  const decision = await tool.postExecute(
    { name: 'caliper_check' },
    { isError: false, value: { status: 'PASS' } },
    async () => prior,
  )
  assert.equal(decision, prior)
})

test('PASS 返回收据且答案可被回查', async () => {
  const { tool, receipts, workspace } = setup()
  const value = await tool.definition.execute(
    { answer: '最终答复', verdict: { direction: 'no_call' }, data_path: 'data.json' },
    execContext(),
  )
  assert.equal(value.status, 'PASS')
  assert.ok(value.receipt_id)
  assert.equal(receipts.get('s1', '最终答复').status, 'PASS')
  assert.equal(receipts.get('s1', '最终答复').workspace, workspace)
})

test('REFUSED 不签发收据并阻断工具结果', async () => {
  const { tool, receipts } = setup({
    status: 'REFUSED',
    failures: [{ rule_id: 'F101', claim_idx: 0, field: 'value', hint: '数值不一致' }],
  })
  const value = await tool.definition.execute(
    { answer: '最终答复', verdict: { direction: 'bullish' }, data_path: 'data.json' },
    execContext(),
  )
  assert.equal(value.status, 'REFUSED')
  assert.equal(value.receipt_id, null)
  assert.equal(receipts.get('s1', '最终答复'), null)

  const decision = await tool.postExecute(
    { name: 'caliper_check' },
    { isError: false, value },
    async () => ({ kind: 'accept' }),
  )
  assert.equal(decision.kind, 'block')
  assert.equal(decision.info.code, 'CALIPER_REFUSED')
  assert.match(decision.feedback[0].text, /F101/)
})

test('DEGRADED 按调用参数决定放行或阻断', async () => {
  const first = setup({ status: 'DEGRADED' })
  const allowed = await first.tool.definition.execute(
    { answer: '最终答复', verdict: {}, data_path: 'data.json', allow_degraded: true },
    execContext(),
  )
  assert.equal(allowed.status, 'DEGRADED')
  assert.ok(allowed.receipt_id)

  const second = setup({ status: 'DEGRADED' })
  const blocked = await second.tool.definition.execute(
    { answer: '最终答复', verdict: {}, data_path: 'data.json', allow_degraded: false },
    execContext(),
  )
  assert.equal(blocked.receipt_id, null)
  const decision = await second.tool.postExecute(
    { name: 'caliper_check' },
    { isError: false, value: blocked },
    async () => ({ kind: 'accept' }),
  )
  assert.equal(decision.kind, 'block')

  const strict = setup({ status: 'DEGRADED', allowDegraded: false })
  const forced = await strict.tool.definition.execute(
    { answer: '最终答复', verdict: {}, data_path: 'data.json', allow_degraded: true },
    execContext(),
  )
  assert.equal(forced.status, 'DEGRADED')
  assert.equal(forced.receipt_id, null)
})

test('观察模式不阻断工具结果', async () => {
  const { tool } = setup({ status: 'REFUSED', mode: 'observe' })
  const value = await tool.definition.execute(
    { answer: '最终答复', verdict: {}, data_path: 'data.json' },
    execContext(),
  )
  const decision = await tool.postExecute(
    { name: 'caliper_check' },
    { isError: false, value },
    async () => ({ kind: 'accept' }),
  )
  assert.equal(decision.kind, 'accept')
  assert.match(decision.content[0].text, /观察模式/)
})

test('同一回合内相同答复复用收据，不重复调用校验器', async () => {
  const calls = []
  const runner = async (_command, args) => {
    calls.push(args[0])
    const out = args[args.indexOf('--out') + 1]
    fs.writeFileSync(out, JSON.stringify({ status: 'PASS', failures: [] }), 'utf8')
    return { ok: true, code: 0 }
  }
  const { tool } = setup({ answerBinding: 'unbound', runner })

  const first = await tool.definition.execute(
    { answer: '答复', verdict: {}, data_path: 'data.json' },
    execContext(),
  )
  const second = await tool.definition.execute(
    { answer: '答复', verdict: {}, data_path: 'data.json' },
    execContext(),
  )

  assert.equal(calls.filter(item => item === 'verify').length, 1)
  assert.equal(second.receipt_id, first.receipt_id)
  assert.match(second.summary, /复用/)
})

test('工具阶段逐次计数并在超过上限时提示', async () => {
  const { tool } = setup({
    status: 'REFUSED',
    maxAttempts: 2,
    failures: [{ rule_id: 'F101', claim_idx: 0, field: 'value', hint: '数值不一致' }],
  })
  const args = { answer: '最终答复', verdict: {}, data_path: 'data.json' }

  const first = await tool.definition.execute(args, execContext())
  const second = await tool.definition.execute(args, execContext())
  assert.equal(first.tool_attempt, 1)
  assert.equal(second.tool_attempt, 2)

  const decision = await tool.postExecute(
    { name: 'caliper_check' },
    { isError: false, value: { ...second, tool_attempt: 3 } },
    async () => ({ kind: 'accept' }),
  )
  assert.equal(decision.kind, 'block')
  assert.match(decision.feedback[0].text, /第 3\/2 次/)
  assert.match(decision.feedback[0].text, /超过重试上限/)
})

test('工具阶段写审计记录', async () => {
  const records = []
  const { tool } = setup({
    appendAudit: async (file, record) => {
      records.push({ file, record })
      return true
    },
    auditPathFor: () => 'audit.jsonl',
  })

  await tool.definition.execute(
    { answer: '答复', verdict: {}, data_path: 'data.json' },
    execContext(),
  )

  assert.equal(records.length, 1)
  assert.equal(records[0].file, 'audit.jsonl')
  assert.equal(records[0].record.event, 'tool-check')
  assert.equal(records[0].record.status, 'PASS')
  assert.equal(records[0].record.turn, 3)
})

test('缺少数据路径时拒绝执行', async () => {
  const { tool } = setup()
  await assert.rejects(
    tool.definition.execute({ answer: '最终答复', verdict: {} }, execContext()),
    /data_path 或 symbol\+asof/,
  )
})

test('拒绝同时提供 data_path 与 symbol', async () => {
  const { tool } = setup()
  await assert.rejects(
    tool.definition.execute(
      { answer: '最终答复', verdict: {}, data_path: 'data.json', symbol: '600519', asof: '2026-01-05' },
      execContext(),
    ),
    /只能提供一组/,
  )
})

test('拒绝无效日期与非布尔参数', async () => {
  const { tool } = setup()
  await assert.rejects(
    tool.definition.execute({ answer: '最终答复', verdict: {}, symbol: '600519', asof: '2026-02-30' }, execContext()),
    /有效的 YYYY-MM-DD/,
  )
  await assert.rejects(
    tool.definition.execute(
      { answer: '最终答复', verdict: {}, data_path: 'data.json', allow_degraded: 'false' },
      execContext(),
    ),
    /allow_degraded 必须是布尔值/,
  )
  await assert.rejects(
    tool.definition.execute(
      { answer: '最终答复', verdict: {}, data_path: 'data.json', registry: 'C:/outside/registry.yaml' },
      execContext(),
    ),
    /只支持内置 cn_equity/,
  )
})

test('拒绝非对象 verdict', async () => {
  const { tool } = setup()
  await assert.rejects(
    tool.definition.execute({ answer: '最终答复', verdict: '{}', data_path: 'data.json' }, execContext()),
    /verdict 必须是对象/,
  )
})

test('registry 只接受内置 cn_equity，且不会把它当文件路径', async () => {
  const calls = []
  const runner = async (_command, args) => {
    calls.push(args)
    const out = args[args.indexOf('--out') + 1]
    fs.writeFileSync(out, JSON.stringify({ status: 'PASS', failures: [] }), 'utf8')
    return { ok: true, code: 0 }
  }
  const { tool } = setup({ runner, answerBinding: 'unbound' })
  await tool.definition.execute(
    { answer: '答复', verdict: {}, data_path: 'data.json', registry: 'cn_equity' },
    execContext(),
  )
  assert.equal(calls.at(-1).includes('--registry'), false)
})

test('默认拒绝模型自带 data_path', async () => {
  const { tool } = setup({ data: { allowPath: false } })
  await assert.rejects(
    tool.definition.execute({ answer: '最终答复', verdict: {}, data_path: 'data.json' }, execContext()),
    /data_path 默认禁止/,
  )
})

test('symbol+asof 由插件构建数据后通过', async () => {
  const { tool, receipts } = setup({ data: { allowPath: false } })
  const value = await tool.definition.execute(
    { answer: '最终答复', verdict: {}, symbol: '600519', asof: todayIso() },
    execContext(),
  )
  assert.equal(value.status, 'PASS')
  assert.ok(value.receipt_id)
  assert.equal(receipts.get('s1', '最终答复').status, 'PASS')
})

test('asof 默认拒绝过旧与未来日期，maxAsOfAgeDays=0 才关闭时效上限', async () => {
  const strict = setup({ data: { allowPath: false } })
  await assert.rejects(
    () => strict.tool.definition.execute(
      { answer: '最终答复', verdict: {}, symbol: '600519', asof: '2000-01-01' },
      execContext(),
    ),
    /时效上限/,
  )

  const future = shiftIso(todayIso(), 1)
  await assert.rejects(
    () => strict.tool.definition.execute(
      { answer: '最终答复', verdict: {}, symbol: '600519', asof: future },
      execContext(),
    ),
    /不能晚于今天/,
  )

  const relaxed = setup({ data: { allowPath: false, maxAsOfAgeDays: 0 } })
  const value = await relaxed.tool.definition.execute(
    { answer: '最终答复', verdict: {}, symbol: '600519', asof: '2000-01-01' },
    execContext(),
  )
  assert.equal(value.status, 'PASS')
  await assert.rejects(
    () => relaxed.tool.definition.execute(
      { answer: '最终答复', verdict: {}, symbol: '600519', asof: future },
      execContext(),
    ),
    /不能晚于今天/,
  )
})

test('verify 退出码与报告状态不一致时失败关闭', async () => {
  const runner = async (_command, args) => {
    if (args[0] === 'render') {
      const out = args[args.indexOf('-o') + 1]
      fs.writeFileSync(out, 'canonical answer', 'utf8')
      return { ok: true, code: 0 }
    }
    const out = args[args.indexOf('--out') + 1]
    fs.writeFileSync(out, JSON.stringify({ status: 'PASS', failures: [] }), 'utf8')
    return { ok: true, code: 1 }
  }
  const { tool } = setup({ runner, answerBinding: 'unbound' })
  await assert.rejects(
    () => tool.definition.execute(
      { answer: '最终答复', verdict: {}, data_path: 'data.json' },
      execContext(),
    ),
    /退出码 1（DEGRADED）与报告状态 PASS 不一致/,
  )
})

test('PASS 没有收据时 postExecute 仍按失败关闭', async () => {
  const { tool } = setup()
  const decision = await tool.postExecute(
    { name: 'caliper_check' },
    { isError: false, value: { status: 'PASS', receipt_id: null, failures: [], tool_attempt: 1 } },
    async () => ({ kind: 'accept' }),
  )
  assert.equal(decision.kind, 'block')
  assert.equal(decision.info.code, 'CALIPER_RECEIPT_MISSING')
})

test('工具返回非对象结果时 postExecute 失败关闭', async () => {
  const { tool } = setup()
  const decision = await tool.postExecute(
    { name: 'caliper_check' },
    { isError: false, value: null },
    async () => ({ kind: 'accept' }),
  )
  assert.equal(decision.kind, 'block')
  assert.equal(decision.info.code, 'CALIPER_TOOL_MALFORMED')
})

test('允许 DEGRADED 但没有收据时 postExecute 失败关闭', async () => {
  const { tool } = setup({ allowDegraded: true })
  const decision = await tool.postExecute(
    { name: 'caliper_check' },
    { isError: false, value: { status: 'DEGRADED', degraded_allowed: true, receipt_id: '', failures: [], tool_attempt: 1 } },
    async () => ({ kind: 'accept' }),
  )
  assert.equal(decision.kind, 'block')
  assert.equal(decision.info.code, 'CALIPER_RECEIPT_MISSING')
})

test('data.mode=path 显式允许 data_path', async () => {
  const { tool } = setup({ data: { mode: 'path' } })
  const value = await tool.definition.execute(
    { answer: '最终答复', verdict: {}, data_path: 'data.json' },
    execContext(),
  )
  assert.equal(value.status, 'PASS')
})

test('工具输出渲染包含状态与失败数', () => {
  const { tool } = setup()
  const blocks = tool.definition.output.render({}, { status: 'PASS', receipt_id: 'abcdef123', failures: [], summary: 'ok' })
  assert.match(blocks[0].text, /PASS/)
  assert.match(blocks[0].text, /receipt abcdef12/)
})

test('render-once：答复不一致时一次调用即签发收据并返回 canonical_answer', async () => {
  const { tool, receipts } = setup({ answerBinding: 'render-once' })
  const value = await tool.definition.execute(
    { answer: '我自己改写的答复', verdict: {}, data_path: 'data.json' },
    execContext(),
  )
  // 关键：不再返回 ANSWER_MISMATCH，而是 ANSWER_REWRITTEN + 已签发收据。
  assert.equal(value.status, 'ANSWER_REWRITTEN')
  assert.ok(value.receipt_id)
  assert.equal(value.canonical_answer, 'canonical answer')
  // 收据绑定的是 canonical_answer，而不是模型改写的那段。
  assert.equal(receipts.get('s1', 'canonical answer').status, 'PASS')
  assert.equal(receipts.get('s1', '我自己改写的答复'), null)
})

test('render-once：postExecute 接受并把 canonical_answer 原样回给模型', async () => {
  const { tool } = setup({ answerBinding: 'render-once' })
  const value = await tool.definition.execute(
    { answer: '我自己改写的答复', verdict: {}, data_path: 'data.json' },
    execContext(),
  )
  const decision = await tool.postExecute(
    { name: 'caliper_check' },
    { isError: false, value },
    async () => ({ kind: 'accept' }),
  )
  assert.equal(decision.kind, 'accept')
  const text = decision.content[0].text
  assert.match(text, /canonical answer/)
  assert.match(text, /原样/)
})

test('render-once：模型照发 canonical_answer 后 turn-stopping 能命中收据', async () => {
  // 模拟完整闭环：execute → 模型把 canonical_answer 作为最终消息 → 用哈希查收据。
  const { tool, receipts } = setup({ answerBinding: 'render-once' })
  const value = await tool.definition.execute(
    { answer: '我自己改写的答复', verdict: {}, data_path: 'data.json' },
    execContext(),
  )
  const finalMessage = value.canonical_answer
  const receipt = receipts.get('s1', finalMessage)
  assert.ok(receipt, '最终消息（canonical_answer）必须命中收据')
  assert.equal(receipt.status, 'PASS')
  assert.equal(receipt.turn, 3)
})

test('render-once：答复本就一致时走普通 PASS，不触发改写', async () => {
  const { tool, receipts } = setup({ answerBinding: 'render-once' })
  const value = await tool.definition.execute(
    { answer: 'canonical answer\r\n', verdict: {}, data_path: 'data.json' },
    execContext(),
  )
  assert.equal(value.status, 'PASS')
  assert.ok(value.receipt_id)
  assert.equal(value.canonical_answer, null)
  assert.equal(receipts.get('s1', 'canonical answer').status, 'PASS')
})

test('旧 render 模式仍保持 ANSWER_MISMATCH + 不签发收据（向后兼容）', async () => {
  const { tool, receipts } = setup({ answerBinding: 'render' })
  const value = await tool.definition.execute(
    { answer: '我自己改写的答复', verdict: {}, data_path: 'data.json' },
    execContext(),
  )
  assert.equal(value.status, 'ANSWER_MISMATCH')
  assert.equal(value.receipt_id, null)
  assert.equal(receipts.get('s1', '我自己改写的答复'), null)
})

test('section：答复以校验附注块结尾时签发绑定全文的收据', async () => {
  const answer = '大盘今天普跌。\n\n以上为正文，以下未经校验。\n\n---\n\ncanonical answer'
  const { tool, receipts } = setup({ answerBinding: 'section' })
  const value = await tool.definition.execute(
    { answer, verdict: {}, data_path: 'data.json' },
    execContext(),
  )
  assert.equal(value.status, 'PASS')
  assert.ok(value.receipt_id)
  assert.equal(receipts.get('s1', answer).status, 'PASS')
  assert.equal(receipts.get('s1', 'canonical answer'), null)
})

test('section：缺块时返回 ANSWER_MISMATCH 与 canonical 块，不签发收据', async () => {
  const { tool, receipts } = setup({ answerBinding: 'section' })
  const value = await tool.definition.execute(
    { answer: '我自己改写的答复', verdict: {}, data_path: 'data.json' },
    execContext(),
  )
  assert.equal(value.status, 'ANSWER_MISMATCH')
  assert.equal(value.receipt_id, null)
  assert.equal(value.canonical_answer, 'canonical answer')
  assert.equal(value.failures[0].rule_id, 'A002')
  assert.equal(receipts.get('s1', '我自己改写的答复'), null)

  const decision = await tool.postExecute(
    { name: 'caliper_check' },
    { isError: false, value },
    async () => ({ kind: 'accept' }),
  )
  assert.equal(decision.kind, 'block')
  assert.match(decision.feedback[0].text, /逐字嵌入/)
  assert.match(decision.feedback[0].text, /canonical answer/)
})

test('section：改动块内一个字也算缺块', async () => {
  const { tool } = setup({ answerBinding: 'section' })
  const value = await tool.definition.execute(
    { answer: '回答。\n\nCanonical answer\n\n结尾。', verdict: {}, data_path: 'data.json' },
    execContext(),
  )
  assert.equal(value.status, 'ANSWER_MISMATCH')
})

test('section：规范化后包含即可，行尾差异不影响', async () => {
  const { tool, receipts } = setup({ answerBinding: 'section' })
  const answer = '回答。\r\n\r\n正文结尾。\r\n\r\ncanonical answer  \r\n'
  const value = await tool.definition.execute(
    { answer, verdict: {}, data_path: 'data.json' },
    execContext(),
  )
  assert.equal(value.status, 'PASS')
  assert.ok(receipts.get('s1', answer))
})

test('section：同回合相同全文复用收据', async () => {
  const calls = []
  const runner = async (_command, args) => {
    calls.push(args[0])
    if (args[0] === 'render') {
      const out = args[args.indexOf('-o') + 1]
      fs.writeFileSync(out, 'canonical answer', 'utf8')
      return { ok: true, code: 0 }
    }
    const out = args[args.indexOf('--out') + 1]
    fs.writeFileSync(out, JSON.stringify({ status: 'PASS', failures: [] }), 'utf8')
    return { ok: true, code: 0 }
  }
  const { tool } = setup({ answerBinding: 'section', runner })
  const answer = '回答。\n\n正文。\n\n---\n\ncanonical answer'
  const first = await tool.definition.execute({ answer, verdict: {}, data_path: 'data.json' }, execContext())
  const second = await tool.definition.execute({ answer, verdict: {}, data_path: 'data.json' }, execContext())
  assert.equal(calls.filter(item => item === 'verify').length, 1)
  assert.equal(second.receipt_id, first.receipt_id)
  assert.match(second.summary, /复用/)
})

test('section：占位符一次过 → ANSWER_COMPOSED，收据绑定成品答复', async () => {
  const renderCalls = []
  const runner = async (command, args) => {
    const base = runnerFor('PASS')
    if (args[0] === 'render') renderCalls.push(args)
    return base(command, args)
  }
  const { tool, receipts } = setup({ answerBinding: 'section', runner })
  const answer = '回答。\n\n{{caliper_block}}\n\n结尾。'
  const value = await tool.definition.execute({ answer, verdict: {}, data_path: 'data.json' }, execContext())
  assert.equal(value.status, 'ANSWER_COMPOSED')
  assert.ok(value.receipt_id)
  // 预占式收据：render 参数里的 --receipt 与最终签发的收据号一致（答复里看到的
  // receipt 就是台账里的收据）。
  const receiptArg = renderCalls[0]?.[renderCalls[0].indexOf('--receipt') + 1]
  assert.ok(receiptArg, 'render 调用必须带 --receipt')
  assert.equal(value.receipt_id, receiptArg)
  const composed = '回答。\n\n结尾。\n\n---\n\ncanonical answer'
  assert.equal(value.canonical_answer, composed)
  assert.equal(receipts.get('s1', composed).status, 'PASS')
  assert.equal(receipts.get('s1', answer), null)

  const decision = await tool.postExecute(
    { name: 'caliper_check' },
    { isError: false, value },
    async () => ({ kind: 'accept' }),
  )
  assert.equal(decision.kind, 'accept')
  assert.match(decision.content[0].text, /原样作为最终答复/)
  assert.match(decision.content[0].text, /canonical answer/)
})

test('section：占位符成品答复再次调用复用收据', async () => {
  const { tool } = setup({ answerBinding: 'section' })
  const answer = '回答。\n\n{{caliper_block}}\n\n结尾。'
  const first = await tool.definition.execute({ answer, verdict: {}, data_path: 'data.json' }, execContext())
  const second = await tool.definition.execute({ answer: first.canonical_answer, verdict: {}, data_path: 'data.json' }, execContext())
  assert.equal(second.receipt_id, first.receipt_id)
  assert.match(second.summary, /复用/)
})

test('section：占位符中性化，附注块只附在答复末尾一次', async () => {
  const { tool } = setup({ answerBinding: 'section' })
  const answer = 'A\n{{caliper_block}}\nB\n{{caliper_block}}\nC'
  const value = await tool.definition.execute({ answer, verdict: {}, data_path: 'data.json' }, execContext())
  assert.equal(value.status, 'ANSWER_COMPOSED')
  assert.equal(value.canonical_answer, 'A\n\nB\n\nC\n\n---\n\ncanonical answer')
})

test('越回合预算时结果带 B101 告警，但不改 PASS 状态', async () => {
  const budget = {
    exceeded: () => true,
    elapsedMs: () => 96 * 60_000,
    start: () => {},
    clear: () => {},
    clearSession: () => {},
  }
  const { tool } = setup({ status: 'PASS', budget })
  const result = await tool.definition.execute({ answer: '以下未经校验。收盘 25.98 元，量能未见放大。', verdict: {}, data_path: 'data.json' }, execContext())
  assert.equal(result.status, 'PASS')
  assert.match(result.summary, /^B101 超预算/)
  assert.ok(result.failures.some(f => f.rule_id === 'B101'))
  assert.equal(result.failures.find(f => f.rule_id === 'B101').actual, 96)
})

test('未越回合预算时结果不带 B101', async () => {
  const budget = {
    exceeded: () => false,
    elapsedMs: () => 3 * 60_000,
    start: () => {},
    clear: () => {},
    clearSession: () => {},
  }
  const { tool } = setup({ status: 'PASS', budget })
  const result = await tool.definition.execute({ answer: '以下未经校验。收盘 25.98 元，量能未见放大。', verdict: {}, data_path: 'data.json' }, execContext())
  assert.equal(result.status, 'PASS')
  assert.ok(!result.failures.some(f => f.rule_id === 'B101'))
})

test('未启用工作区（无 .caliper/enabled）直接返回 NOT_ACTIVE，不跑校验、不写收据', async () => {
  const workspace = tempWorkspace(false)
  fs.writeFileSync(path.join(workspace, 'data.json'), '{"dates":[],"bars":{},"docs":{}}', 'utf8')
  const calls = []
  const config = normalizeConfig({
    backend: 'tool',
    workdir: workspace,
    activation: 'project',
    answerBinding: 'unbound',
    data: { allowPath: true },
  })
  const audits = []
  const tool = createCaliperTool({
    config,
    runtime: { command: 'fake', args: [], env: {}, hasHook: false },
    receipts: createReceiptStore(),
    resolveWorkspace: async () => workspace,
    turnOf: () => 1,
    appendAudit: async (file, payload) => { audits.push(payload) },
    auditPathFor: () => path.join(workspace, '.caliper', 'dsh-audit.jsonl'),
    runCommandImpl: async (_c, args) => { calls.push(args); return { ok: true, code: 0 } },
  })
  const result = await tool.definition.execute(
    { answer: '答复', verdict: {}, data_path: 'data.json' },
    execContext(),
  )
  assert.equal(result.status, 'NOT_ACTIVE')
  assert.equal(result.receipt_id, null)
  assert.equal(calls.length, 0, '不应调用 caliper CLI')
  assert.equal(audits.length, 0, '不应往未启用工作区写审计')
  assert.match(result.summary, /未启用 Caliper/)
})

test('未启用工作区的 NOT_ACTIVE 走 accept，不把模型打回', async () => {
  const workspace = tempWorkspace(false)
  const config = normalizeConfig({ backend: 'tool', workdir: workspace, activation: 'project', answerBinding: 'unbound' })
  const tool = createCaliperTool({
    config,
    runtime: { command: 'fake', args: [], env: {}, hasHook: false },
    receipts: createReceiptStore(),
    resolveWorkspace: async () => workspace,
    turnOf: () => 1,
    runCommandImpl: async () => ({ ok: true, code: 0 }),
  })
  const decision = await tool.postExecute(
    { name: 'caliper_check' },
    {
      isError: false,
      value: { status: 'NOT_ACTIVE', receipt_id: null, answer_sha256: 'x', summary: 'NOT_ACTIVE 测试', failures: [] },
    },
    async () => ({ kind: 'accept' }),
  )
  assert.equal(decision.kind, 'accept')
})

test('activation=always 时未标记工作区照常校验', async () => {
  const workspace = tempWorkspace(false)
  fs.writeFileSync(path.join(workspace, 'data.json'), '{"dates":[],"bars":{},"docs":{}}', 'utf8')
  const config = normalizeConfig({
    backend: 'tool',
    workdir: workspace,
    activation: 'always',
    answerBinding: 'unbound',
    data: { allowPath: true },
  })
  const tool = createCaliperTool({
    config,
    runtime: { command: 'fake', args: [], env: {}, hasHook: false },
    receipts: createReceiptStore(),
    resolveWorkspace: async () => workspace,
    turnOf: () => 1,
    runCommandImpl: runnerFor('PASS'),
  })
  const result = await tool.definition.execute(
    { answer: '答复', verdict: {}, data_path: 'data.json' },
    execContext(),
  )
  assert.equal(result.status, 'PASS')
})

test('未启用工作区：连 verdict 都没带的探索调用也返回 NOT_ACTIVE 而不是参数错', async () => {
  const workspace = tempWorkspace(false)
  const config = normalizeConfig({ backend: 'tool', workdir: workspace, activation: 'project', answerBinding: 'section' })
  const tool = createCaliperTool({
    config,
    runtime: { command: 'fake', args: [], env: {}, hasHook: false },
    receipts: createReceiptStore(),
    resolveWorkspace: async () => workspace,
    turnOf: () => 1,
    runCommandImpl: async () => { throw new Error('不应调用 CLI') },
  })
  // session-afee168a 的首次调用正是这种形态：只有 answer 与 asof
  const result = await tool.definition.execute(
    { answer: '复盘……{{caliper_block}}', asof: '2026-12-09' },
    execContext(),
  )
  assert.equal(result.status, 'NOT_ACTIVE')
  assert.equal(result.receipt_id, null)
})

// ── session-bd6a64ae 回放：两次失败都发生在参数层，不是答复层 ──
const toolOf = (overrides = {}) => {
  const workspace = tempWorkspace()
  const config = normalizeConfig({ workdir: workspace, ...overrides })
  return {
    workspace,
    tool: createCaliperTool({
      config,
      runtime: { command: 'fake', args: [], env: {}, hasHook: false },
      receipts: createReceiptStore(),
      resolveWorkspace: async () => workspace,
      turnOf: () => 1,
    }),
  }
}

const exec = (workspace) => ({ agent: { session: { id: 'session-bd6a64ae' }, workspace }, turn: 1 })

test('verdict 与 verdict_path 同时给出：报参数问题并说明二选一', async () => {
  const { workspace, tool } = toolOf()
  await assert.rejects(
    () => tool.definition.execute(
      // 这正是全程第一次失败的形态：file 已在工作区、却又把对象内联传了一遍
      { answer: '复盘正文', verdict: { claims: [] }, verdict_path: 'v.json', symbol: '600519', asof: '2026-12-11' },
      exec(workspace),
    ),
    (error) => {
      assert.equal(error.code, 'VERDICT_ARG')
      assert.match(error.message, /只能二选一/)
      assert.match(error.hint, /删掉/)
      return true
    },
  )
})

test('asof 过期：给出「补数 / 带披露交付 / 改配置」三条出路，而不是一句超过上限', async () => {
  const { workspace, tool } = toolOf()
  await assert.rejects(
    () => tool.definition.execute(
      { answer: '复盘正文', verdict: { claims: [] }, symbol: '600519', asof: '2026-08-14' },
      exec(workspace),
    ),
    (error) => {
      assert.equal(error.code, 'ASOF_STALE')
      assert.match(error.hint, /补取|更新/)
      assert.match(error.hint, /未经独立复核/)
      assert.match(error.hint, /maxAsOfAgeDays/)
      assert.match(error.hint, /不要.*反复重试同一个 asof/)
      return true
    },
  )
})

test('指数代码直接拒绝：不进校验流程，指回直接答复+披露（session-e9670ee3 的 999999）', async () => {
  const { workspace, tool } = toolOf()
  // asof 不写死：本用例断言的是指数拒绝，不该被时效窗口的时间炸弹影响
  const recentAsof = new Date(Date.now() - 3 * 86_400_000).toISOString().slice(0, 10)
  await assert.rejects(
    () => tool.definition.execute(
      { answer: '复盘正文', verdict: { claims: [] }, symbol: '999999', asof: recentAsof },
      exec(workspace),
    ),
    (error) => {
      assert.equal(error.code, 'INDEX_SYMBOL')
      assert.match(error.message, /指数代码，不在校验范围/)
      assert.match(error.hint, /不签收据/)
      assert.match(error.hint, /未经独立复核/)
      return true
    },
  )
})

test('指数拒绝的反馈按参数问题处理：不计入答复重试', async () => {
  const { tool } = toolOf()
  const result = {
    isError: true,
    content: [{ type: 'text', text: 'Error: symbol 999999 是指数代码，不在校验范围：本工具只签 A 股个股日线结论' }],
  }
  const decision = await tool.postExecute({ name: 'caliper_check', arguments: {} }, result, () => Promise.resolve({ kind: 'accept' }))
  assert.equal(decision.kind, 'accept')
  const text = decision.content[0].text
  assert.match(text, /不计入答复重试/)
  assert.match(text, /直接回答用户的问题/)
  assert.match(text, /不要用指数代码伪造个股 verdict/)
})

test('参数失败的反馈不计入答复重试，并明确说清下一步', async () => {
  const { tool } = toolOf()
  const result = {
    isError: true,
    content: [{ type: 'text', text: 'Error: asof 超过 10 天时效上限；请使用最近交易日，或由宿主显式调整 data.maxAsOfAgeDays' }],
  }
  const decision = await tool.postExecute({ name: 'caliper_check', arguments: {} }, result, () => Promise.resolve({ kind: 'accept' }))
  assert.equal(decision.kind, 'accept')
  const text = decision.content[0].text
  assert.match(text, /不计入答复重试/)
  assert.match(text, /直接交付带披露的答复/)
  assert.match(text, /不需要 caliper 收据/)
})

test('真正的校验失败仍然按失败关闭处理（不能被参数分支吞掉）', async () => {
  const { tool } = toolOf()
  const result = { isError: true, content: [{ type: 'text', text: 'Error: caliper verify 退出码 3' }] }
  const decision = await tool.postExecute({ name: 'caliper_check', arguments: {} }, result, () => Promise.resolve({ kind: 'accept' }))
  assert.equal(decision.kind, 'accept')
  assert.equal(decision.content, undefined)
})

test('verdict 参数描述暴露完整 schema（防模型读源码空转）', () => {
  const { tool } = toolOf()
  const doc = tool.definition.parameters.properties.verdict.description
  // 必填字段与枚举
  assert.match(doc, /symbol/)
  assert.match(doc, /bullish\|bearish\|neutral\|no_call/)
  assert.match(doc, /confidence/)
  assert.match(doc, /invalidation/)
  // 表示模式绑定与 pointer value=null 规则（session-c7192ebf 的卡点）
  assert.match(doc, /1\.2⇔pointer/)
  assert.match(doc, /必须为 null/)
  // claims / assertion / Expr 结构
  assert.match(doc, /assertion/)
  assert.match(doc, /gt\|ge\|lt\|le\|eq\|neq\|between/)
  assert.match(doc, /last\(最近一期\)/)
  // rule_id 清单
  assert.match(doc, /ma_trend_v1/)
  assert.match(doc, /volume_breakout_v1/)
  // 可用示例
  assert.match(doc, /"schema_version":"1\.2"/)
})
