import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { answerSha256, isIndexSymbol, lastUserText } from './answer.js'
import { answerBindingFailure, answerContainsSection, answersEqual, composeSectionAnswer, hasBlockPlaceholder, sectionBindingFailure } from './binding.js'
import { failureSummary, formatComposed, formatResult, formatRewritten, formatToolBlock } from './feedback.js'
import { workspaceActive } from './gate.js'
import { findHandoff } from './handoff.js'
import { textBlock } from './messages.js'
import { caliperInvocation } from './runtime.js'
import { runCommand, summarizeProcessFailure } from './runner.js'
import { sameWorkspace } from './workspace.js'

const EXIT_STATUS = { 0: 'PASS', 1: 'DEGRADED', 2: 'REFUSED' }
const VERIFIED_SNAPSHOT = '.caliper/verified.json'

/**
 * Verdict 结构说明，直接写进工具参数描述。
 *
 * 为什么需要它：session-c7192ebf 里模型为了搞清 verdict 格式，花了 34 次 bash
 * 读 caliper 源码（registry.py / schema.py / gate.js / 旧 verdict 样本），又因
 * 照抄旧 literal 样本填了 value 而撞上「pointer 模式禁止手写 value」校验错误。
 * 把完整 schema 摆在工具描述里，模型一次就能构造正确，不必读源码空转——
 * 这正是 loopguard 要防的那类前兆行为。
 */
const VERDICT_SCHEMA_DOC = [
  'Caliper Verdict JSON 对象。完整结构如下，按此构造即可，无需读源码。',
  '【必填】symbol(6位代码字符串), asof(基准日 YYYY-MM-DD), direction(bullish|bearish|neutral|no_call), confidence(0~1 小数), horizon(周期文本，如"60个交易日"), claims(数组，≥1 条), invalidation(失效条件文本)。',
  '【可选】schema_version, evidence_mode, summary, data_gaps(字符串数组), methodology(字符串数组), chat_note, invalidation_expr, plan。',
  '【plan 交易计划·建议填】{buy_low, buy_high, stop, target}（正数）。仅 direction=bullish/neutral 可携带（no_call/bearish 带买入计划会被拒收）。程序校验排序（stop < buy_low ≤ buy_high < target）并按中值算赔付比写进报告。文本里不要自己写"盈亏比 1:N"——口算会错；写了且与 plan 不符（偏差>20%）拒收；没填 plan 却写比例会被标注"未复算"警告。',
  '【表示模式·关键】schema_version 与 evidence_mode 绑定：1.1⇔literal，1.2⇔pointer。未显式给 evidence_mode 时按 schema_version 推导。推荐新结论用 1.2(pointer)：数值/引文由验证器从数据物化，编造在语法上不可能。',
  '  - pointer(1.2)：numeric 证据只给 {kind:"numeric", field, asof, value:null}；text 证据只给 {kind:"text", doc_id, span:[start,end), quote:null}。value/quote 必须为 null，手写数值会报错。',
  '  - literal(1.1)：numeric 证据必须填 {kind:"numeric", field, asof, value:<实际数值>}；text 证据必须填 quote。闸门事后核对。',
  '【claims[] 每条】必填 statement(自然语言断言), assertion(比较式), evidence(证据数组)；可选 rule_id, supports(direction|confidence|context)。',
  '【assertion】{op, lhs, rhs, rhs_high?, unit?}。op: gt|ge|lt|le|eq|neq|between(between 需 rhs_high)。lhs/rhs 为 Expr 对象或数值。',
  '【Expr 取值表达式】{fn, field, window?, asof?, denominator?}。fn: last(最近一期)|sum(近window期合计)|mean(均值)|pct(相对window期前变化率，返回小数)|ratio(与denominator比值)|share(占比)|streak(末尾连续同号期数)。除 ratio 外都需 field；除 last 外都需 window；ratio 需 denominator。pct 的 window 是间隔数(需 window+1 期数据)，sum/mean/share/streak 的 window 是数据点数。asof 省略时按 Verdict.asof 取值。',
  '【rule_id 取自 cn_equity 口径表】ma_trend_v1, volume_breakout_v1, valuation_percentile_v1, earnings_growth_v1, capital_flow_v1, northbound_flow_v1, index_trend_v1, index_volume_v1。',
  '【pointer 模式完整示例】{"schema_version":"1.2","symbol":"600000","asof":"2026-12-11","direction":"bullish","confidence":0.6,"horizon":"60个交易日","invalidation":"收盘跌破20日均线则多头结构破坏","claims":[{"statement":"收盘价站上20日均线","rule_id":"ma_trend_v1","supports":"direction","assertion":{"op":"gt","lhs":{"fn":"last","field":"close"},"rhs":{"fn":"last","field":"ma20"},"unit":"CNY"},"evidence":[{"kind":"numeric","field":"close","asof":"2026-12-11","value":null},{"kind":"numeric","field":"ma20","asof":"2026-12-11","value":null}]}]}',
].join('\n')

/**
 * 把"这次真的被复算过的数值"落到工作区，供交付物扫描比对。
 *
 * 为什么需要它：present 出去的报告不归 verdict 管，门禁又看不到它里面的数字。
 * `turn-stopping` 拿不到 evidence，只能靠这里留的清单判断"报告里哪些数字其实
 * 没有人算过"。只写数值、不写结论，避免变成第二套口径。
 */
function verifiedNumbers(verdict, report) {
  const values = []
  const push = (value) => {
    const num = Number(value)
    if (Number.isFinite(num)) values.push(num)
  }
  for (const claim of verdict?.claims || []) {
    for (const evidence of claim?.evidence || []) {
      if (evidence?.kind === 'numeric') push(evidence.value)
    }
  }
  for (const item of Array.isArray(report?.assertions) ? report.assertions : []) {
    push(item?.lhs)
    push(item?.rhs)
    push(item?.rhs_high)
  }
  return [...new Set(values)].sort((a, b) => a - b)
}

const ARTIFACT_DIRS = ['outputs/raw', '.caliper/raw']
const ARTIFACT_EXT = ['.txt', '.json', '.jsonl', '.csv', '.tsv']
const ARTIFACT_MAX_FILES = 80
const ARTIFACT_MAX_BYTES = 12 * 1024 * 1024

