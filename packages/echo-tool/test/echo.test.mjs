import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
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
  const tool = tools.find(definition => definition.name === 'forge_echo')
  assert.ok(tool, '应注册 forge_echo')
  return tool
}

test('forge_echo 回显文本并返回长度与 sha256', async () => {
  const tool = loadTool()
  const value = await tool.execute({ text: 'hello forge' })
  assert.equal(value.text, 'hello forge')
  assert.equal(value.length, 11)
  assert.equal(value.sha256, createHash('sha256').update('hello forge').digest('hex'))
})

test('uppercase 之后按返回文本计算 hash', async () => {
  const tool = loadTool()
  const value = await tool.execute({ text: 'hello forge', uppercase: true })
  assert.equal(value.text, 'HELLO FORGE')
  assert.equal(value.sha256, createHash('sha256').update('HELLO FORGE').digest('hex'))
})

test('length 按 Unicode 码点计，不按 UTF-16 单元', async () => {
  const tool = loadTool()
  const value = await tool.execute({ text: '👍好的' })
  assert.equal(value.length, 3)
})

test('output.render 与 output.schema 字段对齐', async () => {
  const tool = loadTool()
  const value = await tool.execute({ text: 'x' })
  const blocks = tool.output.render({}, value)
  assert.equal(blocks[0].type, 'text')
  assert.match(blocks[0].text, /forge_echo → x/)
  for (const field of tool.output.schema.properties ? Object.keys(tool.output.schema.properties) : []) {
    assert.ok(field in value, `schema 声明了 ${field}，但 execute 没有返回`)
  }
})