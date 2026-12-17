/**
 * 回合内空转检测。
 *
 * ## 为什么需要它
 *
 * session-bd6a64ae 的一次「今日复盘」花掉 436 步 / ~30 分钟：模型从 step 18 起
 * 反复执行两条**完全相同**的 bash 命令（`select * from account_intraday limit 3`
 * 与 `select * from lcer_score`），192 次；这两条命令的返回一条是 `(no output)`、
 * 一条是同一份 lcer_score 行。整轮里 caliper_check 只被调 2 次，两次都是参数错。
 *
 * 命中路径：
 * - `caliper-gate` 只看 `agent/turn-stopping`，也就是「回合想结束」那一刻；模型
 *   不打算结束就不用过闸，于是循环完全没有对手。
 * - 宿主的 `repeat-tool-reminder`（阈值 3/5/8）只**追加提醒**、不阻断，而且只
 *   认「同一 tool + 完全相同的参数」。模型换一行注释、换个 limit 数字就绕过。
 *
 * ## 它做什么
 *
 * 在 `tools/post-execute` 上按「调用指纹 + 结果指纹」数重复：
 * 1. 同一指纹在滑动窗口内出现 `softLimit` 次 → 在工具结果里追加一条提醒（不阻断）；
 * 2. 继续涨到 `hardLimit` 次 → 直接判本次调用失败并给出「换做法 / 收尾」指令；
 * 3. 单回合累计重复次数到达 `turnBudget` → 判回合空转，按失败关闭；
 * 4. 回合 wall-clock 超过 `budget`（若传入）→ 无论是否重复，直接关闭。
 *
 * 只认确定性信号，不做语义猜测：命令被规范化（去掉空白、行尾分号），
 * 结果被截断到固定长度算哈希。
 *
 * ## v0.19.4 加固（修复四个旁路）
 *
 * - **交替/循环模式**：旧版用 streak（连续计数），A,B,A,B 交替时每次 count=1，
 *   永远不触发。改为滑动窗口（最近 WINDOW 次调用），数窗口内同指纹出现次数，
 *   连续和交替都能捕获。
 * - **相同错误循环**：旧版 isError 直接放行，假设「错误会让模型换做法」——
 *   这只是假设，不是保证。同一调用 + 同一错误文本也是空转，现在参与计数。
 * - **turn 缺失**：旧版 turn=null 时整个防护禁用。改为落入 session 级
 *   'no-turn' 桶，仍然计数（fail-closed）。
 * - **时间预算只在收尾触发**：旧版 budget.exceeded 只在 gate.js turn-stopping
 *   检查；模型不结束回合就永远不触发。现在 postExecute 也检查 budget，
 *   超时直接 halt，不等模型主动收尾。
 */

const PREVIEW_CHARS = 240
const RESULT_HASH_CHARS = 2048
const WINDOW = 24

/** 规范化字符串参数的正文：空白折叠、去掉行尾分号。 */
function normalizeText(value) {
  return String(value)
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/\s*;+\s*$/gm, '')
    .trim()
}

/**
 * 规范化一条工具调用，得到稳定的指纹键。
 *
 * 注意作用对象：命令正文在参数对象**里面**，所以规范化必须先递归到叶子字符串
 * 再做，直接对 JSON 文本做会把 `"command":"ls -la;"` 末尾那个分号当成「行尾」，
 * 于是同一命令的两种写法算出两个指纹——正是要让循环检测拦住的那种差异。
 */
export function callFingerprint(name, args) {
  const tool = String(name || 'unknown')
  const walk = (value) => {
    if (typeof value === 'string') return normalizeText(value)
    if (Array.isArray(value)) return value.map(walk)
    if (value !== null && typeof value === 'object') {
      const sorted = {}
      for (const key of Object.keys(value).sort()) sorted[key] = walk(value[key])
      return sorted
    }
    return value
  }
  let body
  if (typeof args === 'string') {
    body = normalizeText(args)
  } else {
    try {
      body = JSON.stringify(walk(args ?? {}))
    } catch {
      body = normalizeText(String(args))
    }
  }
  return `${tool}::${body}`
}

