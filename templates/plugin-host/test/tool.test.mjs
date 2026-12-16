import { test } from 'node:test'
import assert from 'node:assert/strict'
import { apply } from '../index.js'

function loadTool() {
  const tools = []
  const ctx = {
    tools: {
      register(definition) {
        tools.push(definition)
        return () => {}
      },
    },
    on: () => () => {},
    effect: fn => fn(),
    get: () => undefined,
  }
  apply(ctx, {})
  const tool = tools.find(definition => definition.name === '{{tool}}')
  assert.ok(tool, '应注册 {{tool}}')
  return tool
}

test('{{tool}} 的注册形状符合工具契约', () => {
  const tool = loadTool()
  assert.equal(typeof tool.description, 'string')
  assert.ok(tool.description.length > 0)
  assert.equal(typeof tool.output.render, 'function')
  assert.equal(typeof tool.execute, 'function')
  assert.equal(tool.parameters.input.required, true)
})

test('{{tool}} 返回 schema 声明的字段', async () => {
  const tool = loadTool()
  const value = await tool.execute({ input: 'probe' })
  assert.deepEqual(value, { input: 'probe' })
  const blocks = tool.output.render({ input: 'probe' }, value)
  assert.equal(blocks[0].type, 'text')
})