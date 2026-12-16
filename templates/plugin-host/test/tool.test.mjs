import { test } from 'node:test'
import assert from 'node:assert/strict'
import { apply } from '../index.js'

// 注册形状（name / description / parameters / output）由 scripts/smoke.mjs 覆盖；这里只钉返回值。
test('{{tool}} 返回 schema 声明的字段', async () => {
  const tools = []
  apply({
    tools: { register: definition => { tools.push(definition); return () => {} } },
    on: () => () => {},
    effect: fn => fn(),
  }, {})
  const tool = tools.find(definition => definition.name === '{{tool}}')
  assert.ok(tool, '应注册 {{tool}}')

  const value = await tool.execute({ input: 'probe' })
  assert.deepEqual(value, { input: 'probe' })
  assert.equal(tool.output.render({ input: 'probe' }, value)[0].type, 'text')
})