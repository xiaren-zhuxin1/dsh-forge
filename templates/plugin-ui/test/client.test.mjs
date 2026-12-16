import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

// 注册形状（id / 插槽名 / factory 返回）由 scripts/smoke.mjs 覆盖；这里只钉渲染结果。
const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')

test('组件渲染出 {{title}}', () => {
  let captured
  new Function('window', source)({ __ModuleLoader__: { load: definition => { captured = definition } } })
  const react = { createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }) }
  const plugin = captured.factory(name => (name === 'react' ? react : {}))
  const registrations = []
  plugin.apply({
    slots: {
      inject: (_name, callback) => callback(),
      register: (options, component) => { registrations.push({ options, component }); return () => {} },
    },
  })
  assert.equal(registrations.length, 1)
  assert.match(JSON.stringify(registrations[0].component()), /{{title}}/)
})