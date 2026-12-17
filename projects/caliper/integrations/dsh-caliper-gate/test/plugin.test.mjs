import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import { apply, inject, name } from '../src/index.js'
import { assembleSection, createAgent, createFakeCtx, tempWorkspace } from './helpers.mjs'

/**
 * 找真实的插值器，找不到就返回 null。
 *
 * 原实现把 Linux 机器上的绝对路径写死在这里，Windows 上直接 ERR_MODULE_NOT_FOUND，
 * 整条测试挂掉。入口按「环境变量 → 桌面版安装位置 → node 全局安装位置 → 裸包名」依次尝试。
 */
async function loadRealInterpolator() {
  const local = process.env.LOCALAPPDATA
  const nodeRoot = path.join(path.dirname(process.execPath), '..', 'lib', 'node_modules', '@deepseek-ai')
  const candidates = [
    process.env.DSH_SYSTEM_PROMPT_ENTRY,
    local && path.join(local, 'Programs', 'DeepSeek Harness', 'resources', 'app', 'dsh',
      'node_modules', '@deepseek-ai', 'dsh-system-prompt', 'lib', 'index.js'),
    path.join(nodeRoot, 'dsh', 'node_modules', '@deepseek-ai', 'dsh-system-prompt', 'lib', 'index.js'),
    path.join(nodeRoot, 'dsh-system-prompt', 'lib', 'index.js'),
  ].filter(Boolean)
  for (const candidate of candidates) {
    if (!existsSync(candidate)) continue
    try {
      return await import(pathToFileURL(candidate).href)
    } catch {
      /* 换下一个候选 */
    }
  }
  try {
    return await import('@deepseek-ai/dsh-system-prompt')
  } catch {
    return null
  }
}

test('插件元数据声明工具、工作目录、提示词与 agent 依赖', () => {
  assert.equal(name, 'caliper-gate')
  assert.deepEqual(inject, ['tools', 'workingDirectory', 'systemPrompt', 'agents'])
})

test('mode=off 不注册任何东西', () => {
  const { ctx, listeners, tools, effects } = createFakeCtx()
  apply(ctx, { mode: 'off' })
  assert.equal(tools.length, 0)
  assert.equal(listeners.size, 0)
  assert.equal(effects.length, 0)
})

test('activation=off 不注册任何东西', () => {
  const { ctx, listeners, tools, effects } = createFakeCtx()
  apply(ctx, { activation: 'off' })
  assert.equal(tools.length, 0)
  assert.equal(listeners.size, 0)
  assert.equal(effects.length, 0)
})

test('注册工具、回合门禁、工具后置门禁、会话跟踪与提示词', async () => {
  const workspace = tempWorkspace()
  const { ctx, listeners, tools, effects, sections } = createFakeCtx({ workspace })
  apply(ctx, { backend: 'tool', workdir: workspace, maxAttempts: 3 })
  assert.equal(tools.length, 1)
  assert.equal(tools[0].name, 'caliper_check')
  assert.ok(listeners.get('agent/turn-stopping'))
  assert.ok(listeners.get('tools/post-execute'))
  assert.ok(listeners.get('session/event'))
  assert.equal(effects.length, 2)
  assert.equal(sections.length, 1)
  assert.equal(sections[0].name, 'tool:caliper-gate')
  assert.equal(sections[0].order, 2900)
  assert.ok(listeners.get('system-prompt/assemble'))
  // 注册时是空占位段；文本在装配阶段按工作区填入。
  assert.equal(sections[0].text, '')
  const assembled = await assembleSection(listeners, { agent: createAgent('x'), workspace })
  const text = assembled.sections[0].text
  assert.match(text, /caliper_check/)
  assert.match(text, /PASS 收据/)
  assert.match(text, /canonical_answer/)
})

test('关闭提示词组件后不注册提示词', () => {
  const workspace = tempWorkspace()
  const { ctx, sections } = createFakeCtx({ workspace })
  apply(ctx, { backend: 'tool', workdir: workspace, components: { prompt: false } })
  assert.equal(sections.length, 0)
})

