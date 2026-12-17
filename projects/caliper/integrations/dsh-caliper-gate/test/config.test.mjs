import assert from 'node:assert/strict'
import test from 'node:test'
import { Config, DEFAULT_CONFIG, normalizeConfig } from '../src/config.js'

test('默认配置面向按项目启用', () => {
  assert.equal(DEFAULT_CONFIG.mode, 'enforce')
  assert.equal(DEFAULT_CONFIG.activation, 'project')
  assert.equal(DEFAULT_CONFIG.backend, 'tool')
  assert.equal(DEFAULT_CONFIG.answerBinding, 'section')
  assert.equal(DEFAULT_CONFIG.components.answerGate, true)
  assert.equal(DEFAULT_CONFIG.components.toolGate, true)
  assert.equal(DEFAULT_CONFIG.allowDegraded, false)
  assert.equal(DEFAULT_CONFIG.data.allowPath, false)
  assert.equal(DEFAULT_CONFIG.data.maxAsOfAgeDays, 10)
  assert.equal(DEFAULT_CONFIG.timeoutMs, 120_000)
})

test('深合并嵌套组件而不丢默认值', () => {
  const config = normalizeConfig({ backend: 'handoff', components: { toolGate: false }, tool: { deferLoading: true } })
  assert.equal(config.components.toolGate, false)
  assert.equal(config.components.answerGate, true)
  assert.equal(config.tool.deferLoading, true)
  assert.equal(config.tool.name, 'caliper_check')
})

test('拒绝不存在的模式', () => {
  assert.throws(() => normalizeConfig({ mode: 'block' }), /mode/)
})

test('接受 unbound 或 render 答复绑定，text 作为废弃别名', () => {
  assert.equal(normalizeConfig({ answerBinding: 'unbound' }).answerBinding, 'unbound')
  assert.equal(normalizeConfig({ answerBinding: 'render' }).answerBinding, 'render')
  assert.equal(normalizeConfig({ answerBinding: 'text' }).answerBinding, 'unbound')
  assert.throws(() => normalizeConfig({ answerBinding: 'loose' }), /answerBinding/)
})

test('render-once 是一等答复绑定模式', () => {
  assert.equal(normalizeConfig({ answerBinding: 'render-once' }).answerBinding, 'render-once')
})

test('section 是一等答复绑定模式且为默认', () => {
  assert.equal(normalizeConfig({ answerBinding: 'section' }).answerBinding, 'section')
  assert.equal(normalizeConfig({}).answerBinding, 'section')
})

test('拒绝非法重试次数', () => {
  assert.throws(() => normalizeConfig({ maxAttempts: 0 }), /maxAttempts/)
  assert.throws(() => normalizeConfig({ repeatLimit: 1 }), /repeatLimit/)
})

test('接受字符串命令与数组命令', () => {
  assert.equal(normalizeConfig({ command: 'python -m caliper.cli' }).command, 'python -m caliper.cli')
  assert.deepEqual(normalizeConfig({ command: ['python', '-m', 'caliper.cli'] }).command, ['python', '-m', 'caliper.cli'])
})

test('拒绝数组根配置与非法嵌套对象', () => {
  assert.throws(() => normalizeConfig([]), /config 必须是对象/)
  assert.throws(() => normalizeConfig({ components: null }), /config\.components/)
  assert.throws(() => normalizeConfig({ tool: [] }), /config\.tool/)
  assert.throws(() => normalizeConfig({ data: 'auto' }), /config\.data/)
})

test('保留自定义工具名与其他工具选项', () => {
  const config = normalizeConfig({ tool: { name: 'finance_gate', deferLoading: true, allowOutsideWorkspace: true } })
  assert.equal(config.tool.name, 'finance_gate')
  assert.equal(config.tool.deferLoading, true)
  assert.equal(config.tool.allowOutsideWorkspace, true)
})

test('DSH 配置 schema 与默认配置一致', () => {
  assert.deepEqual(Config(DEFAULT_CONFIG), DEFAULT_CONFIG)
  assert.deepEqual(normalizeConfig(Config({})), DEFAULT_CONFIG)
})

test('backend=tool 需要 toolGate 才能提供收据', () => {
  assert.throws(
    () => normalizeConfig({ backend: 'tool', components: { toolGate: false } }),
    /components\.toolGate/,
  )
  assert.equal(normalizeConfig({ mode: 'off', backend: 'tool', components: { toolGate: false } }).mode, 'off')
  assert.equal(normalizeConfig({ activation: 'off', backend: 'tool', components: { toolGate: false } }).activation, 'off')
  assert.equal(normalizeConfig({ backend: 'handoff', components: { toolGate: false } }).backend, 'handoff')
})

test('DSH 配置 schema 在启动前拒绝非法配置', () => {
  assert.throws(() => Config({ mode: 'block' }), /mode/)
  assert.throws(() => Config({ maxAttempts: 0 }), /maxAttempts/)
  assert.throws(() => Config({ repeatLimit: 1 }), /repeatLimit/)
  assert.throws(() => Config({ handoffNames: [] }), /handoffNames/)
  assert.throws(() => Config({ tool: { name: 'bad name' } }), /tool\.name/)
  assert.throws(() => Config({ components: { prompt: 'yes' } }), /components\.prompt/)
  assert.throws(() => Config({ answerBinding: 'loose' }), /answerBinding/)
  assert.throws(() => Config({ data: { allowPath: 'yes' } }), /data\.allowPath/)
  assert.throws(() => normalizeConfig({ data: { allowPath: 'yes' } }), /data\.allowPath/)
  assert.throws(() => normalizeConfig({ data: { maxAsOfAgeDays: -1 } }), /data\.maxAsOfAgeDays/)
})

test('stateDir 在 schema 里，能覆盖、拒绝空串', () => {
  // 此前只在 audit.js 里读这个键、schema 里没有：写错会被静默忽略。
  assert.equal(normalizeConfig({}).stateDir, '.caliper')
  assert.equal(normalizeConfig({ stateDir: 'caliper' }).stateDir, 'caliper')
  assert.throws(() => Config({ stateDir: '' }), /stateDir/)
  assert.throws(() => Config({ stateDir: '  ' }), /stateDir/)
})
