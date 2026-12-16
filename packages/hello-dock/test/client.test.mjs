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
  assert.equal(captured.id, '@forge/hello-dock')
})

test('注册 conversation.composer.dock 徽章', () => {
  const { registrations } = loadClient()
  assert.equal(registrations.length, 1)
  const [entry] = registrations
  assert.equal(entry.options.name, 'conversation.composer.dock')
  assert.equal(entry.options.id, 'hello-dock')
  assert.equal(typeof entry.component, 'function')
})

test('徽章渲染出 dsh-forge 文案', () => {
  const { registrations } = loadClient()
  const tree = registrations[0].component()
  assert.ok(JSON.stringify(tree).includes('dsh-forge'))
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