import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export function tempWorkspace(marker = true) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'caliper-dsh-test-'))
  if (marker) {
    fs.mkdirSync(path.join(root, '.caliper'), { recursive: true })
    fs.writeFileSync(path.join(root, '.caliper', 'enabled'), '')
  }
  return root
}

export function createAgent(text, options = {}) {
  const agent = {
    steered: [],
    session: {
      id: options.sessionId || 'session-1',
      header: { origin: options.origin || 'user' },
      deriveMessages: options.deriveMessages || (() => [{ role: 'assistant', content: [{ type: 'text', text }] }]),
    },
    steer(message) {
      agent.steered.push(message)
    },
  }
  return agent
}

export function createFakeCtx(options = {}) {
  const listeners = new Map()
  const tools = []
  const effects = []
  const sections = []
  const workspace = options.workspace || process.cwd()
  const ctx = {
    workingDirectory: {
      ensure: async () => workspace,
    },
    tools: {
      register(definition) {
        tools.push(definition)
        const dispose = () => {
          const index = tools.indexOf(definition)
          if (index >= 0) tools.splice(index, 1)
        }
        effects.push(dispose)
        return dispose
      },
    },
    systemPrompt: {
      getSectionOrder(order) {
        return order === 'TOOL_REPORT' ? 2900 : 0
      },
      section(section) {
        sections.push(section)
      },
    },
    on(event, listener) {
      const list = listeners.get(event) || []
      list.push(listener)
      listeners.set(event, list)
      return () => {}
    },
    effect(factory) {
      const dispose = factory()
      if (typeof dispose === 'function') effects.push(dispose)
    },
  }
  return { ctx, listeners, tools, effects, sections, workspace }
}

/**
 * 模拟 DSH 装配：把已注册段文本交给 system-prompt/assemble 钩子，返回最终段。
 * 钩子签名与宿主一致：listener(assembly, context, next)，可见的 `this` / 第四参数
 * 是调用方 ctx。这里按 workspace 造一个 ctx，确保被测逻辑解析的是本工作区。
 */
export async function assembleSection(listeners, { agent, workspace }) {
  const hook = listeners.get('system-prompt/assemble')?.[0]
  const assembly = {
    sections: [{ name: 'tool:caliper-gate', text: '', interpolate: false }],
    tools: [],
    contexts: [],
    variables: { provider: 'p', model: 'm' },
  }
  const next = async () => assembly
  const callCtx = {
    workingDirectory: {
      ensure: async () => workspace,
    },
  }
  const run = hook
    ? (a, c, n) => hook.call(callCtx, a, c, n, callCtx)
    : (a, _c, n) => n(a)
  return run(assembly, { agent }, next)
}
