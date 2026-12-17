import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')

test('客户端注册服务器资源监控的主面板和侧边栏入口', () => {
  let captured
  new Function('window', source)({ __ModuleLoader__: { load: definition => { captured = definition } } })
  assert.equal(captured.id, '@forge/server-resource-monitor')
  const react = { createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }) }
  const plugin = captured.factory(name => (name === 'react' ? react : {}))
  const registrations = []
  plugin.apply({
    slots: {
      inject: (_name, callback) => callback(),
      register: (options, component) => { registrations.push({ options, component }); return () => {} },
    },
    effect: fn => fn(),
  })
  assert.equal(registrations.length, 2)
  assert.equal(registrations[0].options.name, 'main')
  assert.equal(registrations[0].options.key, 'server-resource-monitor')
  assert.equal(registrations[1].options.name, 'sidebar.panellist')
  assert.equal(registrations[1].options.id, 'server-resource-monitor')
})
