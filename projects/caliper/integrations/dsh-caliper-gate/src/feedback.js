function compact(text, limit = 220) {
  const value = String(text ?? '').replace(/\s+/g, ' ').trim()
  return value.length > limit ? `${value.slice(0, limit - 1)}…` : value
}

function valueOf(value, limit = 120) {
  if (value === undefined || value === null) return ''
  return compact(String(value), limit)
}

export function formatFailure(failure) {
  const where = failure?.claim_idx === null || failure?.claim_idx === undefined
    ? '全局'
    : `claim[${failure.claim_idx}]`
  const field = failure?.field ? `.${failure.field}` : ''
  const rule = failure?.rule_id || 'UNKNOWN'
  const hint = compact(failure?.hint || '未提供修复提示', 260)
  const expected = valueOf(failure?.expected) ? ` 期望 ${valueOf(failure.expected)}` : ''
  const actual = valueOf(failure?.actual) ? ` 实际 ${valueOf(failure.actual)}` : ''
  return `${rule} ${where}${field}: ${hint}${expected}${actual}`
}

export function formatFailures(failures, limit = 8) {
  const list = Array.isArray(failures) ? failures : []
  const lines = list.slice(0, limit).map(formatFailure)
  if (list.length > limit) lines.push(`…另有 ${list.length - limit} 项`)
  return lines.join('\n')
}

export function failureSummary(status, failures) {
  const list = Array.isArray(failures) ? failures : []
  const head = `${status} · ${list.length} 个失败项`
  if (list.length === 0) return head
  return `${head}\n${formatFailures(list, 3)}`
}

export function formatToolBlock({
  status,
  failures,
  attempt,
  maxAttempts,
  observe = false,
  toolName = 'caliper_check',
  canonicalAnswer = null,
  expectedHash = null,
  sectionMode = false,
}) {
  const list = Array.isArray(failures) ? failures : []
  const head = observe
    ? `Caliper 观察模式：${status}，本次不阻断。`
    : `Caliper 校验未通过（${status}，第 ${attempt}/${maxAttempts} 次）。`
  const overLimit = !observe && attempt > maxAttempts
    ? '\n本次已超过重试上限：再提交相同内容不会改变结果，必须先修改 verdict/data。'
    : ''
  const body = list.length > 0 ? `\n${formatFailures(list)}` : ''
  const binding = canonicalAnswer
    ? sectionMode
      ? `\n\n最终答复必须以下列已校验附注块结尾（逐字嵌入、一字不改；结论在正文，块附末尾，正文与块之间用 --- 分隔${expectedHash ? `，块 SHA-256 ${expectedHash}` : ''}）：\n<canonical_answer>\n${String(canonicalAnswer).trimEnd()}\n</canonical_answer>`
      : `\n\n最终答复必须与以下 caliper render 产物规范化后一致${expectedHash ? `（SHA-256 ${expectedHash}）` : ''}：\n<canonical_answer>\n${String(canonicalAnswer).trimEnd()}\n</canonical_answer>`
    : ''
  const tail = observe
    ? ''
      : canonicalAnswer
      ? sectionMode
        ? `\n请把该块附在最终答复末尾（正文保持结论先行，不要复述块内内容），然后重新调用 ${toolName}；不要摘要、改写或删减该块。`
        : `\n请把 canonical_answer 的全文原样作为最终答复，并重新调用 ${toolName}；不要摘要、改写、追加说明或删除段落。`
      : `\n请修改 verdict/data 后重新调用 ${toolName}；不要改写最终答复来绕过校验。PASS 前该工具结果视为失败。`
  return `${head}${body}${binding}${overLimit}${tail}`
}

