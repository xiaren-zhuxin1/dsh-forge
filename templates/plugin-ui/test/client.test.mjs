import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')

function loadClient() {
  let captured
  new Function('window', source)({ __ModuleLoader__: { load: definition => { captured = definition } } })
  assert.ok(captured, 'client.js 应调用 window.__ModuleLoader__.load')
  const react = { createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }) }
  const plugin = captured.factory(name => (name === 'react' ? react : {}))
  const registrations = []
  const slots = {
    inject(_name, callback) {
      callback()
      return () => {}
    },
    register(options, component) {
      registrations.push({ options, component })
      return () => {}
    },
  }
  plugin.apply({ slots })
  return { captured, plugin, registrations }
}

test('客户端模块 id 与包名一致', () => {
  const { captured } = loadClient()
  assert.equal(captured.id, '{{package}}')
})

test('至少注册一个插槽，且注册项带 name / id / 组件', () => {
  const { registrations } = loadClient()
  assert.ok(registrations.length > 0, '应至少注册一个插槽')
  for (const { options, component } of registrations) {
    assert.equal(typeof options.name, 'string')
    assert.ok(options.name.length > 0)
    assert.equal(typeof options.id, 'string')
    assert.equal(typeof component, 'function')
  }
})