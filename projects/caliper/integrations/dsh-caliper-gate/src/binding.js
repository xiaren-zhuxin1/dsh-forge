import { answerSha256, normalizeAnswer } from './answer.js'

// 占位符字面量。注意：系统提示词段会被 DSH 做 {{name}} 插值，段文本里出现
// 未注册的 {{caliper_block}} 会让整个插件在装配阶段抛错、拖垮会话（v0.18 事故：
// unknown prompt variable "{{caliper_block}}" in section "tool:caliper-gate"）。
// 因此 prompt.js 生成的段文本必须用 interpolate:false 注册；工具描述与模型
// answer 里的契约不变，仍是 BLOCK_PLACEHOLDER。
export const BLOCK_PLACEHOLDER = '{{caliper_block}}'

/** 两区契约的分隔线：正文在前（结论先行），校验附注块固定附在答复末尾。 */
export const SECTION_SEPARATOR = '---'

export function hasBlockPlaceholder(answer) {
  return typeof answer === 'string' && answer.includes(BLOCK_PLACEHOLDER)
}

/**
 * 版式 v5：占位符只作「这里是正文结尾」的标记，位置无效。
 * 占位符（可能有多个）一律移除，附注块统一追加到答复末尾，
 * 前面加分隔线——正文永远不会被块打断。
 */
export function composeSectionAnswer(answer, canonical) {
  const prose = String(answer).split(BLOCK_PLACEHOLDER).join('')
  // 占位符两侧各带空行时，移除会留下 3+ 连续换行的空洞；收敛成单个空行。
  const body = normalizeAnswer(prose).replace(/\n{3,}/g, '\n\n')
  return `${body}\n\n${SECTION_SEPARATOR}\n\n${normalizeAnswer(canonical)}`
}

export function answersEqual(left, right) {
  return normalizeAnswer(left) === normalizeAnswer(right)
}

/**
 * 结论先行的落点校验：正文在前回答用户问题，附注块必须是答复的结尾。
 * 块插在正文中间（旧版式）不再放行。
 */
export function answerContainsSection(answer, canonical) {
  const block = normalizeAnswer(canonical)
  if (!block) return false
  return normalizeAnswer(answer).endsWith(block)
}

export function answerBindingFailure(canonicalAnswer, actualAnswer) {
  return {
    rule_id: 'A001',
    claim_idx: null,
    field: 'answer',
    hint: '最终答复必须与 caliper render 的产物规范化后一致，不能摘要、改写或追加说明。',
    expected: answerSha256(canonicalAnswer),
    actual: answerSha256(actualAnswer),
  }
}

export function sectionBindingFailure(canonicalAnswer, actualAnswer) {
  return {
    rule_id: 'A002',
    claim_idx: null,
    field: 'answer',
    hint: '最终答复必须以 caliper render 的已校验附注块结尾（逐字嵌入、一字不改；结论在正文、块附末尾，正文与块之间用 --- 分隔）；块外正常回答用户问题，未经校验的推断写明「以下未经校验」。',
    expected: answerSha256(canonicalAnswer),
    actual: answerSha256(actualAnswer),
  }
}