export function formatSteer({ reason, failures, attempt, maxAttempts, answerHash, hasHandoff, repeat = 1, toolName = 'caliper_check', dataMode = 'auto', allowDataPath = false, openDomain = false, downgrade = false, nextText = '' }) {
  const list = Array.isArray(failures) ? failures : []
  const body = list.length > 0 ? `\n失败项：\n${formatFailures(list)}` : ''
  const hash = answerHash ? `\n最终答复 SHA-256：${answerHash}` : ''
  if (downgrade) {
    return `[Caliper 门禁] 本次回合不能结束。\n原因：${reason}${body}${hash}\n同一答复已连续 ${repeat} 次未通过，这是最后一次机会。\n请改用降级答复：只保留可复算的事实与数据出处，删除方向性判断，推断段以「以下未经校验」开头；或修正 verdict 的字段引用、断言阈值、证据来源后重新调用 ${toolName}。再原样重复将直接终止本回合。`
  }
  const dataInput = dataMode === 'path' || allowDataPath
    ? 'data_path'
    : 'symbol + asof（由插件构建数据）'
  const next = nextText
    ? `\n下一步：${nextText}`
    : openDomain
      ? '\n下一步：直接回答用户的问题，在答复开头写明「以下数字未经独立复核」并列出出处（落盘文件或取数渠道）。不需要个股 verdict，也不要编造个股结论来通过门禁。'
      : hasHandoff
        ? '\n请按失败项修正 handoff 指向的 verdict/data，重新运行 caliper verify/render；未通过前不得结束回合。\n顺序：取数（需要时）→ 写 verdict → render/verify → 再输出长文。'
        : `\n下一步：调用 ${toolName}，传入 answer=上面最终答复的全文、verdict_path 与 ${dataInput}；返回 PASS 后再结束回合。若还没有结构化结论，先按 Verdict schema 写 verdict.json。不要改写答复来绕过校验。\n顺序：取数（需要时）→ 写 verdict → 过闸 → 再输出长文/报告；反过来做只会被打回重来。`
  const repeated = repeat > 1
    ? `\n注意：这份答复已是连续第 ${repeat} 次未通过。只改措辞不会通过，必须改 verdict 的字段引用、断言阈值或证据来源。`
    : ''
  return `[Caliper 门禁] 本次回合不能结束。\n原因：${reason}${body}${hash}${repeated}\n第 ${attempt}/${maxAttempts} 次拦截。${next}`
}

export function formatResult(value) {
  const status = value?.status || 'UNKNOWN'
  const receipt = value?.receipt_id ? ` · receipt ${String(value.receipt_id).slice(0, 8)}` : ''
  const failures = Array.isArray(value?.failures) ? value.failures.length : 0
  return `Caliper ${status}${receipt} · ${failures} 个失败项\n${value?.summary || ''}`.trim()
}

/**
 * render-once 的 ANSWER_REWRITTEN：把 canonical_answer 原样回给模型，
 * 让模型直接把它作为最终答复发出。收据已绑定该文本，发出即命中。
 */
export function formatRewritten(value) {
  const receipt = value?.receipt_id ? ` · receipt ${String(value.receipt_id).slice(0, 8)}` : ''
  const canonical = typeof value?.canonical_answer === 'string' ? value.canonical_answer : ''
  return [
    `Caliper ANSWER_REWRITTEN${receipt} · 收据已签发`,
    '你的答复与 caliper render 产物不一致，已用 render 产物替换。请把下面这段原文作为最终答复原样发出，不要改写、摘要或追加说明：',
    '',
    canonical,
  ].join('\n').trim()
}

export function formatComposed(value) {
  const receipt = value?.receipt_id ? ` · receipt ${String(value.receipt_id).slice(0, 8)}` : ''
  const canonical = typeof value?.canonical_answer === 'string' ? value.canonical_answer : ''
  return [
    `Caliper ANSWER_COMPOSED${receipt} · 收据已签发`,
    '校验附注块已附在成品答复末尾（你的正文在前、块在后，占位符已移除），收据绑定下面这份成品答复。请把它原样作为最终答复发出，不要改写、摘要或在末尾追加说明：',
    '（发出前不要再做任何清理或润色——用 bash/编辑器处理这段文本会让收据哈希失配，回合会被门禁硬停。）',
    '',
    canonical,
  ].join('\n').trim()
}