test('数据模式改变提示词与工具描述中的可用入口', async () => {
  const workspace = tempWorkspace()
  const defaultCtx = createFakeCtx({ workspace })
  apply(defaultCtx.ctx, { backend: 'tool', workdir: workspace })
  const defaultText = (await assembleSection(defaultCtx.listeners, { agent: createAgent('x'), workspace })).sections[0].text
  assert.match(defaultText, /symbol\+asof/)
  assert.match(defaultText, /data_path 未获信任/)
  assert.match(defaultCtx.tools[0].description, /symbol/)
  assert.match(defaultCtx.tools[0].description, /不要传 data_path/)

  const pathCtx = createFakeCtx({ workspace })
  apply(pathCtx.ctx, { backend: 'tool', workdir: workspace, data: { mode: 'path' } })
  const pathText = (await assembleSection(pathCtx.listeners, { agent: createAgent('x'), workspace })).sections[0].text
  assert.match(pathText, /必须用 data_path/)
  assert.doesNotMatch(pathText, /symbol\+asof 由插件构建/)
  assert.match(pathCtx.tools[0].description, /data_path/)
  assert.doesNotMatch(pathCtx.tools[0].description, /不要传 data_path/)
})

test('回合结束时用 steer 打回未过门禁的答复', async () => {
  const workspace = tempWorkspace()
  const { ctx, listeners } = createFakeCtx({ workspace })
  apply(ctx, { backend: 'tool', workdir: workspace, maxAttempts: 3 })
  const gate = listeners.get('agent/turn-stopping')[0]
  const agent = createAgent('结论')
  await gate({ agent, turn: 1, signal: new AbortController().signal })
  assert.equal(agent.steered.length, 1)
})

test('重试上限到达时让回合失败', async () => {
  const workspace = tempWorkspace()
  const { ctx, listeners } = createFakeCtx({ workspace })
  apply(ctx, { backend: 'tool', workdir: workspace, maxAttempts: 1 })
  const gate = listeners.get('agent/turn-stopping')[0]
  await assert.rejects(gate({ agent: createAgent('结论'), turn: 1, signal: new AbortController().signal }))
})

test('turn/end 后同一回合计数清零', async () => {
  const workspace = tempWorkspace()
  const { ctx, listeners } = createFakeCtx({ workspace })
  apply(ctx, { backend: 'tool', workdir: workspace, maxAttempts: 2 })
  const gate = listeners.get('agent/turn-stopping')[0]
  const onSession = listeners.get('session/event')[0]
  const agent = createAgent('结论')
  await gate({ agent, turn: 1, signal: new AbortController().signal })
  assert.equal(agent.steered.length, 1)
  await gate({ agent, turn: 1, signal: new AbortController().signal })
  assert.equal(agent.steered.length, 2)
  assert.match(agent.steered[1].content[0].text, /最后一次机会/)
  await assert.rejects(gate({ agent, turn: 1, signal: new AbortController().signal }))
  await onSession(agent.session, { type: 'turn/end', data: { turn: 1 } })
  await gate({ agent, turn: 1, signal: new AbortController().signal })
  assert.equal(agent.steered.length, 3)
})

test('提示词段关闭插值，且段内不含会让装配失败的未注册变量', () => {
  const workspace = tempWorkspace()
  const { ctx, sections } = createFakeCtx({ workspace })
  apply(ctx, { backend: 'tool', workdir: workspace })
  assert.equal(sections.length, 1)
  // DSH 系统提示词层默认对段文本做 {{name}} 插值；未注册的变量会让整个插件
  // 在装配阶段抛 unknown prompt variable（0.18.0 事故）。段必须显式关闭插值。
  assert.equal(sections[0].interpolate, false)
})

test('段文本经真实插值器渲染不抛错，占位符原样保留', async (t) => {
  const interpolator = await loadRealInterpolator()
  if (!interpolator?.renderPrompt) {
    t.skip('本机没有安装 @deepseek-ai/dsh-system-prompt，跳过真实插值器验证')
    return
  }
  const workspace = tempWorkspace()
  const { ctx, listeners } = createFakeCtx({ workspace })
  apply(ctx, { backend: 'tool', workdir: workspace })
  const assembled = await assembleSection(listeners, { agent: createAgent('x'), workspace })
  const renderedSection = assembled.sections[0]
  const assembly = {
    sections: [{ name: renderedSection.name, text: renderedSection.text, interpolate: renderedSection.interpolate }],
    tools: [],
    contexts: [],
    variables: { provider: 'x', model: 'y' },
  }
  const rendered = interpolator.renderPrompt(assembly)
  assert.match(String(rendered), /\{\{caliper_block\}\}/)
})

