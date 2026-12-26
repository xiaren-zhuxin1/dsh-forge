import assert from 'node:assert/strict'
import test from 'node:test'
import { answerSha256, classifyQuestionDomain, hasFinancialNumbers, hasStockDirection, isIndexSymbol, lastAssistantText, lastUserText, looksCnEquityFinancial, looksFinancial, looksForeignFinancial, looksMarketFinancial, normalizeAnswer, stripVerifiedBlocks } from '../src/answer.js'

test('答案规范化与 Python 侧一致', () => {
  assert.equal(normalizeAnswer('  a  \r\nb\t\r\n'), 'a\nb')
  assert.equal(normalizeAnswer('a\n\n'), 'a')
})

test('同一内容不同行尾得到同一哈希', () => {
  assert.equal(answerSha256('a\r\nb'), answerSha256('a\nb'))
  assert.notEqual(answerSha256('a'), answerSha256('b'))
})

test('优先从派生消息读取最后一段 assistant 文本', () => {
  const agent = {
    session: {
      deriveMessages: () => [
        { role: 'assistant', content: [{ type: 'text', text: '第一段' }] },
        { role: 'assistant', content: [{ type: 'text', text: '最终段' }] },
      ],
    },
  }
  assert.deepEqual(lastAssistantText(agent), { ok: true, text: '最终段' })
})

test('最后用户文本优先取派生消息，缺失时回退事件', () => {
  const derived = {
    session: {
      deriveMessages: () => [
        { role: 'user', content: [{ type: 'text', text: '旧问题' }] },
        { role: 'assistant', content: [{ type: 'text', text: '旧答复' }] },
        { role: 'user', content: [{ type: 'text', text: '新问题' }] },
      ],
    },
  }
  assert.equal(lastUserText(derived), '新问题')

  const evented = {
    session: {
      deriveMessages: () => { throw new Error('no cache') },
      snapshotEvents: () => [
        { type: 'user/message', data: { message: { content: [{ type: 'text', text: '事件问题' }] } } },
      ],
    },
  }
  assert.equal(lastUserText(evented), '事件问题')
})

test('派生消息不可用时回退到 session 事件', () => {
  const agent = {
    session: {
      deriveMessages: () => { throw new Error('no cache') },
      snapshotEvents: () => [
        { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '事件段' }] } } },
      ],
    },
  }
  assert.deepEqual(lastAssistantText(agent), { ok: true, text: '事件段' })
})

test('消息接口不可读时返回失败而不是空答案', () => {
  const agent = { session: { deriveMessages: () => { throw new Error('boom') } } }
  assert.deepEqual(lastAssistantText(agent), { ok: false, text: '' })
  assert.deepEqual(lastAssistantText({}), { ok: false, text: '' })
})

test('消息可读但没有 assistant 文本时返回空答案', () => {
  const agent = { session: { deriveMessages: () => [] } }
  assert.deepEqual(lastAssistantText(agent), { ok: true, text: '' })
})

test('只给一个 A 股代码也算金融线索（问句里没有任何行情词）', () => {
  // 真实踩过：用户只打「603738 现在能不能进？」，词表里一个行情词都没有，
  // trigger=financial 整个放过，模型随后给出的个股结论也就没人验。
  assert.equal(looksFinancial('603738 现在能不能进？'), true)
  assert.equal(looksCnEquityFinancial('603738 现在能不能进？'), true)
  assert.equal(looksCnEquityFinancial('000001 怎么样'), true)
  // 普通数字串不能被当成代码：必须落在 0/3/6 开头。
  assert.equal(looksFinancial('订单号 12345678 已发出'), false)
  // 端口/错误码里的 6 位数字长得像股票代码，不能被卷进门禁。
  assert.equal(looksFinancial('端口 330601 已开放'), false)
  assert.equal(looksFinancial('错误码 603738 表示超时'), false)
})

test('识别金融答复而不误伤普通文本', () => {
  assert.equal(looksFinancial('今天天气不错，适合出门。'), false)
  assert.equal(looksFinancial('股价 10.5 元，主力资金净流入 2 亿，短期看多。'), true)
  assert.equal(looksFinancial('纳指跌幅 2.44%，标普500 跌 1.18%，道指走平。'), true)
  assert.equal(looksFinancial('```caliper\n{"direction":"bearish"}\n```'), true)
})

