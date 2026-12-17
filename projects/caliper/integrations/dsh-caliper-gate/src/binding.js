import { answerSha256, normalizeAnswer } from './answer.js'

// 占位符字面量。注意：系统提示词段会被 DSH 做 {{name}} 插值，段文本里出现
// 未注册的 {{caliper_block}} 会让整个插件在装配阶段抛错、拖垮会话（v0.18 事故：
// unknown prompt variable "{{caliper_block}}" in section "tool:caliper-gate"）。
// 因此 prompt.js 生成的段文本必须用 interpolate:false 注册；工具描述与模型
// answer 里的契约不变，仍是 BLOCK_PLACEHOLDER。
export const BLOCK_PLACEHOLDER = '{{caliper_block}}'

export function hasBlockPlaceholder(answer) {
  return typeof answer === 'string' && answer.includes(BLOCK_PLACEHOLDER)
}

export function composeSectionAnswer(answer, canonical) {
  return String(answer).split(BLOCK_PLACEHOLDER).join(normalizeAnswer(canonical))
}

export function answersEqual(left, right) {
  return normalizeAnswer(left) === normalizeAnswer(right)
}

export function answerContainsSection(answer, canonical) {
  const block = normalizeAnswer(canonical)
  if (!block) return false
  return normalizeAnswer(answer).includes(block)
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
    hint: '最终答复必须原样包含 caliper render 的已校验事实块（逐字嵌入、一字不改）；块外正常回答用户问题，未经校验的推断写明「以下未经校验」。',
    expected: answerSha256(canonicalAnswer),
    actual: answerSha256(actualAnswer),
  }
}