/**
 * 列出现在工作区里的原始快照文件（相对路径），供交付物做"数字有没有出处"比对。
 *
 * 为什么快照要记清单：报告里的数字得能从落盘文件里找回来。清单记在 verified.json
 * 里等于固定在"校验那一刻"，避免事后往目录里补文件自证。
 */
function listArtifacts(workspace) {
  const found = []
  let bytes = 0
  const walk = (relDir) => {
    let entries
    try {
      entries = fs.readdirSync(path.join(workspace, relDir), { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (found.length >= ARTIFACT_MAX_FILES || bytes > ARTIFACT_MAX_BYTES) return
      const rel = path.join(relDir, entry.name)
      if (entry.isDirectory()) {
        walk(rel)
        continue
      }
      if (!ARTIFACT_EXT.includes(path.extname(entry.name).toLowerCase())) continue
      try {
        bytes += fs.statSync(path.join(workspace, rel)).size
      } catch {
        continue
      }
      found.push(rel)
    }
  }
  for (const dir of ARTIFACT_DIRS) walk(dir)
  return found
}

function writeVerifiedSnapshot(workspace, verdict, report, status, answerSha256) {
  try {
    const dir = path.join(workspace, '.caliper')
    fs.mkdirSync(dir, { recursive: true })
    const payload = {
      generated_at: new Date().toISOString(),
      asof: verdict?.asof ?? null,
      status,
      answer_sha256: answerSha256 ?? null,
      claims: Array.isArray(verdict?.claims) ? verdict.claims.length : 0,
      numbers: verifiedNumbers(verdict, report),
      artifacts: listArtifacts(workspace),
    }
    fs.writeFileSync(path.join(workspace, VERIFIED_SNAPSHOT), JSON.stringify(payload, null, 1), 'utf8')
  } catch {
    // 快照只是给交付物扫描用的旁路信息；写不进去不该让一次已经通过的校验失败。
  }
}
const UNKNOWN_FLAG = /unrecognized arguments|unknown option|no such option|invalid choice|无法识别/i

/**
 * 参数/前置条件错误：需要模型改的是「怎么调用」，不是「答复内容」。
 *
 * session-bd6a64ae 的两次 caliper_check 都落在这里：
 *   1) `verdict 与 verdict_path 必须且只能提供一个` —— 传了 verdict_path 却还带
 *      着 verdict 内联对象；
 *   2) `asof 超过 10 天时效上限` —— 本地库最新交易日停在 2026-08-14。
 * 两条都只回一句 `Error: …`，既没说「这一类不算答复重试」，也没说「别再试同一个
 * 日期」。模型于是去翻 caliper 源码找后门，436 步里有 400 步耗在这上面。
 *
 * 这里把它们变成结构化反馈：把规则讲成可执行的下一步，并明确告诉模型
 * 「不要为它换一种答复重试」。
 */
class RetryableArgError extends Error {
  constructor(message, { code = 'ARG_INVALID', hint = '', field = null } = {}) {
    super(message)
    this.name = 'RetryableArgError'
    this.code = code
    this.hint = hint
    this.field = field
    this.retryable = true
  }
}

function argError(message, options) {
  return new RetryableArgError(message, options)
}

/** 参数层失败的识别与对应提示。键按顺序匹配，第一条命中即用。 */
const ARG_FAILURE_HINTS = {
  verdict_arg: '只保留一种 verdict 传法：verdict_path=<工作区内文件> 或 verdict=<对象>，二选一。',
  index_symbol: '指数判断不需要收据：直接回答用户的问题，数字写明「未经独立复核」并列出出处（TDX 离线包/取数渠道）。不要用指数代码伪造个股 verdict 过门禁。',
  asof_stale: '本地数据源的最近交易日不在时效窗口内：先补取近期数据；补不了就交付带披露的答复（「以下数字未经独立复核」+ 出处），不需要 caliper 收据。不要反复重试同一个 asof。',
  asof_future: 'asof 不能晚于今天，改成最近的已收盘交易日。',
  data_arg: '数据来源二选一：symbol=6位代码 + asof=YYYY-MM-DD（插件取数），或 data_path=<工作区内数据包>。',
  path_missing: '文件不存在：先把 verdict/data 写到工作区，再传相对路径。',
  path_outside: '路径必须在工作区内。',
  arg_invalid: '按工具 schema 填参数即可。',
}

const ARG_FAILURE_PATTERNS = [
  [() => /verdict 与 verdict_path 只能二选一/, 'verdict_arg'],
  [() => /指数代码，不在校验范围/, 'index_symbol'],
  [() => /时效上限/, 'asof_stale'],
  [() => /asof 不能晚于今天/, 'asof_future'],
  [() => /data_path 或 symbol\+asof 至少提供一个|data_path 与 symbol\+asof 只能提供一组|data\.mode=path 时必须提供 data_path/, 'data_arg'],
  [() => /path 不存在/, 'path_missing'],
  [() => /必须位于工作目录内/, 'path_outside'],
  [() => /symbol 必须是 6 位代码|asof 必须是有效的|registry 目前只支持|必须是非空字符串|必须是布尔值|必须是对象|参数必须是对象/, 'arg_invalid'],
].map(([make, id]) => {
  const pattern = make()
  pattern.__id = id
  return pattern
})


function flagsUnsupported(result) {
  if (result?.code !== 3) return false
  return UNKNOWN_FLAG.test(`${result.stdout || ''}\n${result.stderr || ''}`)
}

function assertString(value, label) {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw argError(`${label} 必须是非空字符串`, {
      code: 'ARG_INVALID',
      field: label,
      hint: `补上 ${label} 再调用；这属于参数问题，不需要修改最终答复。`,
    })
  }
  return value
}

function assertOptionalString(value, label) {
  if (value === undefined || value === null) return
  assertString(value, label)
}

function assertOptionalBoolean(value, label) {
  if (value === undefined || value === null) return
  if (typeof value !== 'boolean') {
    throw argError(`${label} 必须是布尔值`, { code: 'ARG_INVALID', field: label, hint: `把 ${label} 写成 true/false 或直接不传。` })
  }
}

function assertObject(value, label) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw argError(`${label} 必须是对象`, { code: 'ARG_INVALID', field: label, hint: `把 ${label} 写成 JSON 对象。` })
  }
  return value
}

