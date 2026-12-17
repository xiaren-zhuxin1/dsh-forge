/**
 * P201 口径溯源闸：答复声明了"我去抓了数据"，本会话却一次都没抓。
 *
 * 实测 session-48951ac8：整份答复 325 个数字 token，**0 个**不来自工作区里两
 * 份模型自己写的报告；本回合 21 次 bash、0 次 curl、0 次 web 工具。但答复开头
 * 写着「口径：新浪财经 7×24 快讯流 12/4 15:30—12/6 15:30（去重 2198 条）」。
 *
 * 这条口径是上一轮模型留在文件里的，这一轮直接继承——读者会以为 2198 条快讯
 * 是本次采集并去重的。数字都对、口径错了，属于 DESIGN 里 F2（口径错配）的
 * 一种：不是编造，是把别人的产出说成自己的采集。
 *
 * 判定只用两件事，不调模型：
 *
 * 1. 答复里有没有"管线声称"（快讯流 / 去重 N 条 / 抓取 / 实时行情 / 从某源取）；
 * 2. 本会话有没有真的抓过（web 类工具，或 bash 里的 curl/wget/http）。
 *
 * 有声称、没抓取、又没说"整理自/沿用上一份"，就是 P201。
 * 允许"重述/整理自某某文件"的写法：那是诚实说明，不是伪装采集。
 */

/** 管线声称：出现这些，等于说这批数据是本次采集/去重出来的。 */
const PIPELINE_CLAIM = [
  /去重\s*\d+\s*条/,
  /(快讯|资讯|电报|消息)流/,
  /7\s*[×xX*]\s*24/,
  /(抓取|爬取|采集|抓)了?\s*\d+\s*(条|页|批)?/,
  /实时(行情|报价|数据|盯盘)/,
  /(盘口|盘后)快照/,
  /(从|自)\s*(新浪|东财|东方财富|同花顺|腾讯财经|雪球|Wind|Choice|Bloomberg|路透)[^。\n]{0,12}(取|拉|抓|采集|导出)/,
  /取(自|于)\s*(新浪|东财|东方财富|同花顺|腾讯|雪球|Wind|Choice|Bloomberg|路透)/,
  /(新浪|东财|东方财富|同花顺|腾讯财经|雪球)[^。\n]{0,8}(接口|API)/,
]

/** 诚实转述：说明这批数字来自既有文件而非本次采集，不算伪装。 */
const REUSE_DISCLOSURE = [
  /整理自/,
  /沿用(上一份|上次|既有|原有)/,
  /(转述|重述|转引|摘自|引用自)/,
  /基于(上一份|既有|工作区里的)/,
  /(报告|文件)(里的|中的)数字/,
]

/** 声明的抓取量：「9 页 × 100 条」「去重后 900 条」。 */
export function claimedVolume(text) {
  if (typeof text !== 'string' || text.length === 0) return null
  const pages = /(\d+)\s*页/.exec(text)
  const items = /去重(?:后)?\s*(\d+)\s*条/.exec(text) || /(\d+)\s*条[^。\n]{0,8}去重/.exec(text)
  if (!pages && !items) return null
  return {
    pages: pages ? Number(pages[1]) : null,
    items: items ? Number(items[1]) : null,
    raw: (pages?.[0] || items?.[0] || '').trim(),
  }
}

/** 从 bash 参数里抽出实际请求过哪些页：page=N、for p in 1 2 3、seq A B、range(A,B)。 */
export function fetchedPages(agent) {
  const pages = new Set()
  const session = agent?.session
  // 读不到历史时返回 null：证明不了"少抓了"，就不拦。
  if (typeof session?.snapshotEvents !== 'function') return null
  let events
  try {
    events = session.snapshotEvents()
  } catch {
    return null
  }
  if (!Array.isArray(events)) return null
  const addRange = (from, to) => {
    const start = Number(from)
    const end = Number(to)
    if (!Number.isInteger(start) || !Number.isInteger(end)) return
    const step = start <= end ? 1 : -1
    for (let value = start; step > 0 ? value <= end : value >= end; value += step) {
      if (pages.size > 500) return
      pages.add(value)
    }
  }
  for (const event of events) {
    if (event?.type !== 'tool/call') continue
    const args = textOfArguments(event.data?.arguments)
    if (!args) continue
    for (const match of args.matchAll(/page=(\d+)/g)) pages.add(Number(match[1]))
    for (const match of args.matchAll(/for\s+\w+\s+in\s+([\d\s]+?)\s*;/g)) {
      for (const token of match[1].trim().split(/\s+/)) pages.add(Number(token))
    }
    for (const match of args.matchAll(/seq\s+(\d+)\s+(\d+)/g)) addRange(match[1], match[2])
    for (const match of args.matchAll(/range\(\s*(\d+)\s*,\s*(\d+)\s*\)/g)) addRange(match[1], Number(match[2]) - 1)
  }
  return pages
}

