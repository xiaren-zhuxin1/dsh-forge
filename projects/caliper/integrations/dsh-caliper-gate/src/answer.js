import { createHash } from 'node:crypto'

const FINANCIAL_MARKERS = [
  '股票', '股价', 'A股', '港股', '美股', '大盘', '收盘', '开盘', '涨停', '跌停',
  '均线', '主力资金', '净流入', '净流出', '北向', '估值', '市盈率', '市净率',
  '营收', '净利润', '毛利率', '目标价', '买入', '卖出', '增持', '减持', '看多',
  '看空', '仓位', '成交额', '换手率', '支撑位', '压力位', '突破', '回调', '反弹',
  'MACD', 'KDJ', 'RSI', '财报', '季报', '年报', '股息', '分红', '回购', '资金流',
  '纳指', '纳斯达克', '标普', '标普500', '道指', '道琼斯', '恒指', '恒生指数',
  '沪指', '上证指数', '深成指', '创业板指', '科创50', '日经', '德国DAX', '英国富时',
  // 实际会话里出现过的说法：只说「今日大盘复盘」时旧词表一个都不命中，
  // 金融意图因此逃过 trigger=financial（实测 session-f11e639c）。
  '复盘', '行情', '走势', '盘面', '盘前', '盘后', '午盘', '尾盘', '早盘', '竞价',
  '龙虎榜', '游资', '打板', '一字板', '连板', '炸板', '封板', '题材', '概念股',
  '板块', '行业轮动', '机构', '散户', '缩量', '放量', '量能', '地量', '天量',
  '上证50', '中证500', '中证1000', '北证50', '沪深300', '两融', '融资余额',
  '解禁', '商誉', '质押', '停牌', '复牌', '除权', '除息', '送转', '高送转',
  '业绩预告', '预增', '预亏', '现金流', '负债率', '市销率', 'PE', 'PB',
  '期货', '期权', '可转债', 'ETF', '基金', '公募', '私募',
]

// Caliper 的默认 registry / data build 只覆盖 A 股。这里用可验证的 A 股线索
// 区分“本插件能校验的金融结论”和“只是提到美股/指数的结论”，后者不应被
// `trigger=financial` 拉进一个没有可用数据源的返修循环。
const CN_EQUITY_MARKERS = [
  'A股', '沪深', '个股', '涨停', '跌停', '主力资金', '北向', '龙虎榜', '游资',
]

const MARKET_MARKERS = [
  '大盘', '上证指数', '沪指', '深证成指', '深成指', '创业板指', '科创50',
  '沪深300', '中证500', '中证1000', '北证50', '两市', '涨跌家数', '市场宽度', '指数',
]

const INTRADAY_MARKERS = [
  '盘中', '分时', '实时行情', '实时走势', '现价', '当前股价', '现在股价', '午后', '早盘', '尾盘', '午盘',
]

// 方向动作词分两层（CR-D01）：
// - STRONG：书面动作词，命中即是方向结论。
// - WEAK：口语化动作词。session-0062dbca turn 3 的「长白山行——能参与，但要按回踩
//   低吸做」是买入建议，旧词表扫不到，判成 DOMAIN_OPEN 就不需要收据。
const STRONG_CLAIM = /看多|看空|做多|做空|买入|卖出|增持|减持|建仓|清仓|加仓|减仓|目标价|止盈|止损/
const WEAK_CLAIM = /低吸|追高|抄底|上车|能参与|可参与|可以参与|加自选|做一波|买点|挂单|介入|补仓|打板|接力|排板/

// 词条紧邻前缀是否定词时不计：只做词表不加豁免，「不要低吸」「切忌追高」「不给买点」
// 这些劝退句会被当成买入建议，制造大面积误杀。只认紧邻前缀，所以
// 「不追高，回踩再低吸」里的「低吸」仍然算（它前面是逗号/再）。
const CLAIM_NEGATION = /(?:不|别|勿|不给|不做|不要|不宜|不建议|不必|无需|切忌|禁止|避免)$/

