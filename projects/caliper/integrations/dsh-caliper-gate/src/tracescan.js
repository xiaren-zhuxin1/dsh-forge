/**
 * 答复数字 vs 当次抓取的溯源校验（L304）。
 *
 * 背景：复盘类答复不要求 verDC 收据，只要求「写明未经独立复核」。但披露只解决
 * 态度，不解决事实 —— 模型仍可以在披露之后写一堆没取过的数字，读者照样会当成
 * 读数。这里做机械核对：答复里的数字必须能在本次回合的工具返回里找到。
 *
 * 判据刻意保守，只拦「大数」：
 *   - 4 位以上有效数字（3618.69 / 10701.06 / 5302）
 *   - 带单位换算后等值（2.04 万亿 ↔ 20372 亿；1.11 亿元 ↔ 111000000）
 * 小数字（5%、77 家、3 条）常常是计算或计数结果，不做拦截，避免误杀。
 */

const UNIT = { 万亿: 1e12, 亿: 1e8, 万: 1e4 }
const UNIT_RE = /(?:万亿|亿|万)/
const NUM_RE = /-?\d+(?:\.\d+)?/g
const DATE_RE = /(?:19|20)\d{2}[-/年]\d{1,2}[-/月]\d{1,2}日?/g
const FIELD_RE = /\b(?:ma|vol_ma|atr|index_ma)\d+\b/gi

/** 去掉日期、字段名（ma20 这类）与已校验块，剩下的才是模型自己写的数字。 */
export function proseOf(answer) {
  let text = String(answer || '')
  text = text.replace(/```caliper[\s\S]*?```/g, ' ')
  text = text.replace(DATE_RE, ' ')
  text = text.replace(FIELD_RE, ' ')
  return text
}

/** 抽取「带单位 + 数值」的组合，换算成标准单位下的数值。 */
export function numbersWithScale(text) {
  const out = []
  const re = /(-?\d+(?:\.\d+)?)\s*(万亿|亿|万)?/g
  let m
  while ((m = re.exec(text)) !== null) {
    const raw = m[1]
    const unit = m[2] || ''
    let value = Number(raw)
    if (!Number.isFinite(value)) continue
    if (unit) value *= UNIT[unit]
    out.push({ raw, unit, value, digits: raw.replace(/[-.]/g, '').length, signed: raw.startsWith('-') })
  }
  return out
}

/** 把语料里的数字也换算一遍，并保留原文串用于宽松匹配。 */
export function corpusOf(texts) {
  const joined = texts.filter(Boolean).join('\n')
  const compact = joined.replace(/[,，\s]/g, '')
  return { joined, compact, numbers: numbersWithScale(joined) }
}

function closeEnough(a, b) {
  const scale = Math.max(Math.abs(a), Math.abs(b), 1)
  return Math.abs(a - b) / scale <= 0.005
}

/**
 * 两个语料数字的和/差能否得到它。
 *
 * 实测：答复写「两市成交 15577 亿」，语料里只有沪 7431 亿、深 8146 亿 ——
 * 加起来正是 15577。这类推导不该算编造，否则每条合计都会被误杀。
 */
function isPairDerived(value, corpusNumbers) {
  const target = Math.abs(value)
  // 只有金额级（≥1e6）才做和/差推导：点位之间的和没有意义，
  // 而大数池里任意两数相加很容易凑出目标，放过它就等于放过编造。
  if (target < 1e6) return false
  const tol = 1e-3
  const near = (a, b) => Math.abs(a - b) / Math.max(a, b, 1) <= tol
  const pool = [...new Set(corpusNumbers
    .map((n) => Math.abs(n.value))
    .filter((v) => v > 0 && v <= target * 1.05 && v >= target * 0.01))]
  if (pool.length > 800) pool.length = 800
  for (let i = 0; i < pool.length; i += 1) {
    for (let j = i + 1; j < pool.length; j += 1) {
      if (near(pool[i] + pool[j], target)) return true
      if (near(Math.abs(pool[i] - pool[j]), target)) return true
    }
  }
  return false
}

/**
 * 整数且是 100 的倍数 —— 关口、支撑位、目标位这类判断值。
 * 实测：「支撑 3300 点」「情景 3720」不在任何抓取结果里，它们是判断不是读数。
 */
function roundJudgement(item) {
  if (item.unit) return false
  if (!Number.isInteger(item.value)) return false
  return item.value % 100 === 0
}

/**
 * 返回答复里「查不到出处」的大数字。
 * @param answer 最终答复
 * @param texts 本次回合的工具返回文本
 */
export function untracedNumbers(answer, texts) {
  const prose = proseOf(answer)
  const corpus = corpusOf(texts)
  const misses = []
  for (const item of numbersWithScale(prose)) {
    if (item.digits < 4) continue
    // 原文串直接命中（去分隔符后比较）
    if (corpus.compact.includes(item.raw.replace(/[-.]/g, ''))) continue
    if (corpus.numbers.some((other) => closeEnough(other.value, item.value))) continue
    if (isPairDerived(item.value, corpus.numbers)) continue
    if (roundJudgement(item)) continue
    misses.push(item.raw + item.unit)
  }
  return [...new Set(misses)]
}

/** 本回合的工具返回文本：从会话事件里取 tool/result。 */
export function turnToolTexts(agent, turn) {
  const session = agent?.session
  const texts = []
  const collect = (event) => {
    if (!event || event.type !== 'tool/result') return
    const t = event.data?.turn
    if (turn !== undefined && t !== undefined && t !== turn) return
    texts.push(JSON.stringify(event.data?.result ?? event.data ?? {}))
  }
  if (typeof session?.snapshotEvents === 'function') {
    try {
      for (const event of session.snapshotEvents() || []) collect(event)
      return texts
    } catch {
      /* 退回到投影 */
    }
  }
  if (typeof session?.deriveMessages === 'function') {
    try {
      for (const message of session.deriveMessages() || []) {
        if (message?.role === 'tool') texts.push(String(message.content ?? ''))
      }
    } catch {
      /* 没有可读事件就返回空，交由调用方按 fail-open 处理 */
    }
  }
  return texts
}