test('A 股触发只认 A 股线索，纯美股指数不进入返修循环', () => {
  assert.equal(looksCnEquityFinancial('沪指跌 1.2%，两市成交额 8000 亿，主力资金净流出。'), true)
  assert.equal(looksCnEquityFinancial('600519 收盘 1500 元，股价看多。'), true)
  assert.equal(looksCnEquityFinancial('SH600519 收盘 1500 元，股价看多。'), true)
  assert.equal(looksCnEquityFinancial('沪指跌 1.2%。'), false)
  assert.equal(looksCnEquityFinancial('纳指跌 2.44%，标普500 跌 1.18%，道指走平。'), false)
  assert.equal(looksForeignFinancial('纳指跌 2.44%，标普500 跌 1.18%，道指走平。'), true)
  assert.equal(looksForeignFinancial('日经225跌 1.2%。'), true)
  assert.equal(looksForeignFinancial('沪指跌 1.2%。'), false)
})

test('问题域分类：个股代码优先，其次大盘/盘中，再境外', () => {
  assert.equal(classifyQuestionDomain('603738 现在能不能进'), 'stock')
  assert.equal(classifyQuestionDomain('今天大盘怎么样'), 'market')
  assert.equal(classifyQuestionDomain('A股大盘今天怎么样'), 'market')
  assert.equal(classifyQuestionDomain('上证指数午后走势如何'), 'market')
  assert.equal(classifyQuestionDomain('现在盘中什么情况'), 'market')
  assert.equal(classifyQuestionDomain('大盘怎么样，603738 呢'), 'stock')
  assert.equal(classifyQuestionDomain('周末外盘有什么新消息'), 'foreign')
  assert.equal(classifyQuestionDomain('纳指这周怎么看'), 'foreign')
  assert.equal(classifyQuestionDomain('外围对 A股 有什么影响'), 'unknown')
  assert.equal(classifyQuestionDomain('帮我看看这只股票的均线和主力资金'), 'stock')
  assert.equal(classifyQuestionDomain('解释一下这段 TypeScript'), 'none')
  assert.equal(classifyQuestionDomain(''), 'none')
  assert.equal(classifyQuestionDomain('端口 330601 已开放'), 'none')
})

test('个股方向结论识别：代码 + 方向词才算', () => {
  assert.equal(hasStockDirection('603738 建议卖出，看空。'), true)
  assert.equal(hasStockDirection('603738 收盘 25.98 元，主力资金净流入。'), false)
  assert.equal(hasStockDirection('上证指数跌 0.50%，看空大盘。'), false)
  assert.equal(hasStockDirection('错误码 603738 表示超时，建议卖出设备。'), false)
})

const SAMPLE_BLOCK = [
  '# 校验附注（PASS）',
  '',
  '模型陈述。',
  '',
  '方向：看空 · 置信度：70% · 基准日：2026-12-04',
  '口径：A 股个股日线，截至基准日；盘中与实时变化不在本校验范围',
  '',
  '## 已校验事实',
  '',
  '1. last(close) < ma(close, 20)',
  '',
  '## 模型陈述（未经校验）',
  '',
  '- claim[1]：603738 收盘低于 20 日均线。',
  '- 失效条件：站上 20 日均线。',
  '',
  '---',
  '',
  '由 caliper render v3 生成。方向、置信度与「已校验事实」来自结构化复算；「模型陈述」是模型原文，未经语义校验。',
].join('\n')

test('stripVerifiedBlocks：移除 PASS/REFUSED 校验附注块，保留块外文本', () => {
  const answer = `今日大盘复盘。\n\n${SAMPLE_BLOCK}\n\n以上。`
  const stripped = stripVerifiedBlocks(answer)
  assert.doesNotMatch(stripped, /校验附注/)
  assert.doesNotMatch(stripped, /603738/)
  assert.match(stripped, /今日大盘复盘/)
  assert.match(stripped, /以上/)
  const refused = '# 金融结论：已拒绝（REFUSED）\n\n> 未通过。\n\n---\n\n由 caliper render v3 生成；REFUSED 不包含任何 claim。'
  assert.equal(stripVerifiedBlocks(`前\n${refused}\n后`).replace(/\s/g, ''), '前后')
})