function isDateString(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const parsed = new Date(`${value}T00:00:00.000Z`)
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
}

function todayInShanghai() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date())
  const value = type => parts.find(part => part.type === type)?.value
  return `${value('year')}-${value('month')}-${value('day')}`
}

function ageInDays(asOf, today) {
  const toUtc = value => {
    const [year, month, day] = value.split('-').map(Number)
    return Date.UTC(year, month - 1, day)
  }
  return Math.round((toUtc(today) - toUtc(asOf)) / 86_400_000)
}

function assertFreshAsOf(asOf, config) {
  const today = todayInShanghai()
  if (asOf > today) {
    throw argError(`asof 不能晚于今天（${today}）`, {
      code: 'ASOF_FUTURE',
      field: 'asof',
      hint: `把 asof 改成不晚于 ${today} 的交易日。`,
    })
  }
  const maxAge = config.data.maxAsOfAgeDays
  const age = ageInDays(asOf, today)
  if (maxAge > 0 && age > maxAge) {
    // session-bd6a64ae：本地库里最新交易日停在 2026-08-14，而系统日期是 12-12，
    // 差 120 天。模型拿到一句「超过时效上限」之后，不知道「最近交易日」到底是
    // 哪天、也不知道去哪里取，于是去读 caliper 源码。这里直接告诉它出路。
    throw argError(
      `asof=${asOf} 距今天 ${age} 天，超过 ${maxAge} 天时效上限；本地数据源的最近交易日不在这个窗口内`,
      {
        code: 'ASOF_STALE',
        field: 'asof',
        hint: [
          `以下三条按顺序试，第一条成功就够了：`,
          `1) 先取近期真实数据：把数据拉到 ${maxAge} 天窗口内（本地库过期就更新它，或用数据源接口补齐），再用那个交易日的 asof 重调；`,
          `2) 如果确实只能拿到 ${asOf} 这类旧数据，就不要为了签个股结论硬凑——改成「整理自 <落盘文件>」并写明「以下数字未经独立复核」，然后直接回答用户的问题，本回合不需要 caliper 收据；`,
          `3) 确实需要放宽时，改插件配置 data.maxAsOfAgeDays（这是宿主/用户改的配置，不是工具参数），改完再重调。`,
          `不要用别的交易日硬套同一批旧数据，也不要反复重试同一个 asof。`,
        ].join('\n'),
      },
    )
  }
}

function resolveInside(workspace, raw, label, allowOutside) {
  const value = assertString(raw, label)
  const resolved = path.resolve(path.isAbsolute(value) ? value : path.join(workspace, value))
  if (!fs.existsSync(resolved)) {
    throw argError(`${label} 不存在：${resolved}`, {
      code: 'PATH_MISSING',
      field: label,
      hint: `先把文件写到工作区里，再传相对路径；不要指向工作区外或不存在的临时文件。`,
    })
  }
  if (!allowOutside) {
    const realWorkspace = fs.realpathSync(workspace)
    const realResolved = fs.realpathSync(resolved)
    const relative = path.relative(realWorkspace, realResolved)
    if (relative.startsWith('..') || path.isAbsolute(relative)) {
      throw argError(`${label} 必须位于工作目录内：${resolved}`, {
        code: 'PATH_OUTSIDE',
        field: label,
        hint: `把 ${label} 指向工作区内的文件（相对路径即可）。`,
      })
    }
  }
  return resolved
}

function validateArgs(args, config) {
  if (args === null || typeof args !== 'object' || Array.isArray(args)) {
    throw argError('参数必须是对象', { code: 'ARG_INVALID', hint: '按工具 schema 传 JSON 对象。' })
  }
  const answer = assertString(args.answer, 'answer')
  const hasVerdict = args.verdict !== undefined && args.verdict !== null
  const hasVerdictPath = args.verdict_path !== undefined && args.verdict_path !== null
  if (hasVerdict === hasVerdictPath) {
    throw argError(
      hasVerdictPath
        ? 'verdict 与 verdict_path 只能二选一：这次两个都传了'
        : 'verdict 与 verdict_path 只能二选一：这次两个都没传',
      {
        code: 'VERDICT_ARG',
        field: 'verdict_path',
        hint: hasVerdictPath
          ? 'verdict_path 已经指向工作区里的 verdict 文件，把内联的 verdict 对象删掉再调用；或反过来只保留 verdict 对象、删掉 verdict_path。不要两个都留。'
          : '传 verdict_path=<工作区内 verdict JSON>，或直接传 verdict=<结论对象>，二选一。',
      },
    )
  }
  if (hasVerdict) assertObject(args.verdict, 'verdict')
  if (hasVerdictPath) assertString(args.verdict_path, 'verdict_path')
  const hasDataPath = args.data_path !== undefined && args.data_path !== null
  const hasSymbol = args.symbol !== undefined && args.symbol !== null
  if (!hasDataPath && !hasSymbol) {
    throw argError('data_path 或 symbol+asof 至少提供一个', {
      code: 'DATA_ARG',
      hint: '要么传 symbol=6位代码 + asof=YYYY-MM-DD 由插件取数，要么传 data_path=<工作区内数据包>。',
    })
  }
  if (hasDataPath && hasSymbol) {
    throw argError('data_path 与 symbol+asof 只能提供一组', {
      code: 'DATA_ARG',
      hint: '删掉其中一组：用插件取数就只留 symbol+asof，用现成数据包就只留 data_path。',
    })
  }
  if (hasDataPath) assertString(args.data_path, 'data_path')
  if (hasDataPath && config.data.mode !== 'path' && !config.data.allowPath) {
    throw new Error('data_path 默认禁止；请传 symbol+asof 由插件构建数据，或显式开启 data.allowPath / data.mode=path')
  }
  if (!hasDataPath) {
    if (config.data.mode !== 'auto') {
      throw argError('data.mode=path 时必须提供 data_path', {
        code: 'DATA_ARG',
        hint: '这个工作区配置成只认现成数据包：传 data_path=<工作区内数据包>。',
      })
    }
    assertString(args.symbol, 'symbol')
    assertString(args.asof, 'asof')
    if (!/^\d{6}$/.test(args.symbol)) {
      throw argError('symbol 必须是 6 位代码', { code: 'ARG_INVALID', field: 'symbol', hint: '例如 600519。' })
    }
    if (isIndexSymbol(args.symbol)) {
      throw argError(
        `symbol ${args.symbol} 是指数代码，不在校验范围：本工具只签 A 股个股日线结论`,
        {
          code: 'INDEX_SYMBOL',
          field: 'symbol',
          hint: [
            `指数（${args.symbol}）结论不签收据：直接回答用户的问题，数字写明「未经独立复核」并列出出处。`,
            'session-e9670ee3 实测：模型曾用 TDX 上证指数别名 999999 写 verdict 过门禁——不要这样做。',
          ].join(' '),
        },
      )
    }
    if (!isDateString(args.asof)) {
      throw argError('asof 必须是有效的 YYYY-MM-DD 日期', { code: 'ARG_INVALID', field: 'asof', hint: '例如 2026-12-11。' })
    }
    assertFreshAsOf(args.asof, config)
  }
  assertOptionalString(args.registry, 'registry')
  if (args.registry && args.registry !== 'cn_equity') {
    throw argError('registry 目前只支持内置 cn_equity；不接受模型提供的路径或自定义口径表', {
      code: 'ARG_INVALID',
      field: 'registry',
      hint: '不传 registry 即可用默认 cn_equity。',
    })
  }
  assertOptionalBoolean(args.allow_degraded, 'allow_degraded')
  return { answer, hasVerdict, hasVerdictPath, hasDataPath }
}

