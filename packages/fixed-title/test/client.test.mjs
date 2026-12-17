import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

// 注册形状（id / 插槽 / factory 返回）由 scripts/smoke.mjs 覆盖；这里钉行为：
// 标题是否真的被钉住、被外部写入后是否拦回、卸载后是否恢复。
const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')

function createDocument() {
  const listeners = new Set()
  const titleElement = { nodeName: 'TITLE', textContent: '' }
  const notify = () => {
    for (const listener of [...listeners]) listener()
  }
  const document = {
    get title() { return titleElement.textContent },
    set title(value) {
      const next = String(value)
      // 浏览器写入相同文本不产生变更，也就不触发观察者。
      if (titleElement.textContent === next) return
      titleElement.textContent = next
      notify()
    },
    head: { nodeName: 'HEAD', querySelector: selector => (selector === 'title' ? titleElement : null) },
  }
  const MutationObserver = class {
    constructor(callback) { this.callback = callback }
    observe() { listeners.add(this.callback) }
    disconnect() { listeners.delete(this.callback) }
  }
  return { document, MutationObserver }
}

function loadClient(code = source) {
  let captured
  const { document, MutationObserver } = createDocument()
  const effects = []
  const react = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    useEffect: effect => { effects.push(effect) },
  }
  new Function('window', 'document', 'MutationObserver', code)(
    { __ModuleLoader__: { load: definition => { captured = definition } } },
    document,
    MutationObserver,
  )
  const plugin = captured.factory(name => {
    if (name === 'react') return react
    throw new Error(`unexpected require: ${name}`)
  })
  const registrations = []
  plugin.apply({
    slots: {
      inject: (_name, callback) => callback(),
      register: (options, component) => {
        registrations.push({ options, component })
        return () => {}
      },
    },
  })
  const component = registrations[0].component
  const mount = () => {
    effects.length = 0
    const output = component()
    const cleanups = effects.splice(0).map(effect => effect())
    return { output, cleanup: () => { for (const cleanup of cleanups) cleanup?.() } }
  }
  return { document, registrations, mount }
}

test('挂载后标签页标题钉成 DeeSeek Harness', () => {
  const { document, mount } = loadClient()
  mount()
  assert.equal(document.title, 'DeeSeek Harness')
})

test('官方组件写入会话标题后立刻被改回', () => {
  const { document, mount } = loadClient()
  mount()
  document.title = '会话标题 A — DeepSeek Harness'
  assert.equal(document.title, 'DeeSeek Harness')
  document.title = '另一个会话 — DeepSeek Harness'
  assert.equal(document.title, 'DeeSeek Harness')
})

test('FIXED_TITLE 为空或全空白时回退到产品名', () => {
  for (const replacement of ["const FIXED_TITLE = ''", "const FIXED_TITLE = '   '"]) {
    const code = source.replace("const FIXED_TITLE = 'DeeSeek Harness'", replacement)
    assert.notEqual(code, source, '测试需要替换 FIXED_TITLE 常量')
    const { document, mount } = loadClient(code)
    mount()
    assert.equal(document.title, 'DeepSeek Harness')
  }
})

test('卸载后不再拦截外部写入', () => {
  const { document, mount } = loadClient()
  const { cleanup } = mount()
  cleanup()
  document.title = '会话标题 B — DeepSeek Harness'
  assert.equal(document.title, '会话标题 B — DeepSeek Harness')
})

test('注册进 shell.overlay 且不渲染任何 DOM', () => {
  const { registrations, mount } = loadClient()
  assert.equal(registrations.length, 1)
  assert.equal(registrations[0].options.name, 'shell.overlay')
  assert.equal(registrations[0].options.id, 'fixed-title')
  const { output } = mount()
  assert.equal(output, null)
})

test('Host 半区不注册任何能力（标题固定在客户端完成）', async () => {
  const mod = await import('../index.js')
  assert.equal(mod.name, 'fixed-title')
  const registered = []
  mod.apply({
    tools: { register: definition => { registered.push(definition); return () => {} } },
    on: () => () => {},
    effect: fn => fn(),
  })
  assert.equal(registered.length, 0)
})