// 「低吸」后接这些词是在描述资金/盘口行为，不是给读者的动作；「买盘挂单」
// 这类前缀同理（挂单挂在买盘上，是盘口，不是给你的下单指令）。
const WEAK_SUFFIX_FLOW = /^\s*的?(?:资金|盘|买盘|卖盘|量|意愿)/
const WEAK_PREFIX_FLOW = /(?:买盘|卖盘|低吸盘|委托|盘口|挂盘)$/

const CLAUSE_SPLIT = /[，,。；;！!？?、\n]/

// 句内否定：劝退的否定词常常离词条较远（「不做 000430 的打板接力」）。
// 但「不是妖股，可以低吸」这类先否定后放行的句子不能被豁免，所以若否定词之后
// 又出现了许可词（可以/可/能/建议/不妨/值得），仍按方向结论处理。
const CLAUSE_NEGATION = /(?:不|别|勿|切忌|禁止|避免|不做|不给|不要|不宜|无需|不必)/
const CLAUSE_PERMISSION = /(?:可以|可|能|建议|不妨|值得)/


// 校验附注块的两种版式都要能整体剥离（路由/域判定只看块外正文）：
// - v3/v4 full 渲染：`# 校验附注（…）` / `# 金融结论：已拒绝（REFUSED）` + v3/v4 footer；
// - v5 section 渲染：整块 blockquote，`> **📎 Caliper 校验附注（…）**` + v5 footer。
const VERIFIED_BLOCK = /^>?\s*(?:#{1,3}\s*)?(?:\*\*)?\s*(?:📎\s*)?(?:Caliper\s*)?(?:校验附注（[^\n]*）|金融结论：已拒绝（REFUSED）)(?:\*\*)?\s*[\s\S]*?^>?\s*由 caliper render v\d 生成[^\n]*$/gm

export function stripVerifiedBlocks(text) {
  if (typeof text !== 'string') return ''
  return text.replace(VERIFIED_BLOCK, '')
}

const NON_FINANCIAL_CODE = /(端口|编号|订单|工单|序列号|错误码|batch|pid|port|no\.?)[\s:：#-]*[036]\d{5}/i

// 这些市场没有接入 Caliper 的 registry / data build；识别出来只为避免
// `trigger=financial` 把它们拉进没有数据源的返修循环。
const FOREIGN_INDEX_MARKERS = [
  '纳指', '纳斯达克', '标普', '标普500', '道指', '道琼斯', '恒指', '恒生指数',
  '美股', '港股', '日经', '德国DAX', '英国富时',
]

const CN_EQUITY_CODE = /(?:^|[^0-9])[036]\d{5}(?![0-9])/

// CR-D02：指数号段不算个股代码。
// - `399xxx` 是深证指数专用段，A 股个股没有 399 开头；
// - TDX 用 `z`（指数）/`h`（沪市）前缀写指数，如 `z399006`、`h000015`；
//   它们被当成个股会让一份纯指数复盘平白被索要 verdict 收据。
const INDEX_CODE = /(?:[zh](?:399\d{3}|000\d{3})|(?:^|[^0-9])399\d{3}(?![0-9]))/i

// 这些 000xxx 号是指数专用（红利/上证50/沪深300/中证500/中证1000/科创50…），
// A 股没有对应个股。刻意不含 000001：它既是上证指数也是平安银行，无法按号判断。
const INDEX_HEAD_CODES = [
  '000010', '000015', '000016', '000300', '000688', '000852', '000905', '000922', '000932', '000985',
]

/**
 * 指数代码判定（工具门禁用，v0.19.10）。
 *
 * 数据源与口径只覆盖 A 股个股日线，工具描述也写明"A 股指数不背书"——此前只有
 * 文档边界没有执行层，session-e9670ee3 实测模型用 TDX 的上证指数别名 999999
 * 写 verdict，门禁按 6 位格式放行并签了收据。这里把边界落到执行层：
 *
 * - 999999：TDX 上证指数别名，任何前缀下都判指数；
 * - 399xxx：深证指数专用段（CR-D02：A 股个股没有 399 开头）；
 * - 880xxx/881xxx：通达信板块指数段；
 * - 裸 000xxx：只有已知指数头号段拒绝（000001 既是上证指数也是平安银行，
 *   按号无法判断，放行交给数据层）；
 * - sh000xxx：沪市 000 段只用于指数系列（沪市个股是 6xxxxx）；sz000xxx 是
 *   深市主板个股，放行。
 */
export function isIndexSymbol(raw) {
  if (typeof raw !== 'string') return false
  const value = raw.trim().toLowerCase()
  const match = /^(sh|sz|bj)?(\d{6})$/.exec(value)
  if (!match) return false
  const [, prefix, code] = match
  if (code === '999999') return true
  if (code.startsWith('399') || code.startsWith('880') || code.startsWith('881')) return true
  if (code.startsWith('000')) {
    if (prefix === 'sh') return true
    if (!prefix) return INDEX_HEAD_CODES.includes(code)
    return false
  }
  return false
}

/** 去掉指数号段后再判有没有个股代码（399 段、z/h 前缀写法、具名指数头号）。 */
export function stripIndexCodes(text) {
  if (typeof text !== 'string') return ''
  let output = text.replace(new RegExp(INDEX_CODE.source, 'gi'), ' ')
  for (const code of INDEX_HEAD_CODES) {
    output = output.split(code).join(' ')
  }
  return output
}

const NUMBER_WITH_UNIT = /-?\d+(?:\.\d+)?\s*(?:%|％|元|亿|万|倍|点)/

export function normalizeAnswer(text) {
  if (typeof text !== 'string') return ''
  return text
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map(line => line.trimEnd())
    .join('\n')
    .trim()
}

export function answerSha256(text) {
  return createHash('sha256').update(normalizeAnswer(text), 'utf8').digest('hex')
}

export function textFromContent(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .filter(block => block !== null && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string')
    .map(block => block.text)
    .join('')
}

export function lastAssistantText(agent) {
  const session = agent?.session
  let readable = false

  if (typeof session?.deriveMessages === 'function') {
    try {
      const messages = session.deriveMessages()
      if (Array.isArray(messages)) {
        readable = true
        for (let index = messages.length - 1; index >= 0; index -= 1) {
          const message = messages[index]
          if (message?.role !== 'assistant') continue
          const text = textFromContent(message.content)
          if (text) return { ok: true, text }
        }
      }
    } catch {
    }
  }

  if (typeof session?.snapshotEvents === 'function') {
    try {
      const events = session.snapshotEvents()
      if (Array.isArray(events)) {
        readable = true
        for (let index = events.length - 1; index >= 0; index -= 1) {
          const event = events[index]
          if (event?.type !== 'assistant/message') continue
          const text = textFromContent(event.data?.message?.content)
          if (text) return { ok: true, text }
        }
      }
    } catch {
    }
  }

  return { ok: readable, text: '' }
}

export function looksFinancial(text) {
  if (typeof text !== 'string' || text.trim().length === 0) return false
  if (/```caliper|<caliper>/i.test(text)) return true
  if (CN_EQUITY_CODE.test(text) && !NON_FINANCIAL_CODE.test(text)) return true
  const markers = FINANCIAL_MARKERS.filter(marker => text.includes(marker))
  if (markers.length >= 2) return true
  return markers.length === 1 && NUMBER_WITH_UNIT.test(text)
}

export function looksCnEquityFinancial(text) {
  if (!looksFinancial(text)) return false
  return CN_EQUITY_CODE.test(text) || CN_EQUITY_MARKERS.some(marker => text.includes(marker))
}

export function looksForeignFinancial(text) {
  if (!looksFinancial(text) || looksCnEquityFinancial(text)) return false
  return FOREIGN_INDEX_MARKERS.some(marker => text.includes(marker))
}

function hasUserIntent(agent, predicate) {
  const session = agent?.session

  if (typeof session?.deriveMessages === 'function') {
    try {
      const messages = session.deriveMessages()
      if (Array.isArray(messages)) {
        for (const message of messages) {
          if (message?.role !== 'user') continue
          if (predicate(textFromContent(message.content))) return true
        }
      }
    } catch {
    }
  }

  if (typeof session?.snapshotEvents === 'function') {
    try {
      const events = session.snapshotEvents()
      if (Array.isArray(events)) {
        for (const event of events) {
          if (event?.type !== 'user/message') continue
          if (predicate(textFromContent(event.data?.message?.content))) return true
        }
      }
    } catch {
    }
  }

  return false
}

export function hasFinancialUserIntent(agent) {
  return hasUserIntent(agent, looksFinancial)
}

export function lastUserText(agent) {
  const session = agent?.session

  if (typeof session?.deriveMessages === 'function') {
    try {
      const messages = session.deriveMessages()
      if (Array.isArray(messages)) {
        for (let index = messages.length - 1; index >= 0; index -= 1) {
          const message = messages[index]
          if (message?.role !== 'user') continue
          const text = textFromContent(message.content)
          if (text) return text
        }
      }
    } catch {
    }
  }

  if (typeof session?.snapshotEvents === 'function') {
    try {
      const events = session.snapshotEvents()
      if (Array.isArray(events)) {
        for (let index = events.length - 1; index >= 0; index -= 1) {
          const event = events[index]
          if (event?.type !== 'user/message') continue
          const text = textFromContent(event.data?.message?.content)
          if (text) return text
        }
      }
    } catch {
    }
  }

  return ''
}

//: 境外/外盘提问词。只用于"问的是什么域"的判断，不改 trigger 的取数边界。
const OVERSEAS_WORDS = [
  '外围', '外盘', '隔夜', '美股', '港股', '欧股', '纳指', '纳斯达克', '标普', '道指', '道琼斯',
  '日经', '恒指', '恒生指数', '美元指数', '美债', '美联储', '非农', 'CPI', 'FOMC', '鲍威尔',
]

/** 提问是否是"只问境外/外盘"（含术语但没有任何 A 股个股线索）。 */
export function asksOverseasOnly(text) {
  if (typeof text !== 'string' || text.trim().length === 0) return false
  if (CN_EQUITY_CODE.test(text) || CN_EQUITY_MARKERS.some(marker => text.includes(marker))) return false
  return OVERSEAS_WORDS.some(word => text.includes(word))
}

/**
 * 答复是否落在 A 股个股域（含标的细节）。
 *
 * `looksCnEquityFinancial` 要求出现代码或"A股/个股"这类标记，很多 verdict 正文
 * 两者都没有（只有"收盘 205.02 元低于 20 日均线"）。这里放宽一档：
 * 有行情词、又没有境外市场词，就认为它在讲 A 股个股。
 */
export function looksCnEquityDomain(text) {
  if (!looksFinancial(text)) return false
  return looksCnEquityFinancial(text) || !looksForeignFinancial(text)
}

export function hasCnEquityUserIntent(agent) {
  return looksCnEquityFinancial(lastUserText(agent))
}

export function hasFinancialNumbers(text) {
  return typeof text === 'string' && NUMBER_WITH_UNIT.test(text)
}

/** 无单位的大数字也算金融数字：成交额 5302 亿写成 "5302"、点位 4005.79。 */
const BARE_MARKET_NUMBER = /\b\d{3,}(?:\.\d+)?\b/

/** 记忆/个人语境：复盘对话里出现这些词时不当成市场读数。 */
const PERSONAL_CONTEXT = /(上次|上一次|之前|此前|当时|我记得|曾经|那天)/

/**
 * 复盘类答复里的市场数字是否带了未经复核的披露。
 *
 * 只报数字、不给方向的答复（"今日大盘复盘"最常见）此前直接记 DOMAIN_OPEN 放行，
 * 于是时钟读数、成交额这些没人算过的数字被读者当成已校验事实——实测
 * session-f11e639c。这里不放宽成"必须调工具"，只要求它明说没复算。
 */
export function needsMarketDisclosure(text, disclosureRe) {
  if (typeof text !== 'string') return false
  const prose = stripVerifiedBlocks(text)
  if (!prose.trim()) return false
  if (disclosureRe.test(prose)) return false
  if (PERSONAL_CONTEXT.test(prose)) return false
  const numbers = hasFinancialNumbers(prose) || BARE_MARKET_NUMBER.test(prose)
  if (!numbers) return false
  // 至少认得出这是市场叙述，而不是顺手提到的一个数字
  return looksFinancial(prose) || looksMarketFinancial(prose)
}

/** 词条前面最近的分句边界位置（用于句内否定判断）。 */
function clauseStartOf(text, index) {
  for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
    if (CLAUSE_SPLIT.test(text[cursor])) return cursor + 1
  }
  return 0
}

/** 逐条命中判断，跳过否定句与资金流/盘口描述。 */
function hasUnnegatedClaim(text, pattern) {
  const scanner = new RegExp(pattern.source, 'g')
  let match
  while ((match = scanner.exec(text)) !== null) {
    const term = match[0]
    const index = match.index
    const inlineBefore = text.slice(Math.max(0, index - 4), index)
    if (CLAIM_NEGATION.test(inlineBefore)) continue

    const clauseBefore = text.slice(clauseStartOf(text, index), index)
    const negationAt = clauseBefore.search(CLAUSE_NEGATION)
    if (negationAt >= 0 && !CLAUSE_PERMISSION.test(clauseBefore.slice(negationAt))) continue

    const after = text.slice(index + term.length, index + term.length + 4)
    if (WEAK_CLAIM.test(term)) {
      if (WEAK_SUFFIX_FLOW.test(after)) continue
      if (WEAK_PREFIX_FLOW.test(inlineBefore) || WEAK_PREFIX_FLOW.test(clauseBefore)) continue
    }
    return true
  }
  return false
}

export function hasStockDirection(text) {
  if (typeof text !== 'string') return false
  const prose = stripIndexCodes(stripVerifiedBlocks(text))
  if (!CN_EQUITY_CODE.test(prose) || NON_FINANCIAL_CODE.test(prose)) return false
  if (hasUnnegatedClaim(prose, STRONG_CLAIM)) return true
  return hasUnnegatedClaim(prose, WEAK_CLAIM)
}

export function looksMarketFinancial(text) {
  if (!looksFinancial(text)) return false
  if (CN_EQUITY_CODE.test(text) && !NON_FINANCIAL_CODE.test(text)) return false
  return MARKET_MARKERS.some(marker => text.includes(marker))
    || INTRADAY_MARKERS.some(marker => text.includes(marker))
}

export function classifyQuestionDomain(text) {
  if (typeof text !== 'string' || text.trim().length === 0) return 'none'
  if (CN_EQUITY_CODE.test(text) && !NON_FINANCIAL_CODE.test(text)) return 'stock'
  if (MARKET_MARKERS.some(marker => text.includes(marker))) return 'market'
  if (INTRADAY_MARKERS.some(marker => text.includes(marker))) return 'market'
  if (OVERSEAS_WORDS.some(word => text.includes(word)) || FOREIGN_INDEX_MARKERS.some(marker => text.includes(marker))) {
    return CN_EQUITY_MARKERS.some(marker => text.includes(marker)) ? 'unknown' : 'foreign'
  }
  if (looksCnEquityFinancial(text)) return 'stock'
  if (looksFinancial(text)) return 'unknown'
  return 'none'
}