test('activation=project：未带标记的工作区不注入提示词', async () => {
  const workspace = tempWorkspace(false)
  const { ctx, listeners } = createFakeCtx({ workspace })
  apply(ctx, { backend: 'tool', workdir: workspace })
  const assembled = await assembleSection(listeners, { agent: createAgent('x'), workspace })
  assert.equal(assembled.sections[0].text, '')
})

test('activation=project：带标记的工作区注入提示词', async () => {
  const workspace = tempWorkspace(true)
  const { ctx, listeners } = createFakeCtx({ workspace })
  apply(ctx, { backend: 'tool', workdir: workspace })
  const assembled = await assembleSection(listeners, { agent: createAgent('x'), workspace })
  assert.match(assembled.sections[0].text, /caliper_check/)
  assert.equal(assembled.sections[0].interpolate, false)
  const tokens = assembled.sections[0].text.match(/\{\{[^}]*\}\}/g) || []
  assert.deepEqual([...new Set(tokens)], ['{{caliper_block}}'])
})

test('同一插件实例跨工作区装配，互不串味', async () => {
  const marked = tempWorkspace(true)
  const plain = tempWorkspace(false)
  const { ctx, listeners } = createFakeCtx({ workspace: marked })
  apply(ctx, { backend: 'tool' })
  const onMarked = await assembleSection(listeners, { agent: createAgent('x', { sessionId: 's-a' }), workspace: marked })
  const onPlain = await assembleSection(listeners, { agent: createAgent('x', { sessionId: 's-b' }), workspace: plain })
  assert.match(onMarked.sections[0].text, /caliper_check/)
  assert.equal(onPlain.sections[0].text, '')
  const onPlainAgain = await assembleSection(listeners, { agent: createAgent('x', { sessionId: 's-b' }), workspace: plain })
  assert.equal(onPlainAgain.sections[0].text, '')
})

test('同一会话先装配标记工作区、后装配未标记工作区，后者不被前者带偏', async () => {
  const marked = tempWorkspace(true)
  const plain = tempWorkspace(false)
  const { ctx, listeners } = createFakeCtx({ workspace: marked })
  apply(ctx, { backend: 'tool' })
  const agent = createAgent('x', { sessionId: 'same-session' })
  const first = await assembleSection(listeners, { agent, workspace: marked })
  const second = await assembleSection(listeners, { agent, workspace: plain })
  assert.match(first.sections[0].text, /caliper_check/)
  assert.equal(second.sections[0].text, '')
})

test('workdir 显式锁定时按 workdir 判定，与调用方 ctx 无关', async () => {
  const locked = tempWorkspace(false)
  const other = tempWorkspace(true)
  const { ctx, listeners } = createFakeCtx({ workspace: other })
  apply(ctx, { backend: 'tool', workdir: locked })
  const built = await assembleSection(listeners, { agent: createAgent('x'), workspace: other })
  assert.equal(built.sections[0].text, '')
})

test('越预算后不再 steer 延长回合，未过门禁的答复按失败关闭', async () => {
  const workspace = tempWorkspace()
  const { ctx, listeners } = createFakeCtx({ workspace })
  apply(ctx, { backend: 'tool', workdir: workspace, turnBudgetMinutes: 0.0001 })
  const onStart = listeners.get('session/event')[0]
  const gate = listeners.get('agent/turn-stopping')[0]
  const agent = createAgent('结论')
  await onStart(agent.session, { type: 'turn/start', data: { turn: 1 } })
  await new Promise(r => setTimeout(r, 20))
  await assert.rejects(gate({ agent, turn: 1, signal: new AbortController().signal }), /预算/)
  assert.equal(agent.steered.length, 0, '越预算不再 steer')
})

test('未越预算照常 steer', async () => {
  const workspace = tempWorkspace()
  const { ctx, listeners } = createFakeCtx({ workspace })
  apply(ctx, { backend: 'tool', workdir: workspace, turnBudgetMinutes: 45 })
  const onStart = listeners.get('session/event')[0]
  const gate = listeners.get('agent/turn-stopping')[0]
  const agent = createAgent('结论')
  await onStart(agent.session, { type: 'turn/start', data: { turn: 1 } })
  await gate({ agent, turn: 1, signal: new AbortController().signal })
  assert.equal(agent.steered.length, 1)
})