/** 规范化一次工具结果，用来判断「这次拿到的和上次是不是同一份」。 */
export function resultFingerprint(text) {
  const value = String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, RESULT_HASH_CHARS)
  let hash = 0x811c9dc5
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return `${value.length}:${hash.toString(16)}`
}

function preview(fingerprint) {
  const [, body = ''] = fingerprint.split('::')
  return body.length > PREVIEW_CHARS ? `${body.slice(0, PREVIEW_CHARS - 1)}…` : body
}

function resultText(result) {
  if (!result) return ''
  if (Array.isArray(result.content)) {
    return result.content
      .map(item => (item && typeof item.text === 'string' ? item.text : JSON.stringify(item)))
      .join('\n')
  }
  if (typeof result.content === 'string') return result.content
  if (typeof result.value === 'string') return result.value
  if (result.value !== undefined) {
    try { return JSON.stringify(result.value) } catch { return String(result.value) }
  }
  if (result.error) return String(result.error?.message ?? result.error)
  return ''
}

/**
 * @param {object} options
 * @param {{softLimit:number, hardLimit:number, turnBudget:number}} options.config
 *   三个阈值都按「重复次数」计：soft 只提醒，hard 判单次失败，turnBudget 判回合空转。
 * @param {(payload:object)=>Promise<void>} [options.onEvent] 留痕回调（写审计）。
 * @param {{exceeded:(sessionId:string,turn:any)=>boolean, elapsedMs:(sessionId:string,turn:any)=>number}} [options.budget]
 *   可选 wall-clock 预算；超时时 postExecute 直接 halt，不等模型主动收尾。
 */