/**
 * 问题相关性（R101）：调用时传了个股 symbol，但最后一条用户消息里既没有该代码、
 * 也没有任何个股方向请求线索（"能不能买/怎么看/分析 XX" 等），且提问明显是大盘/
 * 盘中/境外类泛问 —— 此时给这只个股签结论属于"替用户挑选话题"，直接拒绝。
 *
 * 实测 session-62cffd73 turn1：用户只说「盘中分析」，模型自选工作区默认标的
 * 603738 签了看空结论 ——技术上合规，问题域却被换掉了。
 *
 * 放行条件（满足其一即放行）：
 * - 用户消息含该 symbol；
 * - 用户消息是纯个股问法（含个股方向词/行业词，如"泰晶""怎么看 XX""XX 能买吗"）；
 * - 用户消息含大盘词但**同时**含该 symbol（如"大盘和 603738 都说说"）。
 */
const STOCK_QUESTION_HINT = /(怎么看|如何看|能不能买|能买|可以买|值得买|买入|卖出|加仓|减仓|清仓|止盈|止损|目标价|抄底|走势|前景|点评|分析(一下)?|结论|建议)/

export function questionMismatch(lastUser, symbol) {
  if (typeof lastUser !== 'string' || lastUser.trim().length === 0) return false
  if (lastUser.includes(symbol)) return false
  // 提问里已明确是行情/大盘/盘中/境外类请求，且没有指向任何个股的方向问法
  const marketOnly = /(大盘|指数|上证|深成|创业板|科创|沪深300|中证|北证|两市|市场宽度|板块|行业|外围|外盘|隔夜|美股|港股|纳指|标普|道指|恒指|盘中(分析|快照|数据)?|复盘|趋势如何|泛问)/
  if (!marketOnly.test(lastUser)) return false
  // 提问里若出现个股名/代码/方向问法，视为用户确实在问个股
  if (STOCK_QUESTION_HINT.test(lastUser) && /\d{6}|[\u4e00-\u9fff]{2,6}(科技|电子|半导体|生物|医药|能源|电力|软件)/.test(lastUser)) return false
  return true
}

function reportFailures(report) {
  return Array.isArray(report?.failures) ? report.failures : []
}

function reportSummary(status, failures) {
  return failureSummary(status, failures)
}

function toolDescription(name, answerBinding, dataMode, allowDataPath, maxAsOfAgeDays) {
  const binding = answerBinding === 'section'
    ? `answer 必须以 caliper render 返回的已校验附注块结尾（结论先行：正文在前回答用户问题，块附末尾，中间 --- 分隔；未经校验的推断写明「以下未经校验」）。推荐一次过：在 answer 正文末尾写占位符 {{caliper_block}}，工具会把渲染好的块附到最后、签发绑定成品答复的收据，并返回 canonical_answer（成品全文），原样发出即可，无需二次调用。也可自行嵌块；块不在末尾或缺块时工具返回 ANSWER_MISMATCH 与 canonical 块，按其修正后重试。`
    : answerBinding === 'render'
      ? `answer 必须与 caliper render 的产物规范化后一致；不一致时工具会返回 canonical_answer 和期望哈希，按该文本重试。`
      : answerBinding === 'render-once'
        ? `answer 与 caliper render 产物不一致时，工具会直接返回 canonical_answer 并签发收据；把该文本原样作为最终答复发出即可，无需二次调用。`
        : 'unbound 模式下 answer 只记录调用时的文本，不与 verdict 绑定；该模式不构成答复绑定。'
  const data = dataMode === 'path'
    ? 'data_path 必须指向工作区内已构建的数据包；data.mode=path 下不接受 symbol+asof。'
    : allowDataPath
      ? `优先传 symbol（6 位 A 股代码）与 asof（YYYY-MM-DD）由插件构建数据；确需复用预构建数据时可用 data_path（配置已显式允许）。`
      : `默认只信任插件构建的数据：传 symbol（6 位 A 股代码）与 asof（YYYY-MM-DD），不要传 data_path。`
  const freshness = maxAsOfAgeDays > 0
    ? `asof 不得晚于今天，且最多回看 ${maxAsOfAgeDays} 天；超限会拒绝。`
    : 'asof 不得晚于今天。'
  return [
    `Caliper 结论门禁：在交付 A 股金融结论前，用 ${name} 做一次确定性校验并领取答案收据。`,
    `当前数据与口径仅支持 A 股个股日线；美股、境外指数、A 股指数和盘中结论没有可用数据源，不要用本工具为这些结论背书。指数代码（999999、399xxx、880xxx、000300 等指数段）会被直接拒绝：指数/大盘判断不需要收据，直接回答并列出处即可。`,
    `必须传入将发给用户的最终答复全文 answer；校验通过后该答复才能结束回合。`,
    // 工具是进程级全局注册的，任何工作区都能看到它。activation=project 时只有
    // 带标记的工作区才归门禁管，其余工作区调用会直接返回 NOT_ACTIVE。
    `仅当当前工作区启用了 Caliper（存在 .caliper/enabled 或 Caliper handoff）时才需要调用；未启用的工作区不要调用本工具，直接回答用户即可。`,
    binding,
    'verdict 传结构化结论对象，或 verdict_path 指向工作区内的 Verdict JSON。',
    data,
    freshness,
    'statement 里出现的数字由 G6 数字溯源检查；是否启用由插件配置 tool.provenance 决定，模型不能关闭。',
    '返回 PASS 或允许的 DEGRADED 会生成收据；REFUSED 会作为工具错误返回失败项，必须修改 verdict 后重试。',
    '不要用改写答复文字的方式绕过；答案变了就必须重新调用。',
  ].join('\n')
}