/** 实际抓取容量 = 请求页数 × 单页条数（读不到 page_size 时返回 null）。 */
export function fetchedCapacity(agent) {
  const pages = fetchedPages(agent)
  if (!pages || pages.size === 0) return null
  const session = agent?.session
  if (typeof session?.snapshotEvents !== 'function') return null
  let events
  try {
    events = session.snapshotEvents()
  } catch {
    return null
  }
  if (!Array.isArray(events)) return null
  let pageSize = 0
  for (const event of events) {
    if (event?.type !== 'tool/call') continue
    const args = textOfArguments(event.data?.arguments)
    for (const match of args.matchAll(/page_size=(\d+)/g)) {
      pageSize = Math.max(pageSize, Number(match[1]))
    }
  }
  if (!pageSize) return null
  return pages.size * pageSize
}

/** 抓取类工具名（含常见 MCP/内置命名）。 */
const FETCH_TOOLS = /^(web_fetch|web_search|web|fetch|http|http_request|browse|browser|curl|playwright)/i

/** bash 里出现这些才算真的联网取数。 */
const FETCH_COMMAND = /(^|[\s;&|(])(curl|wget|http|https|nc|aria2c)\b|https?:\/\//i

/**
 * 答复里的管线声称（返回命中片段，没有则 null）。
 * 带"整理自/沿用"这类说明时一律放行。
 */
export function pipelineClaim(text) {
  if (typeof text !== 'string' || text.trim().length === 0) return null
  if (REUSE_DISCLOSURE.some(pattern => pattern.test(text))) return null
  for (const pattern of PIPELINE_CLAIM) {
    const match = pattern.exec(text)
    if (match) return match[0]
  }
  return null
}

function textOfArguments(raw) {
  if (typeof raw === 'string') return raw
  if (raw && typeof raw === 'object') {
    try {
      return JSON.stringify(raw)
    } catch {
      return ''
    }
  }
  return ''
}

/**
 * 本会话是否真的抓过数据（跨回合：抓过一次就算有取数痕迹）。
 *
 * 跨回合是刻意的：第一轮抓、第二轮改写，不该被当成"没抓"。代价是同一会话里
 * 先抓一次、后面随便编也能过——这条闸只堵"从头到尾没抓却声称抓了"。
 */
export function fetchedInSession(agent) {
  const session = agent?.session
  // 读不到工具历史时返回 true（放行）：这条闸要证明"没抓过"，证明不了就不拦，
  // 否则在拿不到事件流的宿主上会把每一次金融答复都打回，重试到上限后终止回合。
  if (typeof session?.snapshotEvents !== 'function') return true
  let events
  try {
    events = session.snapshotEvents()
  } catch {
    return false
  }
  if (!Array.isArray(events)) return false
  for (const event of events) {
    if (event?.type !== 'tool/call') continue
    const data = event.data
    if (!data) continue
    if (typeof data.name === 'string' && FETCH_TOOLS.test(data.name)) return true
    const args = textOfArguments(data.arguments)
    if (FETCH_COMMAND.test(args)) return true
  }
  return false
}

/**
 * 判定：返回失败项，或 null。
 * `answer` 是即将发给用户的最终答复全文。
 */
export function provenanceFailure({ agent, answer }) {
  const claim = pipelineClaim(answer)
  if (!claim) return null
  if (!fetchedInSession(agent)) {
    return {
      rule_id: 'P201',
      claim_idx: null,
      field: 'answer',
      expected: '声明了采集/去重口径，就必须在本会话里真的取过数',
      actual: claim,
      hint:
        `答复里的「${claim}」是在说这批数据由本次采集得到，但本会话没有任何抓取记录`
        + `（没有 web 工具，bash 里也没有 curl/wget/http）。`
        + `如果这些数字其实来自工作区里已有的文件，请把它写成「整理自 xxx」或「沿用上一份报告」，`
        + `不要用采集口径；如果确实是本次取的，就先取数再写。`,
    }
  }

  // 抓过数不等于抓够：声称「9 页 × 100 条」而实际只请求过 1 页，属于夸大口径。
  const volume = claimedVolume(answer)
  const pages = fetchedPages(agent)
  if (volume?.pages && pages && pages.size > 0 && volume.pages > pages.size) {
    return {
      rule_id: 'P202',
      claim_idx: null,
      field: 'answer',
      expected: '声明的抓取页数不得超过本会话实际请求过的页数',
      actual: `声明 ${volume.pages} 页，实际请求 ${pages.size} 页（${volume.raw || ''}）`.trim(),
      hint:
        `答复里写「${volume.raw}」，但本会话只请求过 ${pages.size} 页数据。`
        + `抓到多少就写多少：可以把口径改成实际的页数／条数，或真的把剩余页抓完。`
        + `量级夸大和编造数字是同一类问题——读者会据此判断样本充分性。`,
    }
  }

  // 条数也不可能超过容量：9 页 × 100 条最多 900 条，声称「去重后 1500 条」必是假的。
  const capacity = fetchedCapacity(agent)
  if (volume?.items && capacity && volume.items > capacity) {
    return {
      rule_id: 'P203',
      claim_idx: null,
      field: 'answer',
      expected: '声明的去重条数不得超过实际抓取容量（页数 × 单页条数）',
      actual: `声明 ${volume.items} 条，容量上限 ${capacity} 条`,
      hint:
        `答复里写「${volume.raw}」，但按本会话请求的页数与 page_size 算，最多只能抓到 ${capacity} 条。`
        + `去重只会更少，不可能更多。请改成实际条数，或把缺的页真的抓完。`,
    }
  }
  return null
}