export function createLoopGuard({ config, onEvent = null, budget = null } = {}) {
  const softLimit = Math.max(2, Number(config?.softLimit ?? 4))
  const hardLimit = Math.max(softLimit + 1, Number(config?.hardLimit ?? 8))
  const turnBudget = Math.max(hardLimit, Number(config?.turnBudget ?? 24))

  // key: `${sessionId}#${turn}` → { window: string[], total: number, blocked: number }
  const state = new Map()
  const keyOf = (sessionId, turn) => `${sessionId}#${turn ?? 'no-turn'}`

  const stateFor = (sessionId, turn) => {
    const key = keyOf(sessionId, turn)
    let entry = state.get(key)
    if (!entry) {
      entry = { window: [], total: 0, blocked: 0 }
      state.set(key, entry)
    }
    return entry
  }

  /**
   * 观察一次已完成的工具调用。
   *
   * 滑动窗口计数：同一「调用+结果」指纹在最近 WINDOW 次调用中出现的次数。
   * 连续重复和交替循环（A,B,A,B）都能捕获。结果变化 → 指纹不同 → 不计入。
   *
   * @returns {{action:'pass'|'remind'|'block'|'halt', count:number, total:number, text:string}}
   */
  const observe = (sessionId, turn, { name, args, result }) => {
    const entry = stateFor(sessionId, turn)
    const call = callFingerprint(name, args)
    const outcome = resultFingerprint(resultText(result))
    const combined = `${call}||${outcome}`

    entry.window.push(combined)
    if (entry.window.length > WINDOW) entry.window.shift()
    let count = 0
    for (const fp of entry.window) {
      if (fp === combined) count += 1
    }

    let total = entry.total
    if (count > 1) {
      total += 1
      entry.total = total
    }

    if (count >= hardLimit) {
      entry.blocked += 1
      return {
        action: total >= turnBudget ? 'halt' : 'block',
        count,
        total,
        text: [
          `循环检测：这条工具调用在最近 ${WINDOW} 次调用中已经是第 ${count} 次拿到完全相同的结果，判本次调用失败。`,
          `调用：${preview(call)}`,
          '它没有带来新信息。下一步必须换做法之一：',
          '1) 换参数或换工具（换表、换字段、加过滤条件），让结果真的变化；',
          '2) 如果"没有数据"本身就是答案，把它写进结论并收尾；',
          '3) 如果缺的是外部数据（近期行情等），如实说明缺口，交付已知部分，不要为它空转。',
          total >= turnBudget
            ? `本回合已累计 ${total} 次重复调用，达到空转上限，门禁将关闭本回合。`
            : `本回合已累计 ${total} 次重复调用（上限 ${turnBudget}）。`,
        ].join('\n'),
      }
    }

    if (count >= softLimit) {
      return {
        action: 'remind',
        count,
        total,
        text: `循环提醒：这条调用与结果在最近 ${WINDOW} 次调用中已重复 ${count} 次。结果没有变化——先分析已有结果，再决定要不要换参数，不要重复同一条命令。`,
      }
    }

    return { action: 'pass', count, total, text: '' }
  }

  const wrapResult = (result, notice) => {
    if (!notice) return result
    const block = { type: 'text', text: notice }
    const content = Array.isArray(result?.content)
      ? [...result.content, block]
      : [{ type: 'text', text: resultText(result) }, block]
    return { ...result, content }
  }

  /** tools/post-execute 钩子。 */
  const postExecute = async (exec, result, next) => {
    const decision = await next()
    if (decision?.kind === 'block') return decision
    const sessionId = String(exec?.agent?.session?.id ?? exec?.agent?.id ?? 'unknown')
    const turn = exec?.turn ?? exec?.agent?.turn ?? null

    // 时间预算兜底：模型不主动收尾时，超时也要关闭回合。
    if (budget && budget.exceeded(sessionId, turn)) {
      const minutes = Math.round(budget.elapsedMs(sessionId, turn) / 60_000)
      const error = new Error(
        `Caliper 循环防护：本回合已运行 ${minutes} 分钟，越过 wall-clock 预算，按失败关闭。` +
        '不再等待模型主动收尾。请在本回合之外修好数据/结论，再开新回合。',
      )
      error.name = 'CaliperLoopError'
      error.code = 'CALIPER_LOOP_BUDGET'
      throw error
    }

    // turn 缺失时落入 session 级 'no-turn' 桶，仍然计数（fail-closed）。
    // 相同错误也参与计数：同一调用 + 同一错误文本 = 没有新信息。
    let args = exec?.arguments
    if (typeof args === 'string') {
      try { args = JSON.parse(args) } catch { /* 原样按字符串处理 */ }
    }
    const seen = observe(sessionId, turn, { name: exec?.name, args, result })

    if (seen.action === 'pass') return decision
    if (onEvent) {
      try {
        await onEvent({
          agent: exec?.agent,
          session_id: sessionId,
          turn,
          tool: exec?.name,
          action: seen.action,
          repeat: seen.count,
          turn_total: seen.total,
          soft_limit: softLimit,
          hard_limit: hardLimit,
          turn_budget: turnBudget,
          call: preview(callFingerprint(exec?.name, args)),
        })
      } catch {
      }
    }

    if (seen.action === 'remind') {
      return { kind: 'accept', content: [wrapResult(result, seen.text)] }
    }

    if (seen.action === 'block') {
      return {
        kind: 'block',
        feedback: [wrapResult(result, seen.text)],
        info: { name: 'CaliperLoopError', code: 'CALIPER_LOOP_BLOCK' },
      }
    }

    // halt：回合已空转。用 throw 让宿主把本回合按错误收敛，而不是再 steer 一轮。
    const error = new Error(seen.text)
    error.name = 'CaliperLoopError'
    error.code = 'CALIPER_LOOP_HALT'
    throw error
  }

  const resetTurn = (sessionId, turn) => {
    state.delete(keyOf(sessionId, turn))
  }

  const resetSession = (sessionId) => {
    for (const key of [...state.keys()]) {
      if (key.startsWith(`${sessionId}#`)) state.delete(key)
    }
  }

  return { postExecute, resetTurn, resetSession, observe, limits: { softLimit, hardLimit, turnBudget } }
}