export function createCaliperTool({ config, runtime, receipts, resolveWorkspace, turnOf, appendAudit = null, auditPathFor = null, runCommandImpl = runCommand, budget = null }) {
  const name = config.tool.name
  const provenanceEnabled = config.tool.provenance !== false
  let renderProvenance = null
  const attempts = new Map()

  const nextAttempt = (sessionId, turn) => {
    let perTurn = attempts.get(sessionId)
    if (!perTurn) {
      perTurn = new Map()
      attempts.set(sessionId, perTurn)
    }
    const key = Number.isInteger(turn) && turn > 0 ? turn : 'unknown'
    const count = (perTurn.get(key) || 0) + 1
    perTurn.set(key, count)
    return count
  }

  const recordCheck = async (payload) => {
    if (!appendAudit || !auditPathFor) return
    try {
      await appendAudit(auditPathFor(payload.workspace), {
        ts: new Date().toISOString(),
        plugin: 'caliper-gate',
        event: 'tool-check',
        ...payload,
      })
    } catch {
    }
  }

  const parameters = {
    type: 'object',
    additionalProperties: false,
    properties: {
      answer: { type: 'string', description: '将发给用户的最终答复全文，必须与实际最终消息一致' },
      verdict: { type: 'object', additionalProperties: true, description: VERDICT_SCHEMA_DOC },
      verdict_path: { type: 'string', description: '工作区内 Verdict JSON 路径' },
      data_path: { type: 'string', description: '工作区内数据包 JSON 路径' },
      symbol: { type: 'string', description: '6 位股票代码，用于自动构建数据包' },
      asof: { type: 'string', description: '基准日 YYYY-MM-DD' },
      registry: { type: 'string', description: '口径表名称；目前仅支持默认 cn_equity' },
      allow_degraded: { type: 'boolean', description: '只用于把配置已允许的 DEGRADED 收紧为不放行；不能打开配置关闭的降级' },
    },
    required: ['answer'],
  }

  const outputSchema = {
    type: 'object',
    additionalProperties: false,
    properties: {
      status: { type: 'string' },
      receipt_id: { oneOf: [{ type: 'string' }, { type: 'null' }] },
      answer_sha256: { type: 'string' },
      expected_answer_sha256: { oneOf: [{ type: 'string' }, { type: 'null' }] },
      canonical_answer: { oneOf: [{ type: 'string' }, { type: 'null' }] },
      summary: { type: 'string' },
      failures: { type: 'array', items: { type: 'object', additionalProperties: true } },
      degraded_allowed: { type: 'boolean' },
      tool_attempt: { type: 'number' },
    },
    required: ['status', 'answer_sha256', 'summary', 'failures'],
  }

  async function execute(args, exec) {
    // 激活判定必须在参数校验之前：未启用工作区里的调用往往连 verdict 都没带
    // （session-afee168a 的首次调用就是 `{answer, asof}`），先跑 validateArgs
    // 只会抛「verdict 必须且只能提供一个」，把一个「这里不归门禁管」的场景
    // 变成一条看起来该修的错。
    const workspace = await resolveWorkspace(exec?.agent, exec?.signal)
    const sessionId = String(exec?.agent?.session?.id ?? exec?.agent?.id ?? 'unknown')
    const turn = turnOf(exec?.agent)
    // 工作区激活：`activation: project` 下，未启用的工作区不该走校验流程。
    // session-afee168a（/home/lucas/Analysis，无 .caliper/enabled）实测连跑 5 次
    // 并落了 verified.json 与审计——工具是进程级全局注册的，此前只在回合门禁
    // 里判激活，工具路径漏判。这里直接短路，不写审计、不签发收据。
    if (!workspaceActive(config, workspace, findHandoff(workspace, config.handoffNames))) {
      return {
        status: 'NOT_ACTIVE',
        receipt_id: null,
        answer_sha256: answerSha256(typeof args?.answer === 'string' ? args.answer : ''),
        expected_answer_sha256: null,
        canonical_answer: null,
        summary: `NOT_ACTIVE · 当前工作区未启用 Caliper（缺 ${config.projectMarker} 或 handoff），不需要也不应为此答复签收据；直接回答用户的问题即可`,
        failures: [],
        degraded_allowed: false,
        tool_attempt: 0,
      }
    }
    const parsed = validateArgs(args, config)
    // R101 问题相关性：泛问（大盘/盘中/境外）不给个股签结论。
    if (parsed.hasDataPath === false && args.symbol) {
      const lastUser = lastUserText(exec?.agent)
      if (questionMismatch(lastUser, args.symbol)) {
        throw new Error(
          `R101 问题不匹配：用户的问题是「${lastUser.slice(0, 60)}」，` +
          `属于大盘/盘中/境外类泛问，没有指向 ${args.symbol} 的个股方向请求。` +
          `不要为它签个股结论来通过门禁——直接回答用户的问题；` +
          `涉及未复算数字时在答复开头写明「以下数字未经独立复核」并列出出处即可。`
        )
      }
    }
    let tempDir = null
    const startedAt = Date.now()
    const attempt = nextAttempt(sessionId, turn)

    const applyResult = async (value, extra = {}) => {
      // 回合预算警告（B101）：越过预算仍继续补数，会把墙钟耗在重试上。只告警，
      // 不改 PASS 状态——拦的是「无限重试」，不是「已有结论」。
      const overBudget = budget?.exceeded(sessionId, turn)
      const warnings = overBudget
        ? [{
            rule_id: 'B101',
            claim_idx: null,
            field: 'turn',
            hint: `本回合已越过 ${config.turnBudgetMinutes} 分钟预算。停止补数与冷却重试，按已有读数交付，缺口如实写明，不要再为凑齐全量而 sleep 等待端点恢复。`,
            expected: null,
            actual: Math.round(budget.elapsedMs(sessionId, turn) / 60_000),
          }]
        : []
      const withAttempt = {
        ...value,
        // summary 里显式带出来：PASS / ANSWER_COMPOSED 路径不回放 failures，
        // 只放 failures 的话模型看不到这条纪律。
        summary: overBudget ? `B101 超预算 · ${value.summary}` : value.summary,
        failures: [...(value.failures || []), ...warnings],
        tool_attempt: attempt,
      }
      await recordCheck({
        workspace,
        session_id: sessionId,
        turn,
        attempt,
        status: withAttempt.status,
        answer_sha256: withAttempt.answer_sha256,
        receipt_id: withAttempt.receipt_id,
        degraded_allowed: withAttempt.degraded_allowed,
        failures: (withAttempt.failures || []).slice(0, 12).map(item => item?.rule_id || 'UNKNOWN'),
        duration_ms: Date.now() - startedAt,
        reused_receipt: false,
        ...extra,
      })
      return withAttempt
    }

    try {
      const existing = receipts.get(sessionId, parsed.answer)
      const reusable = Boolean(existing)
        && Number.isInteger(existing.turn)
        && existing.turn === turn
        && sameWorkspace(existing.workspace, workspace)
        && (existing.status === 'PASS'
          || (existing.status === 'DEGRADED' && config.allowDegraded && args.allow_degraded !== false))
      if (reusable) {
        return await applyResult({
          status: existing.status,
          receipt_id: existing.id,
          answer_sha256: existing.answerHash,
          expected_answer_sha256: existing.answerHash,
          canonical_answer: null,
          summary: `${existing.status} · 复用本回合已验证的收据，未重复执行校验`,
          failures: existing.failures || [],
          degraded_allowed: existing.status === 'DEGRADED',
        }, { reused_receipt: true })
      }

      const dataPath = parsed.hasDataPath
        ? resolveInside(workspace, args.data_path, 'data_path', config.tool.allowOutsideWorkspace)
        : null
      const verdictPath = parsed.hasVerdictPath
        ? resolveInside(workspace, args.verdict_path, 'verdict_path', config.tool.allowOutsideWorkspace)
        : null

      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'caliper-dsh-'))
      const reportPath = path.join(tempDir, 'report.json')
      const renderedPath = path.join(tempDir, 'answer.md')
      const finalDataPath = dataPath || path.join(tempDir, 'data.json')
      const finalVerdictPath = verdictPath || path.join(tempDir, 'verdict.json')

      if (parsed.hasVerdict) {
        fs.writeFileSync(finalVerdictPath, JSON.stringify(args.verdict, null, 2), 'utf8')
      }

      if (!parsed.hasDataPath) {
        const invocation = caliperInvocation(runtime, [
          'data', 'build',
          '--symbol', args.symbol,
          '--asof', args.asof,
          '--days', String(config.data.days),
          ...(config.data.tdxZip ? ['--tdx-zip', config.data.tdxZip] : []),
          '-o', finalDataPath,
        ])
        const built = await runCommandImpl(invocation.command, invocation.args, {
          cwd: workspace,
          env: runtime.env,
          signal: exec?.signal,
          timeoutMs: config.timeoutMs,
        })
        if (!built.ok) throw new Error(summarizeProcessFailure(built, 'caliper data build'))
      }

      const invocation = caliperInvocation(runtime, [
        'verify',
        '--verdict', finalVerdictPath,
        '--data', finalDataPath,
        ...(provenanceEnabled ? ['--provenance'] : []),
        '--out', reportPath,
      ])
      const verified = await runCommandImpl(invocation.command, invocation.args, {
        cwd: workspace,
        env: runtime.env,
        signal: exec?.signal,
        timeoutMs: config.timeoutMs,
      })
      if (verified.code === 3 || verified.code === null) {
        throw new Error(summarizeProcessFailure(verified, 'caliper verify'))
      }
      if (!fs.existsSync(reportPath)) throw new Error('caliper verify 没有写出报告')

      const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'))
      const exitStatus = EXIT_STATUS[verified.code] || null
      const reportStatus = typeof report.status === 'string' ? report.status : null
      if (exitStatus && reportStatus && exitStatus !== reportStatus) {
        throw new Error(`caliper verify 退出码 ${verified.code}（${exitStatus}）与报告状态 ${reportStatus} 不一致`)
      }
      const status = reportStatus || exitStatus || 'UNKNOWN'
      const failures = reportFailures(report)
      const allowDegraded = config.allowDegraded && args.allow_degraded !== false
      const summary = reportSummary(status, failures)
      const allowed = status === 'PASS' || (status === 'DEGRADED' && allowDegraded)
      // 校验一出结果就把"复算过的数值"留档，交付物扫描据此判断报告里哪些数字没人算过。
      const effectiveVerdict = parsed.hasVerdict
        ? args.verdict
        : (() => { try { return JSON.parse(fs.readFileSync(finalVerdictPath, 'utf8')) } catch { return null } })()
      if (status === 'PASS' || status === 'DEGRADED') {
        writeVerifiedSnapshot(workspace, effectiveVerdict, report, status, answerSha256(parsed.answer))
      }
      const renderBound = config.answerBinding === 'render' || config.answerBinding === 'render-once' || config.answerBinding === 'section'
      const renderOnce = config.answerBinding === 'render-once'
      const sectionMode = config.answerBinding === 'section'
      // section 模式预占收据号：render 之前 mint，先写进附注块，签发时复用。
      const sectionReceiptId = sectionMode ? randomUUID() : null
      let canonicalAnswer = null
      let expectedHash = null
      let composedAnswer = null
      // render-once：模型答复与 render 产物不一致时，不逼它二次调用，而是直接
      // 把 canonical_answer 作为最终答复下发、并签发绑定该文本的收据。模型把
      // canonical_answer 原样发出后，turn-stopping 用最终消息哈希命中收据即放行。
      let rewritten = false

      if (allowed && renderBound) {
        const runRender = async (withProvenance) => {
          const renderInvocation = caliperInvocation(runtime, [
            'render',
            '--verdict', finalVerdictPath,
            '--data', finalDataPath,
            ...(withProvenance ? ['--provenance'] : []),
            ...(sectionMode
              ? [
                  '--mode', 'section',
                  '--source', parsed.hasDataPath ? '指定数据包' : '插件取数构建',
                  // 预占式收据：id 先进附注块，签发时复用同一 id，答复与台账对得上。
                  '--receipt', sectionReceiptId,
                ]
              : []),
            '-o', renderedPath,
          ])
          return runCommandImpl(renderInvocation.command, renderInvocation.args, {
            cwd: workspace,
            env: runtime.env,
            signal: exec?.signal,
            timeoutMs: config.timeoutMs,
          })
        }

        const wantsProvenance = provenanceEnabled && renderProvenance !== false
        let rendered = await runRender(wantsProvenance)
        if (wantsProvenance && flagsUnsupported(rendered)) {
          renderProvenance = false
          rendered = await runRender(false)
        } else if (wantsProvenance && rendered.code !== 3 && rendered.code !== null) {
          renderProvenance = true
        }

        if (rendered.code === 3 || rendered.code === null) {
          throw new Error(summarizeProcessFailure(rendered, 'caliper render'))
        }
        if (!fs.existsSync(renderedPath)) throw new Error('caliper render 没有写出最终答复')
        canonicalAnswer = fs.readFileSync(renderedPath, 'utf8')
        expectedHash = answerSha256(canonicalAnswer)
        const expectedCode = status === 'PASS' ? 0 : 1
        if (rendered.code !== expectedCode) {
          throw new Error(`caliper render 退出码 ${rendered.code} 与 verify 状态 ${status} 不一致；旧版 render 不支持 --provenance 时只允许 PASS，DEGRADED 必须升级 render`)
        }
        if (sectionMode) {
          if (hasBlockPlaceholder(parsed.answer)) {
            composedAnswer = composeSectionAnswer(parsed.answer, canonicalAnswer)
          } else if (!answerContainsSection(parsed.answer, canonicalAnswer)) {
            return applyResult({
            status: 'ANSWER_MISMATCH',
            receipt_id: null,
            answer_sha256: answerSha256(parsed.answer),
            expected_answer_sha256: expectedHash,
            canonical_answer: canonicalAnswer,
            summary: 'ANSWER_MISMATCH · 最终答复未以 caliper render 的已校验附注块结尾（结论先行、块附末尾）',
              failures: [sectionBindingFailure(canonicalAnswer, parsed.answer)],
              degraded_allowed: false,
            }, { binding: 'section', data_source: parsed.hasDataPath ? 'path' : 'build' })
          }
        } else if (!answersEqual(parsed.answer, canonicalAnswer)) {
          if (!renderOnce) {
            return applyResult({
              status: 'ANSWER_MISMATCH',
              receipt_id: null,
              answer_sha256: answerSha256(parsed.answer),
              expected_answer_sha256: expectedHash,
              canonical_answer: canonicalAnswer,
              summary: 'ANSWER_MISMATCH · 最终答复与 caliper render 产物不一致',
              failures: [answerBindingFailure(canonicalAnswer, parsed.answer)],
              degraded_allowed: false,
            }, { binding: 'render', data_source: parsed.hasDataPath ? 'path' : 'build' })
          }
          rewritten = true
        }
      }

      let receipt = null
      if (allowed) {
        receipt = receipts.issue({
          id: sectionMode ? sectionReceiptId : undefined,
          sessionId,
          workspace,
          turn,
          answer: sectionMode ? (composedAnswer ?? parsed.answer) : (canonicalAnswer ?? parsed.answer),
          status,
          failures,
        })
      }

      if (rewritten) {
        // 一次成型：收据已绑定 canonical_answer，把该文本连同收据一起下发。
        return applyResult({
          status: 'ANSWER_REWRITTEN',
          receipt_id: receipt?.id ?? null,
          answer_sha256: answerSha256(parsed.answer),
          expected_answer_sha256: expectedHash,
          canonical_answer: canonicalAnswer,
          summary: 'ANSWER_REWRITTEN · 已用 caliper render 产物替换最终答复，收据已签发；请将 canonical_answer 原样作为最终答复发出',
          failures: [answerBindingFailure(canonicalAnswer, parsed.answer)],
          degraded_allowed: status === 'DEGRADED' && allowDegraded,
        }, {
          binding: 'render-once',
          data_source: parsed.hasDataPath ? 'path' : 'build',
          receipt_status: receipt ? status : null,
        })
      }

      if (composedAnswer !== null) {
        return applyResult({
          status: 'ANSWER_COMPOSED',
          receipt_id: receipt?.id ?? null,
          answer_sha256: answerSha256(composedAnswer),
          expected_answer_sha256: answerSha256(composedAnswer),
          canonical_answer: composedAnswer,
          summary: 'ANSWER_COMPOSED · 已把校验附注块附在答复末尾（占位符已移除，正文在前、块在后），收据绑定成品答复；请将 canonical_answer 原样作为最终答复发出',
          failures: [],
          degraded_allowed: status === 'DEGRADED' && allowDegraded,
        }, {
          binding: 'section-compose',
          data_source: parsed.hasDataPath ? 'path' : 'build',
          receipt_status: receipt ? status : null,
        })
      }

      return applyResult({
        status,
        receipt_id: receipt?.id ?? null,
        answer_sha256: answerSha256(parsed.answer),
        expected_answer_sha256: expectedHash,
        canonical_answer: null,
        summary,
        failures,
        degraded_allowed: status === 'DEGRADED' && allowDegraded,
      }, {
        binding: config.answerBinding,
        data_source: parsed.hasDataPath ? 'path' : 'build',
        receipt_status: receipt ? status : null,
      })
    } finally {
      if (tempDir) {
        try { fs.rmSync(tempDir, { recursive: true, force: true }) } catch {}
      }
    }
  }

