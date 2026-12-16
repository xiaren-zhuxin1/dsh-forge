import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

// 注册形状（id / 插槽 / factory 返回）由 scripts/smoke.mjs 覆盖；这里只钉行为。
const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')

function render() {
  let captured
  new Function('window', source)({ __ModuleLoader__: { load: definition => { captured = definition } } })
  const react = { createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }) }
  const react18 = captured.factory(name => (name === 'react' ? react : {}))
  let component
  react18.apply({
    slots: {
      inject: (_name, callback) => callback(),
      register: (_options, value) => { component = value; return () => {} },
    },
  })
  return JSON.stringify(component())
}

test('徽章渲染出 dsh-forge 文案', () => {
  assert.match(render(), /dsh-forge/)
})

test('Host 半区不注册任何能力（渲染全在客户端）', async () => {
  const mod = await import('../index.js')
  const registered = []
  mod.apply({
    tools: { register: definition => { registered.push(definition); return () => {} } },
    on: () => () => {},
    effect: fn => fn(),
  })
  assert.equal(registered.length, 0)
})