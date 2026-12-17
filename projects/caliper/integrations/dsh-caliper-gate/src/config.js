import z from '@deepseek-ai/schemastery'

export const DEFAULT_CONFIG = {
  mode: 'enforce',
  activation: 'project',
  trigger: 'all',
  backend: 'tool',
  answerBinding: 'section',
  projectMarker: '.caliper/enabled',
  stateDir: '.caliper',
  handoffNames: ['caliper_handoff.json', '.caliper/handoff.json'],
  python: null,
  repoRoot: null,
  hookScript: null,
  command: null,
  workdir: null,
  maxAttempts: 3,
  repeatLimit: 2,
  turnBudgetMinutes: 45,
  // 门禁回合内的「拦→改」次数上限。maxAttempts/repeatLimit 只管答复内容，管不住
  // 「每次改一版新答复、每次都被同一条基础设施错误打回」这种事（session-bd6a64ae
  // 436 步里 caliper_check 只被调 2 次，两次都是参数错，回合仍然空转）。
  maxBlocksPerTurn: 40,
  timeoutMs: 120_000,
  receiptTtlMs: 10 * 60_000,
  allowDegraded: false,
  traceProvenance: 'block',
  includeSubagents: false,
  failClosedOnRunnerError: true,
  auditLog: null,
  // 回合内空转保护。宿主的 repeat-tool-reminder 只提醒、不阻断，也不认「同结果
  // 不同措辞」，所以 session-bd6a64ae 那种「同一张表读 192 次」照样跑满 436 步。
  loopGuard: {
    enabled: true,
    softLimit: 4,
    hardLimit: 8,
    turnBudget: 24,
  },
  components: {
    answerGate: true,
    toolGate: true,
    prompt: true,
    audit: true,
    loopGuard: true,
  },
  tool: {
    name: 'caliper_check',
    deferLoading: false,
    allowOutsideWorkspace: false,
    provenance: true,
  },
  data: {
    mode: 'auto',
    allowPath: false,
    days: 120,
    tdxZip: null,
    maxAsOfAgeDays: 10,
  },
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function merge(base, override) {
  const output = Array.isArray(base) ? base.slice() : { ...base }
  if (!isRecord(override)) return output
  for (const [key, value] of Object.entries(override)) {
    output[key] = isRecord(value) && isRecord(base[key]) ? merge(base[key], value) : value
  }
  return output
}

function normalizeCommand(value) {
  if (value === null) return null
  if (typeof value === 'string' && value.trim().length > 0) return value.trim()
  if (Array.isArray(value) && value.length > 0 && value.every(item => typeof item === 'string' && item.length > 0)) {
    return value.slice()
  }
  throw new Error('command 必须是非空字符串、非空字符串数组或 null')
}

function deepFreeze(value) {
  if (value !== null && typeof value === 'object') {
    for (const child of Object.values(value)) deepFreeze(child)
    Object.freeze(value)
  }
  return value
}

const nullableString = z.union([z.string().min(1), z.const(null)]).default(null)

export const Config = z.object({
  mode: z.union(['off', 'observe', 'enforce']).default(DEFAULT_CONFIG.mode),
  activation: z.union(['off', 'project', 'always']).default(DEFAULT_CONFIG.activation),
  trigger: z.union(['all', 'financial']).default(DEFAULT_CONFIG.trigger),
  backend: z.union(['auto', 'handoff', 'tool']).default(DEFAULT_CONFIG.backend),
  answerBinding: z.union(['unbound', 'render', 'render-once', 'section', 'text']).default(DEFAULT_CONFIG.answerBinding),
  projectMarker: z.string().min(1).pattern(/\S/).default(DEFAULT_CONFIG.projectMarker),
  // 专用状态目录：审计与收据落在这里。此前只在 audit.js 里读、不在 schema 里，
  // 属于「能用但没声明」——写错的键会被静默忽略，用户以为改了其实没改。
  stateDir: z.string().min(1).pattern(/\S/).default(DEFAULT_CONFIG.stateDir),
  handoffNames: z.array(z.string().min(1)).min(1).default([...DEFAULT_CONFIG.handoffNames]),
  python: nullableString,
  repoRoot: nullableString,
  hookScript: nullableString,
  command: z.union([z.string().min(1), z.array(z.string().min(1)).min(1), z.const(null)]).default(null),
  workdir: nullableString,
  maxAttempts: z.number().step(1).min(1).default(DEFAULT_CONFIG.maxAttempts),
  repeatLimit: z.number().step(1).min(2).default(DEFAULT_CONFIG.repeatLimit),
  maxBlocksPerTurn: z.number().step(1).min(1).default(DEFAULT_CONFIG.maxBlocksPerTurn),
  // 单回合墙钟预算（分钟）。超预算后门禁不再 steer 延长回合，只在审计留痕。
  turnBudgetMinutes: z.number().min(0).default(DEFAULT_CONFIG.turnBudgetMinutes),
  timeoutMs: z.number().step(1).min(1_000).default(DEFAULT_CONFIG.timeoutMs),
  receiptTtlMs: z.number().step(1).min(1_000).default(DEFAULT_CONFIG.receiptTtlMs),
  allowDegraded: z.boolean().default(DEFAULT_CONFIG.allowDegraded),
  // 答复数字溯源：off 关闭、warn 只记录、block 拦下要求补取数或改成估算。
  traceProvenance: z.union(['off', 'warn', 'block']).default(DEFAULT_CONFIG.traceProvenance),
  includeSubagents: z.boolean().default(DEFAULT_CONFIG.includeSubagents),
  failClosedOnRunnerError: z.boolean().default(DEFAULT_CONFIG.failClosedOnRunnerError),
  auditLog: nullableString,
  components: z.object({
    answerGate: z.boolean().default(DEFAULT_CONFIG.components.answerGate),
    toolGate: z.boolean().default(DEFAULT_CONFIG.components.toolGate),
    prompt: z.boolean().default(DEFAULT_CONFIG.components.prompt),
    audit: z.boolean().default(DEFAULT_CONFIG.components.audit),
    loopGuard: z.boolean().default(DEFAULT_CONFIG.components.loopGuard),
  }).default(DEFAULT_CONFIG.components),
  loopGuard: z.object({
    enabled: z.boolean().default(DEFAULT_CONFIG.loopGuard.enabled),
    // 同一调用 + 同一结果连续出现这么多次：只追加提醒，不阻断。
    softLimit: z.number().step(1).min(2).default(DEFAULT_CONFIG.loopGuard.softLimit),
    // 到这么多次：判本次调用失败，要求换做法。
    hardLimit: z.number().step(1).min(3).default(DEFAULT_CONFIG.loopGuard.hardLimit),
    // 单回合累计重复次数到这么多：判回合空转，按失败关闭。
    turnBudget: z.number().step(1).min(3).default(DEFAULT_CONFIG.loopGuard.turnBudget),
  }).default(DEFAULT_CONFIG.loopGuard),
  tool: z.object({
    name: z.string().min(1).pattern(/^[A-Za-z0-9_-]+$/).default(DEFAULT_CONFIG.tool.name),
    deferLoading: z.boolean().default(DEFAULT_CONFIG.tool.deferLoading),
    allowOutsideWorkspace: z.boolean().default(DEFAULT_CONFIG.tool.allowOutsideWorkspace),
    provenance: z.boolean().default(DEFAULT_CONFIG.tool.provenance),
  }).default(DEFAULT_CONFIG.tool),
  data: z.object({
    mode: z.union(['path', 'auto']).default(DEFAULT_CONFIG.data.mode),
    allowPath: z.boolean().default(DEFAULT_CONFIG.data.allowPath),
    days: z.number().step(1).min(1).default(DEFAULT_CONFIG.data.days),
    tdxZip: nullableString,
    maxAsOfAgeDays: z.number().step(1).min(0).default(DEFAULT_CONFIG.data.maxAsOfAgeDays),
  }).default(DEFAULT_CONFIG.data),
})

function assertConfigShape(raw) {
  if (raw === null) return {}
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error('插件 config 必须是对象')
  for (const key of ['components', 'tool', 'data']) {
    if (raw[key] !== undefined && !isRecord(raw[key])) throw new Error(`config.${key} 必须是对象`)
  }
  return raw
}

export function assertComponentCompatibility(config) {
  if (config.mode === 'off' || config.activation === 'off') return config
  if (config.components.answerGate && !config.components.toolGate && config.backend === 'tool') {
    throw new Error('backend=tool 与 components.toolGate=false 不兼容：回合门禁无法获得 Caliper 收据。请启用 components.toolGate，或把 backend 改为 handoff/auto。')
  }
  return config
}

export function normalizeConfig(raw = {}) {
  const input = assertConfigShape(raw)
  const config = Config(merge(DEFAULT_CONFIG, input))
  if (config.answerBinding === 'text') config.answerBinding = 'unbound'
  config.projectMarker = config.projectMarker.trim()
  config.handoffNames = config.handoffNames.slice()
  config.command = normalizeCommand(config.command)
  assertComponentCompatibility(config)
  return deepFreeze(config)
}
