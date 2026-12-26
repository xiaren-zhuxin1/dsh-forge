import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { normalizeConfig } from '../src/config.js'
import { createReceiptStore } from '../src/receipt.js'
import { createCaliperTool } from '../src/tool.js'
import { questionMismatch } from '../src/tool.js'
import { tempWorkspace } from './helpers.mjs'

function execWith(lastUser) {
  return {
    agent: { id: 'r101', session: { id: 'r101',
      deriveMessages: () => lastUser
        ? [{ role: 'user', content: [{ type: 'text', text: lastUser }] },
           { role: 'assistant', content: [{ type: 'text', text: '…' }] }]
        : [] } },
    signal: new AbortController().signal,
  }
}

function fakeRunner() {
  return async (_cmd, args) => {
    const shortOut = args.indexOf('-o')
    if (args[0] === 'data') {
      if (shortOut < 0) return { ok: false, code: 2 }
      fs.writeFileSync(args[shortOut + 1], '{"dates":[],"bars":{},"docs":{}}', 'utf8')
      return { ok: true, code: 0 }
    }
    if (args[0] === 'render') {
      if (shortOut < 0) return { ok: false, code: 2 }
      fs.writeFileSync(args[shortOut + 1], 'canonical', 'utf8')
      return { ok: true, code: 0 }
    }
    const reportOut = args.indexOf('--out')
    if (reportOut < 0) return { ok: false, code: 2 }
    fs.writeFileSync(args[reportOut + 1], JSON.stringify({ status: 'PASS', failures: [] }), 'utf8')
    return { ok: true, code: 0 }
  }
}

function setup() {
  const workspace = tempWorkspace()
  fs.writeFileSync(path.join(workspace, 'data.json'), '{"dates":[],"bars":{},"docs":{}}', 'utf8')
  const config = normalizeConfig({ backend: 'tool', workdir: workspace, answerBinding: 'unbound', data: { allowPath: true } })
  const tool = createCaliperTool({
    config,
    runtime: { command: 'fake', args: [], env: {}, hasHook: false },
    receipts: createReceiptStore(),
    resolveWorkspace: async () => workspace,
    turnOf: () => 1,
    runCommandImpl: fakeRunner(),
  })
  return { tool, workspace }
}

test('questionMismatch：泛问大盘/盘中 → 判不匹配', () => {
  assert.equal(questionMismatch('盘中分析', '603738'), true)
  assert.equal(questionMismatch('今日ashare复盘', '603738'), true)
  assert.equal(questionMismatch('大盘趋势如何', '603738'), true)
  assert.equal(questionMismatch('外围消息怎么看，美股', '603738'), true)
})

test('questionMismatch：提问含该代码 → 放行', () => {
  assert.equal(questionMismatch('603738 怎么样', '603738'), false)
  assert.equal(questionMismatch('大盘和 603738 都说说', '603738'), false)
})

test('questionMismatch：个股方向问法（无代码但有方向词+个股名）→ 放行', () => {
  assert.equal(questionMismatch('泰晶科技怎么看', '603738'), false)
})

test('questionMismatch：非金融泛问不拦（问路、写代码）', () => {
  assert.equal(questionMismatch('帮我写个正则', '603738'), false)
})

// asof 不能写死：硬编码日期会随日历推进跌出 maxAsOfAgeDays 时效窗口
// （原 '2026-12-07' 在 2026-12-26 起全部误报 ASOF_STALE）。用最近交易日。
function recentAsof() {
  return new Date(Date.now() - 3 * 86_400_000).toISOString().slice(0, 10)
}

test('R101：泛问 + 传 symbol → 工具直接拒绝', async () => {
  const { tool } = setup()
  await assert.rejects(
    () => tool.definition.execute(
      { answer: 'x', verdict: {}, symbol: '603738', asof: recentAsof() },
      execWith('盘中分析'),
    ),
    /R101/,
  )
})

test('R101：提问含代码 → 正常通过校验流程', async () => {
  const { tool } = setup()
  const value = await tool.definition.execute(
    { answer: 'x', verdict: {}, symbol: '603738', asof: recentAsof() },
    execWith('603738 怎么样'),
  )
  assert.equal(value.status, 'PASS')
  assert.ok(value.receipt_id)
})

test('R101：假 runner 不向仓库写任何相对路径产物', async () => {
  const cwd = process.cwd()
  const before = new Set(fs.readdirSync(cwd))
  const { tool } = setup()
  await tool.definition.execute(
    { answer: 'x', verdict: {}, symbol: '603738', asof: recentAsof() },
    execWith('603738 怎么样'),
  )
  const added = fs.readdirSync(cwd).filter((entry) => !before.has(entry))
  assert.deepEqual(added, [])
})
