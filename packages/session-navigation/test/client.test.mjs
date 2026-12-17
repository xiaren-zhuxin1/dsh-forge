import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

// 注册形状（id / factory 返回）由 scripts/smoke.mjs 覆盖；这里钉行为与样式约束。
const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')

function loadPlugin(options = {}) {
  let captured
  const styles = []
  const frame = {
    hasAttribute: name => name === 'data-sidebar-collapsed' && options.frameCollapsed === true,
  }
  const document = {
    createElement: () => ({ dataset: {}, textContent: '', remove() {} }),
    head: { appendChild: element => styles.push(element) },
    querySelector: selector => (selector === '[data-shell-overlay]' && options.framePresent !== false
      ? { parentElement: frame }
      : null),
  }
  const windowObject = {
    __ModuleLoader__: { load: definition => { captured = definition } },
    setTimeout,
    clearTimeout,
  }
  const React = { createElement: () => null }
  const ReactDOM = { createPortal: node => node }
  new Function('window', 'document', source)(windowObject, document)
  const plugin = captured.factory(name => {
    if (name === 'react') return React
    if (name === 'react-dom') return ReactDOM
    throw new Error(`unexpected require: ${name}`)
  })
  const registrations = []
  const disposers = []
  plugin.apply({
    locale: {
      bind: () => key => key,
      register: () => () => {},
    },
    shortcuts: {
      register: () => () => {},
      catalog: {},
    },
    slots: {
      inject: (_name, callback) => callback(),
      register: (options, component) => {
        registrations.push({ options, component })
        return () => {}
      },
    },
    layout: options.layout,
    effect: effect => {
      const cleanup = effect()
      disposers.push(cleanup)
      return () => {}
    },
  })
  return { captured, registrations, styles, disposers }
}

test('客户端模块 id 等于包名', () => {
  const { captured } = loadPlugin()
  assert.equal(captured.id, '@forge/session-navigation')
})

test('注册三个插槽：头部按钮、遮罩面板、侧栏悬浮', () => {
  const { registrations } = loadPlugin()
  const names = registrations.map(entry => entry.options.name)
  assert.deepEqual(names, [
    'conversation.session.header.utilities',
    'shell.overlay',
    'sidebar.footer.action',
  ])
  assert.deepEqual(registrations.map(entry => entry.options.id), [
    'recent-sessions',
    'recent-sessions.palette',
    'sidebar-hover-peek',
  ])
  for (const entry of registrations) assert.equal(typeof entry.component, 'function')
})

test('样式只使用主题令牌，不写死颜色', () => {
  const { styles } = loadPlugin()
  assert.equal(styles.length, 1)
  const css = styles[0].textContent
  assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b/, 'CSS 不应出现十六进制硬编码颜色')
  assert.doesNotMatch(css, /\brgb\(|\brgba\(|\bhsl\(/i, 'CSS 不应出现 rgb/hsl 硬编码颜色')
  assert.match(css, /--dsw-alias-bg-mask-2/)
  assert.match(css, /--dsw-alias-bg-layer-2/)
  assert.match(css, /--dsw-elevation-prominent/)
  assert.match(css, /--dsw-radius-panel/)
})

test('深色主题有单独的低反差覆盖', () => {
  const { styles } = loadPlugin()
  const css = styles[0].textContent
  assert.match(css, /body\[data-ds-dark-theme\]\s+\.dsh-sn-overlay/)
  assert.match(css, /body\[data-ds-dark-theme\]\s+\.dsh-sn-panel/)
})

test('Host 半区不注册任何能力', async () => {
  const mod = await import('../index.js')
  const registered = []
  mod.apply({
    tools: { register: definition => { registered.push(definition); return () => {} } },
    on: () => () => {},
    effect: fn => fn(),
  })
  assert.equal(registered.length, 0)
})

test('悬浮按钮直接出最近会话菜单（不经过完整面板）', () => {
  // 交互本身需要浏览器事件循环；这里钉住实现的三处关键点：悬浮延时、portal、菜单类名。
  assert.match(source, /onMouseEnter: \(\) => \{\s*setHovered\(true\)\s*scheduleOpen\(\)/)
  assert.match(source, /HOVER_OPEN_DELAY/)
  assert.match(source, /ReactDOM\.createPortal/)
  assert.match(source, /className: 'dsh-sn-menu'/)
  assert.match(source, /role: 'menuitem'/)
})

test('刷新后侧边栏是展开的则自动收起一次', async () => {
  let toggles = 0
  loadPlugin({ layout: { toggleSidebar: () => { toggles += 1 } } })
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(toggles, 1)
})

test('侧边栏已经是收起状态时不再 toggle', async () => {
  let toggles = 0
  loadPlugin({ frameCollapsed: true, layout: { toggleSidebar: () => { toggles += 1 } } })
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(toggles, 0)
})