/**
 * 从工具失败结果里还原「参数问题」并给出可执行的下一步。
 *
 * 返回 null 表示这不是参数问题（真正的 verify/render 失败、进程失败等），
 * 交给原路径按校验失败处理——那类失败才需要改 verdict。
 */
function describeArgFailure(result) {
  const raw = Array.isArray(result?.content)
    ? result.content.map(item => (item && typeof item.text === 'string' ? item.text : '')).join('\n')
    : ''
  const text = String(raw || result?.error?.message || '').trim()
  if (text.length === 0) return null
  const match = ARG_FAILURE_PATTERNS.find(pattern => pattern.test(text))
  if (!match) return null
  const hint = ARG_FAILURE_HINTS[match.__id] || ''
  return [
    'Caliper 参数问题（不是校验未通过，不计入答复重试次数）。',
    `原因：${text.split('\n')[0]}`,
    hint,
    '下一步：按上面的说明改参数后重新调用；不要改写最终答复，也不要继续翻 caliper 源码找绕法。',
    '如果这条路走不通（例如数据源就是没有窗口内的交易日），就直接交付带披露的答复——不需要 caliper 收据。',
  ].filter(Boolean).join('\n')
}

  function postExecute(exec, result, next) {
    return next().then((decision) => {
      if (decision?.kind === 'block') return decision
      if (exec.name !== name) return decision
      if (result.isError) {
        // 参数/前置条件错误不是「最终答复没通过校验」，不该按答复重试计分。
        // session-bd6a64ae：两次调用都失败在参数层（verdict 二选一、asof 过期），
        // 模型只看到一行 `Error:`，既不知道这类错误不占答复重试次数，也不知道
        // 该换什么参数，于是转去读 caliper 源码、把回合拖到 436 步。
        // 这里把它改写成「参数问题 + 下一次怎么填」，并明确不追加重试计数。
        const argFailure = describeArgFailure(result)
        if (argFailure) return { kind: 'accept', content: [textBlock(argFailure)] }
        return decision
      }
      const value = result.value
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        return {
          kind: 'block',
          feedback: [textBlock(formatToolBlock({
            status: 'MALFORMED_RESULT',
            failures: [{ rule_id: 'R002', hint: '工具返回了非对象结果，按失败关闭。' }],
            attempt: 1,
            maxAttempts: config.maxAttempts,
            toolName: name,
          }))],
          info: { name: 'CaliperGateError', code: 'CALIPER_TOOL_MALFORMED' },
        }
      }
      // 未启用工作区：不是失败，只是本工具在这里没有管辖权。必须 accept，
      // 否则模型会被打回、反复重试一个根本不需要的收据。
      if (value.status === 'NOT_ACTIVE') {
        return { kind: 'accept', content: [textBlock(formatResult(value))] }
      }
      const allowDegraded = value.degraded_allowed === true
      const hasReceipt = typeof value.receipt_id === 'string' && value.receipt_id.length > 0
      const missingReceipt = (value.status === 'PASS' || (value.status === 'DEGRADED' && allowDegraded))
        && !hasReceipt
      if (missingReceipt) {
        const attempt = Number.isInteger(value.tool_attempt) ? value.tool_attempt : 1
        return {
          kind: 'block',
          feedback: [textBlock(formatToolBlock({
            status: 'PASS_WITHOUT_RECEIPT',
            failures: [{ rule_id: 'R001', hint: '工具返回了放行状态却没有签发收据，按失败关闭。' }],
            attempt,
            maxAttempts: config.maxAttempts,
            toolName: name,
          }))],
          info: { name: 'CaliperGateError', code: 'CALIPER_RECEIPT_MISSING' },
        }
      }
      if (value.status === 'PASS') return decision
      if (value.status === 'DEGRADED' && allowDegraded) {
        return { kind: 'accept', content: [textBlock(formatResult(value))] }
      }
      if (value.status === 'ANSWER_COMPOSED' && hasReceipt) {
        return {
          kind: 'accept',
          content: [textBlock(formatComposed(value))],
        }
      }
      if (value.status === 'ANSWER_REWRITTEN' && hasReceipt) {
        // render-once：收据已签发并绑定 canonical_answer。把该文本作为工具结果
        // 回给模型，附一句"原样发出"，模型照发后 turn-stopping 用哈希命中收据。
        return {
          kind: 'accept',
          content: [textBlock(formatRewritten(value))],
        }
      }
      const attempt = Number.isInteger(value.tool_attempt) ? value.tool_attempt : 1
      if (config.mode === 'observe') {
        return { kind: 'accept', content: [textBlock(formatToolBlock({
          status: value.status,
          failures: value.failures,
          attempt,
          maxAttempts: config.maxAttempts,
          observe: true,
          toolName: name,
          canonicalAnswer: value.canonical_answer,
          expectedHash: value.expected_answer_sha256,
          sectionMode: config.answerBinding === 'section',
        }))] }
      }
      return {
        kind: 'block',
        feedback: [textBlock(formatToolBlock({
          status: value.status,
          failures: value.failures,
          attempt,
          maxAttempts: config.maxAttempts,
          toolName: name,
          canonicalAnswer: value.canonical_answer,
          expectedHash: value.expected_answer_sha256,
          sectionMode: config.answerBinding === 'section',
        }))],
        info: { name: 'CaliperGateError', code: `CALIPER_${value.status || 'FAILED'}` },
      }
    })
  }

  const definition = {
    name,
    description: toolDescription(name, config.answerBinding, config.data.mode, config.data.allowPath, config.data.maxAsOfAgeDays),
    parameters,
    output: {
      schema: outputSchema,
      render(_args, value) {
        return [textBlock(formatResult(value))]
      },
    },
    timeoutMs: config.timeoutMs * 3 + 1_000,
    execute,
  }

  if (config.tool.deferLoading) definition.deferLoading = true

  const resetTurn = (sessionId, turn) => {
    const perTurn = attempts.get(sessionId)
    if (!perTurn) return
    perTurn.delete(Number.isInteger(turn) && turn > 0 ? turn : 'unknown')
    if (perTurn.size === 0) attempts.delete(sessionId)
  }

  const resetSession = (sessionId) => {
    attempts.delete(sessionId)
  }

  return { definition, postExecute, resetTurn, resetSession }
}
