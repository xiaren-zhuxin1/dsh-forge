import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

// 注册形状（id / factory 返回）由 scripts/smoke.mjs 覆盖；这里钉行为与样式约束。
const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
const HOVER_OPEN_WAIT = 160

function loadPlugin(options = {}) {
  let captured
  const styles = []
  const frame = {
    hasAttribute: name => name === 'data-sidebar-collapsed' && options.frameCollapsed === true,
  }
  const anchor = { getBoundingClientRect: () => ({ right: 320, bottom: 48 }) }
  const document = {
    createElement: () => ({ dataset: {}, textContent: '', remove() {} }),
    head: { appendChild: element => styles.push(element) },
    querySelector: selector => {
      if (selector === '[data-shell-overlay]') return options.framePresent === false ? null : { parentElement: frame }
      if (selector === '.dsh-sn-hover') return anchor
      return null
    },
    elementFromPoint: () => (options.pointerInside === true
      ? { closest: selector => (selector === '.dsh-sn-hover' || selector === '.dsh-sn-menu' ? {} : null) }
      : null),
    addEventListener: () => {},
    removeEventListener: () => {},
  }
  const storage = options.storage ?? new Map()
  const windowObject = {
    __ModuleLoader__: { load: definition => { captured = definition } },
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    addEventListener: () => {},
    removeEventListener: () => {},
    innerWidth: 1280,
    innerHeight: 800,
    localStorage: {
      getItem: key => (storage.has(key) ? storage.get(key) : null),
      setItem: (key, value) => { storage.set(key, String(value)) },
      removeItem: key => { storage.delete(key) },
    },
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
  return { captured, registrations, styles, disposers, storage }
}

test('客户端模块 id 等于包名', () => {
  const { captured } = loadPlugin()
  assert.equal(captured.id, '@forge/session-navigation')
})

test('注册四个插槽：近期会话按钮、前进后退、遮罩面板、侧栏悬浮', () => {
  const { registrations } = loadPlugin()
  const names = registrations.map(entry => entry.options.name)
  assert.deepEqual(names, [
    'conversation.session.header.utilities',
    'conversation.session.header.utilities',
    'shell.overlay',
    'sidebar.footer.action',
  ])
  assert.deepEqual(registrations.map(entry => entry.options.id), [
    'recent-sessions',
    'session-history-nav',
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
  assert.match(css, /--dsw-specific-menu/, '浮层应使用官方菜单材质')
  assert.match(css, /--dsw-menu-backdrop-filter/, '浮层应使用官方菜单模糊')
  assert.match(css, /--dsw-alias-interactive-bg-hover/, '交互反馈应使用官方交互色')
  assert.match(css, /--dsw-elevation-prominent/)
  assert.match(css, /--dsw-radius-lg/)
  assert.doesNotMatch(css, /--dsw-alias-brand-primary/, '不应再用 brand 色自造配色')
})

test('浮层材质全部来自官方令牌，无需深色主题特判', () => {
  const { styles } = loadPlugin()
  const css = styles[0].textContent
  // specific-menu / menu-backdrop-filter / elevation 在深浅色下由主题自适应，
  // 插件不应再写 body[data-ds-dark-theme] 的自造覆盖。
  assert.doesNotMatch(css, /body\[data-ds-dark-theme\]/)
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
  // 交互本身需要浏览器事件循环；这里钉住实现的关键点：悬浮延时、插件级状态机、portal、菜单类名。
  assert.match(source, /HOVER_OPEN_DELAY/)
  assert.match(source, /createHoverMenuController/)
  assert.match(source, /hoverMenu\.enter\(event\)/)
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

test('流式重渲染反复 enter 不会取消已打开的悬浮菜单', async () => {
  const { registrations } = loadPlugin()
  const injected = registrations[0].options.inject()
  const hoverMenu = injected.hoverMenu
  hoverMenu.enter()
  await new Promise(resolve => setTimeout(resolve, HOVER_OPEN_WAIT))
  assert.equal(hoverMenu.getSnapshot().open, true, '悬浮延时后应打开')
  // 模拟流式输出期间头部反复重渲染：每次都重新触发 mouseenter / enter()。
  for (let index = 0; index < 10; index += 1) {
    hoverMenu.enter()
    await new Promise(resolve => setTimeout(resolve, 5))
    assert.equal(hoverMenu.getSnapshot().open, true, `第 ${index + 1} 次重渲染后菜单应保持打开`)
  }
  hoverMenu.close()
  assert.equal(hoverMenu.getSnapshot().open, false)
})

test('指针仍在按钮上时，重渲染补发的 mouseleave 不会关闭菜单', async () => {
  const { registrations } = loadPlugin({ pointerInside: true })
  const hoverMenu = registrations[0].options.inject().hoverMenu
  hoverMenu.enter({ clientX: 12, clientY: 12 })
  await new Promise(resolve => setTimeout(resolve, HOVER_OPEN_WAIT))
  assert.equal(hoverMenu.getSnapshot().open, true)
  // 模拟流式输出期间按钮节点被替换：浏览器补发 mouseleave，但指针坐标仍在按钮内。
  hoverMenu.leave({ clientX: 12, clientY: 12 })
  await new Promise(resolve => setTimeout(resolve, 260))
  assert.equal(hoverMenu.getSnapshot().open, true, '指针仍在按钮上时不应关闭')
  hoverMenu.close()
})

test('不监听 scroll：打字机自动跟随滚动不会关闭菜单', () => {
  assert.doesNotMatch(source, /addEventListener\('scroll'/)
})

test('会话历史：观察切换、后退、前进、从别处切走截断前进分支', () => {
  const { registrations } = loadPlugin()
  const entry = registrations.find(item => item.options.id === 'session-history-nav')
  const { history } = entry.options.inject()
  history.observe('A')
  history.observe('B')
  history.observe('C')
  assert.deepEqual(history.getSnapshot(), { ids: ['A', 'B', 'C'], index: 2 })

  const opened = []
  const openSession = id => opened.push(id)
  const hasSession = id => ['A', 'B', 'C', 'D'].includes(id)

  assert.equal(history.go(-1, { openSession, hasSession }), true)
  assert.deepEqual(opened, ['B'])
  history.observe('B')
  assert.equal(history.getSnapshot().index, 1)

  assert.equal(history.go(-1, { openSession, hasSession }), true)
  assert.deepEqual(opened, ['B', 'A'])
  history.observe('A')
  assert.equal(history.getSnapshot().index, 0)

  assert.equal(history.go(1, { openSession, hasSession }), true)
  assert.deepEqual(opened, ['B', 'A', 'B'])
  history.observe('B')
  assert.equal(history.getSnapshot().index, 1)

  // 后退后从别处切到 D：前进分支被截断
  history.observe('D')
  assert.deepEqual(history.getSnapshot(), { ids: ['A', 'B', 'D'], index: 2 })
})

test('会话历史：跳过已删除的会话，无目标时返回 false', () => {
  const { registrations } = loadPlugin()
  const history = registrations.find(item => item.options.id === 'session-history-nav').options.inject().history
  history.observe('A')
  history.observe('B')
  history.observe('C')
  const opened = []
  assert.equal(history.go(-1, { openSession: id => opened.push(id), hasSession: id => id !== 'B' }), true)
  assert.deepEqual(opened, ['A'], 'B 已删除时应直接跳到 A')
  assert.equal(history.go(-1, { openSession: () => {}, hasSession: () => true }), false, '没有更早的会话')
})

test('会话历史：持久化到 localStorage，重新加载后可继续后退', () => {
  const storage = new Map()
  const first = loadPlugin({ storage })
  const h1 = first.registrations.find(item => item.options.id === 'session-history-nav').options.inject().history
  h1.observe('A')
  h1.observe('B')
  const second = loadPlugin({ storage })
  const h2 = second.registrations.find(item => item.options.id === 'session-history-nav').options.inject().history
  assert.deepEqual(h2.getSnapshot(), { ids: ['A', 'B'], index: 1 })
})

test('会话历史：重复观察同一会话不会产生重复条目', () => {
  const { registrations } = loadPlugin()
  const history = registrations.find(item => item.options.id === 'session-history-nav').options.inject().history
  history.observe('A')
  history.observe('A')
  history.observe('B')
  history.observe('B')
  assert.deepEqual(history.getSnapshot(), { ids: ['A', 'B'], index: 1 })
})

test('前进后退按钮在头部工具栏注册并排在近期会话按钮之前', () => {
  const { registrations } = loadPlugin()
  const nav = registrations.find(item => item.options.id === 'session-history-nav')
  assert.equal(nav.options.name, 'conversation.session.header.utilities')
  assert.ok(nav.options.order < registrations.find(item => item.options.id === 'recent-sessions').options.order)
})

test('会话历史：连续快速点击后退依次回退，不破坏历史', () => {
  const { registrations } = loadPlugin()
  const history = registrations.find(item => item.options.id === 'session-history-nav').options.inject().history
  history.observe('A')
  history.observe('B')
  history.observe('C')
  const opened = []
  const options = { openSession: id => opened.push(id), hasSession: () => true }
  assert.equal(history.go(-1, options), true)
  assert.equal(history.go(-1, options), true, '上一次切换还没完成时也能继续后退')
  assert.deepEqual(opened, ['B', 'A'])
  // 会话切换依次落地
  history.observe('B')
  history.observe('A')
  assert.deepEqual(history.getSnapshot(), { ids: ['A', 'B', 'C'], index: 0 })
})
