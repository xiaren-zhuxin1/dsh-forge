import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { appendAudit, resolveAuditPath } from './audit.js'
import { createTurnBudget } from './budget.js'
import { Config, normalizeConfig } from './config.js'
import { createTurnGate } from './gate.js'
import { findHandoff, runHandoff } from './handoff.js'
import { createLoopGuard } from './loopguard.js'
import { buildPromptText } from './prompt.js'
import { createReceiptStore } from './receipt.js'
import { resolveRuntime } from './runtime.js'
import { createCaliperTool } from './tool.js'
import { resolveTurn } from './turn.js'

export { Config }

export const name = 'caliper-gate'
export const inject = ['tools', 'workingDirectory', 'systemPrompt', 'agents']

const HERE = path.dirname(fileURLToPath(import.meta.url))

export function apply(ctx, rawConfig) {
  const config = normalizeConfig(rawConfig || {})
  if (config.mode === 'off' || config.activation === 'off') return

  const runtime = resolveRuntime(config, HERE)
  const receipts = createReceiptStore({ ttlMs: config.receiptTtlMs })
  const turns = new Map()
  const budget = createTurnBudget(config)

  // ctx 是注册方的上下文；turn-stopping / 工具都在本插件的 ctx 里跑，用它解析没问题。
  // 但 system-prompt/assemble 是宿主每步装配时回调的，必须用「那次装配的 ctx」
  // 去解析工作区，否则跨工作区会话会拿到本插件的注册工作区（串味）。
  const resolveWorkspaceWith = (ownerCtx) => async (agent, signal) => {
    if (config.workdir) return path.resolve(config.workdir)
    return ownerCtx.workingDirectory.ensure(agent, signal)
  }
  const resolveWorkspace = resolveWorkspaceWith(ctx)

  const turnOf = (agent) => resolveTurn(agent, ctx.agents, turns)

  const auditPathFor = (workspace) => (config.components.audit ? resolveAuditPath(config, workspace) : null)

  const gate = createTurnGate({
    config,
    runtime,
    receipts,
    resolveWorkspace,
    findHandoff,
    runHandoff,
    appendAudit,
    auditPathFor,
    budget,
  })

  // 回合内空转保护：与 turn-stopping 门禁正交。门禁只在「回合想结束」时出场，
  // 模型不打算结束就没人管；这里盯的是回合内部的重复调用。
  const loopGuard = config.components.loopGuard && config.loopGuard.enabled !== false
    ? createLoopGuard({
      config: config.loopGuard,
      // 审计落点跟着「这次调用的工作区」走；解析失败就只留事件、不写文件，
      // 不能把工作区猜成 process.cwd()（那会把审计写到插件安装目录）。
      onEvent: async (payload) => {
        let workspace
        try {
          workspace = payload?.agent ? await resolveWorkspace(payload.agent, undefined) : null
        } catch {
          workspace = null
        }
        const file = workspace ? auditPathFor(workspace) : null
        if (!file) return
        const { agent, ...rest } = payload
        await appendAudit(file, {
          ts: new Date().toISOString(),
          plugin: 'caliper-gate',
          event: 'loop-guard',
          workspace,
          ...rest,
        })
      },
      budget,
    })
    : null

  const tool = config.components.toolGate
    ? createCaliperTool({ config, runtime, receipts, resolveWorkspace, turnOf, appendAudit, auditPathFor, budget })
    : null

  ctx.on('session/event', (session, event) => {
    const sessionId = String(session?.id ?? 'unknown')
    if (event?.type === 'turn/start') {
      const turn = event.data?.turn ?? null
      turns.set(sessionId, turn)
      budget.start(sessionId, turn)
    } else if (event?.type === 'turn/end') {
      const turn = event.data?.turn ?? null
      gate.resetTurn(sessionId, turn)
      tool?.resetTurn?.(sessionId, turn)
      loopGuard?.resetTurn(sessionId, turn)
      budget.clear(sessionId, turn)
      receipts.clear(sessionId)
    }
  })

  ctx.on('agent/disposed', ({ agent }) => {
    const sessionId = String(agent?.session?.id ?? 'unknown')
    turns.delete(sessionId)
    receipts.clear(sessionId)
    gate.resetSession(sessionId)
    tool?.resetSession?.(sessionId)
    loopGuard?.resetSession(sessionId)
    budget.clearSession(sessionId)
  })

  if (config.components.answerGate) {
    ctx.on('agent/turn-stopping', gate, { prepend: true })
  }

  if (config.components.prompt && config.components.toolGate && config.components.answerGate && ctx.systemPrompt?.section) {
    // 插件是全局注册的：注册本身发生在进程级，跟工作区无关。`activation: project`
    // 只决定「门禁是否激活」，不决定「提示词注入到哪个工作区」。要让提示词兑现
    // 「只在带标记的工作区生效」，就必须把注入点挪到每步装配（那里才有 agent
    // 与工作区），装配时按当前工作区是否 active 决定注入与否。
    const promptText = buildPromptText(config)
    const order = ctx.systemPrompt.getSectionOrder('TOOL_REPORT')
    // 注册一个占位段（空文本）：DSH 只允许统一段序，需要它占住 TOOL_REPORT 槽位，
    // 由装配钩子按工作区替换文本；未激活工作区的段文本保持为空，不贡献任何内容。
    ctx.systemPrompt.section({
      name: 'tool:caliper-gate',
      order,
      text: '',
      // 段文本里要点名 answer 占位符 {{caliper_block}}；它不是已注册的提示词
      // 变量，默认插值会让整个插件在装配阶段抛 unknown prompt variable（0.18.0
      // 事故，且拖垮所有工作区）。本段不需要任何变量插值，关掉即可。
      interpolate: false,
    })
    // 装配被缓存/复用时，改写「别的会话」拿到的那份段对象会把内容串到别的工作区。
    // 每次都给出本装配自己的段副本，只替换本装配内那一段。
    const attachSection = (assembly) => {
      const sections = Array.isArray(assembly.sections) ? assembly.sections.slice() : []
      const index = sections.findIndex((entry) => entry.name === 'tool:caliper-gate')
      const target = index >= 0
        ? { ...sections[index], name: 'tool:caliper-gate', text: '', interpolate: false }
        : { name: 'tool:caliper-gate', text: '', interpolate: false }
      if (index >= 0) sections[index] = target
      else sections.push(target)
      return { assembly: { ...assembly, sections }, target }
    }
    ctx.on('system-prompt/assemble', async function assembleHook(assembly, context, next, callCtx) {
      // 装配钩子的 this 与第四参数都是调用方 ctx（DSH 以 call(ctx, ...) 回调）。
      // 用调用方 ctx 解析工作区，才代表「这次装配所在的工作区」。
      const ownerCtx = callCtx?.workingDirectory
        ? callCtx
        : (this?.workingDirectory ? this : ctx)
      const upstream = typeof next === 'function' ? await next(assembly) : assembly
      const base = upstream && typeof upstream === 'object' && !Array.isArray(upstream)
        ? upstream
        : (assembly && typeof assembly === 'object' ? assembly : {})
      const { assembly: resolved, target } = attachSection(base)
      const agent = context?.agent
      if (!agent) return resolved
      let workspace
      try {
        workspace = await resolveWorkspaceWith(ownerCtx)(agent, context.signal)
      } catch {
        return resolved
      }
      // 只看「当前这个工作区」：activation=always 恒真，activation=project 看标记
      // 文件或 handoff。不能用 turn-stopping 的 activeSessions 记忆——那是会话级
      // 的「曾经激活过」，会让同一会话切到别的工作区后仍把门禁提示词带过去。
      const marker = fs.existsSync(path.join(workspace, config.projectMarker))
      const active = config.activation === 'always'
        || (config.activation === 'project' && (marker || Boolean(findHandoff(workspace, config.handoffNames))))
      target.text = active ? promptText : ''
      return resolved
    })
  }

  if (tool) {
    ctx.tools.register(tool.definition)
    ctx.on('tools/post-execute', tool.postExecute)
  }

  if (loopGuard) {
    // 排在工具自己的 post-execute 之后：先让 caliper_check 把结果讲清楚，
    // 再叠加循环判定，避免两条反馈互相覆盖。
    ctx.on('tools/post-execute', loopGuard.postExecute)
  }

  ctx.effect(() => () => {
    receipts.clearAll()
    turns.clear()
    budget.clearAll()
  })
}