test('stripVerifiedBlocks：v5 section 块（整块 blockquote）同样整体剥离', () => {
  const sectionBlock = [
    '> **📎 Caliper 校验附注（PASS · 1 条警告）**',
    '>',
    '> 本区由 caliper 程序生成，固定附在答复末尾，与上文正文分离：结论与事实已确定性复算，标「模型提案/模型原文」的内容未经校验。',
    '> 数据：插件取数构建 · 口径：A 股个股日线（cn_equity） · 基准日：2026-12-04',
    '>',
    '> 结论：**看多 603738** · 置信度 70% · 周期 5 个交易日（由已验证契约编译）',
    '>',
    '> | 断言（已复算） | 结果 | 数据出处 |',
    '> | --- | --- | --- |',
    '> | 收盘价站上 20 日均线 | ✓ 25.98 > 24.10 CNY | close@2026-12-04 · ma20@2026-12-04 |',
    '>',
    '> 由 caliper render v5 生成',
  ].join('\n')
  const stripped = stripVerifiedBlocks(`正文结论。\n\n---\n\n${sectionBlock}`)
  assert.doesNotMatch(stripped, /校验附注/)
  assert.doesNotMatch(stripped, /看多/)
  assert.doesNotMatch(stripped, /603738/)
  assert.match(stripped, /正文结论/)
})

test('isIndexSymbol：指数段判指数，个股段放行（session-e9670ee3 的 999999 缺口）', () => {
  // 指数：TDX 上证别名 / 深证指数段 / 通达信板块 / 已知指数头号段 / sh000 系列
  assert.equal(isIndexSymbol('999999'), true)
  assert.equal(isIndexSymbol('sh999999'), true)
  assert.equal(isIndexSymbol('399001'), true)
  assert.equal(isIndexSymbol('880001'), true)
  assert.equal(isIndexSymbol('881101'), true)
  assert.equal(isIndexSymbol('000300'), true)
  assert.equal(isIndexSymbol('000015'), true)
  assert.equal(isIndexSymbol('sh000001'), true)
  // 个股：深市主板 000 / 沪市 60 / 创业板 30 / 科创 68 / 平安银行歧义码
  assert.equal(isIndexSymbol('000001'), false)
  assert.equal(isIndexSymbol('sz000001'), false)
  assert.equal(isIndexSymbol('600519'), false)
  assert.equal(isIndexSymbol('300750'), false)
  assert.equal(isIndexSymbol('688023'), false)
  // 非法形态一律不判指数
  assert.equal(isIndexSymbol('60051'), false)
  assert.equal(isIndexSymbol('abc123'), false)
  assert.equal(isIndexSymbol(null), false)
})

test('hasStockDirection：块内的方向标签不算模型方向结论，块外才算', () => {
  assert.equal(hasStockDirection(`今日大盘复盘，沪指跌 0.50%。\n\n${SAMPLE_BLOCK}`), false)
  assert.equal(hasStockDirection(`603738 看空。\n\n${SAMPLE_BLOCK}`), true)
  assert.equal(hasStockDirection(SAMPLE_BLOCK), false)
})

test('大盘答复识别：指数/宽度/盘中词且无个股代码', () => {
  assert.equal(looksMarketFinancial('上证指数 3600.65 点，跌 0.50%；两市涨 1765 家。'), true)
  assert.equal(looksMarketFinancial('603738 收盘 25.98 元，主力资金净流入。'), false)
  assert.equal(looksMarketFinancial('今天天气不错'), false)
})

test('财务数字识别与披露判断的输入一致', () => {
  assert.equal(hasFinancialNumbers('上证指数 3600.65 点，跌 0.50%。'), true)
  assert.equal(hasFinancialNumbers('指数普跌，宽度倒挂。'), false)
})
