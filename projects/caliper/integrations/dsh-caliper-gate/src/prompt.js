import { BLOCK_PLACEHOLDER } from './binding.js'

export function buildPromptText(config) {
  const tool = config.tool.name
  const target = config.trigger === 'financial' ? 'A 股金融结论' : '最终答复'
  const scope = config.activation === 'always'
    ? '本会话'
    : `当前工作区存在 ${config.projectMarker} 或 Caliper handoff 时`
  const binding = config.answerBinding === 'section'
    ? `最终答复两区：正文在前——先给用户问题的结论，再展开论述；未经校验的推断写明「以下未经校验」。${tool} 渲染的已校验附注块固定附在答复末尾（正文与块之间 --- 分隔），不要把块插进正文中间，也不要在正文复述块内结论。推荐一次过：在 answer 正文末尾写占位符 ${BLOCK_PLACEHOLDER}，${tool} 会把块附到最后、签发绑定成品答复的收据并返回 canonical_answer（成品全文），原样发出即可，无需二次调用，也不要自己复刻块格式。自行嵌块时块不在末尾或缺块会返回 ANSWER_MISMATCH 与 canonical 块，按其修正后重试。`
    : config.answerBinding === 'render'
      ? `最终答复必须与 ${tool} 返回的 canonical_answer 规范化后一致；工具返回 ANSWER_MISMATCH 时按给出的文本重试，不能摘要、改写或追加说明。`
      : `答复不要求等于 render 产物，但收据与 answer 文本绑定：改一个字收据就失效，必须用同一段文字重新校验。`
  const data = config.data.mode === 'path'
    ? `数据必须用 data_path 指向工作区内已构建的数据包；${tool} 不接受 symbol+asof。`
    : config.data.allowPath
      ? `数据优先用 symbol+asof 由插件构建；配置已允许 data_path 复用预构建数据。`
      : `默认只接受 symbol+asof 由插件构建数据；data_path 未获信任，必须显式开启 data.allowPath 或 data.mode=path。`
  const freshness = config.data.maxAsOfAgeDays > 0
    ? `asof 不得晚于今天，且最多回看 ${config.data.maxAsOfAgeDays} 天。`
    : 'asof 不得晚于今天。'

  const format = config.answerBinding === 'render' || config.answerBinding === 'section'
    ? ''
    : [
        '答复格式（强制，按顺序，缺一段即视为不合格）：',
        '1. 结论：一句话说清方向与周期，不铺垫背景、不罗列数据、不做归因。',
        '   禁止在结论段出现「因为 / 源于 / 属于……而非…… / 是……导致的 / 不是……而是……」这类因果与定性表述：',
        '   归因所需的板块、个股、资金流数据不在这份校验里，一律下沉到第 3 段。',
        '2. 已校验依据：只列 verdict 里 assertion 对应的数值、口径与来源，逐条编号。这一段之外不得出现未经校验的数字。',
        '3. 我的判断：以「以下未经校验」开头，写归因、板块、资金、类比与操作建议。不得与第 2 段混写，不得把推断写成事实。',
        `写完后再调用 ${tool}，把这段答复全文作为 answer 传入；拿到 PASS 收据后原样发出，不要改写、不要追加。`,
      ].join('\n')

  const lead = config.trigger === 'financial'
    ? `Caliper 门禁已安装：${scope}，答复中的 A 股个股方向结论（代码 + 看多/看空/买卖建议）必须先调用 ${tool} 校验；其余内容正常回答用户的问题。`
    : `Caliper 门禁已安装：${scope}，任何面向用户的${target}都必须先调用 ${tool} 校验。`

  return [
    lead,
    `门禁不改变回答的结构：先用自然语言完整回答用户的问题，再嵌入已校验事实块；不要把回答改成门禁模板，不要用 verdict 顶替对问题的回答，也不要在块外堆砌门禁术语。`,
    `Caliper 当前只支持 A 股个股日线；美股、境外指数、A 股指数和盘中结论不在支持范围，不要用 ${tool} 为这些结论签发“已核验”状态。`,
    `没有方向结论的金融内容（大盘复盘、指数、盘中、境外、个股事实查询）：直接用自然语言回答，在答复开头写明「以下数字未经独立复核」并列出出处。这类问题不需要个股 verdict，不要为了过门禁挑一只无关个股（所谓“测试标的”）写 verdict、抓它的行情或嵌入它的校验附注块；也不要用指数代码（999999、399xxx、sh000xxx 等指数段）伪造个股 verdict——门禁会直接拒绝。`,
    `工作区里历史遗留的 verdict/answer 文件（如 .caliper/verdict_*、answer_*）只是上一次的产物，不构成先例或模板；不要照着旧 verdict 给当前问题之外的个股写结论。每次只回答当前问题，门禁是否需要收据只取决于本次答复本身。`,
    `大盘宽度/涨跌家数/涨跌停/资金流等没有可靠免费日级数据源时，抽样并注明口径，或直接列为数据缺口即可；不要逐页抓取数百页行情来凑精确数字，那只会浪费时间。`,
    `答复数字溯源：本次答复里 4 位以上的大数必须来自本会话的取数结果，查不到的会被 L304 拦下；情景推演的假设值请显式写「假设」，不要写成读数。`,
    `取数纪律（session-b254565d 实测：4 小时里 140.5 分钟耗在命令内 sleep）：同一个端点、同一类错误连续 2 次失败即判死，写进数据缺口并按已有读数交付；禁止在 bash 命令里写 sleep 做冷却或退避重试，也禁止把 timeoutMs 调高来等端点恢复——冷却只能发生在两次工具调用之间，不能占用本回合墙钟。`,
    `单回合取数预算 ${config.turnBudgetMinutes} 分钟。越过预算后本插件不再以 steer 延长回合，只发一次 B101 告警：停止补数，把已取到的读数与缺口一并交付，不要为凑齐「全量」再等一轮。`,
    `暂停等待不可用：数据源断连就如实写「缺口」，不要用「即将成功」的假设继续等待；缺口本身就是可交付结论的一部分。`,
    `只有与最终答复规范化后一致的 PASS 收据才能放行；没有收据、收据属于其他回合或工作区、答复与收据不一致时，回合会被打回重试，超过上限后直接失败。`,
    data,
    freshness,
    binding,
    format,
  ].filter(Boolean).join('\n')
}
