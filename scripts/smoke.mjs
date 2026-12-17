#!/usr/bin/env node
/**
 * 契约冒烟：用假 ctx 把每个包加载一遍，检查它"注册出来的东西形状对不对"。
 *
 * 这一层比静态校验强，比真装弱：
 *   - 会真的执行 index.js 的 apply 和 client.js 的 factory；
 *   - 不会连 DSH、不会校验 schema 是否被运行期接受、不验语义正确性。
 *
 * 用法：
 *   node scripts/smoke.mjs            # 全部包
 *   node scripts/smoke.mjs echo-tool  # 单包
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const only = process.argv.slice(2).filter(arg => !arg.startsWith('--'))

/** @type {{scope: string, message: string}[]} */
const problems = []
const fail = (scope, message) => problems.push({ scope, message })

function fakeHostContext(collected) {
  return {
    tools: {
      register(definition) {
        collected.tools.push(definition)
        return () => {}
      },
    },
    on() {
      return () => {}
    },
    effect(fn) {
      const cleanup = fn()
      return () => {
        if (typeof cleanup === 'function') cleanup()
      }
    },
    get() {
      return undefined
    },
    logger: { debug() {}, info() {}, warn() {}, error() {} },
    fiber: { state: 'active' },
  }
}

function checkToolShape(scope, definition, index) {
  const label = `tools[${index}]`
  if (definition === null || typeof definition !== 'object') {
    fail(scope, `${label} 不是对象`)
    return
  }
  for (const field of ['name', 'description']) {
    if (typeof definition[field] !== 'string' || definition[field].trim() === '') fail(scope, `${label} 缺少 ${field}`)
  }
  if (!/^[a-z][a-z0-9_]*$/.test(definition.name ?? '')) fail(scope, `${label}.name 建议用 snake_case：${definition.name}`)
  if (definition.description?.trim().startsWith('TODO')) fail(scope, `${label}.description 还是 TODO 占位`)
  if (definition.parameters === null || typeof definition.parameters !== 'object') fail(scope, `${label} 缺少 parameters`)
  const output = definition.output
  if (output === null || typeof output !== 'object') fail(scope, `${label} 缺少 output`)
  else {
    if (output.schema === null || typeof output.schema !== 'object') fail(scope, `${label}.output.schema 缺失`)
    if (typeof output.render !== 'function') fail(scope, `${label}.output.render 必须是函数`)
  }
  if (typeof definition.execute !== 'function') fail(scope, `${label}.execute 必须是函数`)
}

async function smokeHost(scope, manifest, dir) {
  const entry = manifest.exports?.['.'] ?? manifest.main
  if (typeof entry !== 'string') return
  const file = join(dir, entry)
  if (!existsSync(file)) return
  const mod = await import(pathToFileURL(file).href)
  const collected = { tools: [] }
  const ctx = fakeHostContext(collected)
  const injectors = Array.isArray(mod.inject) ? mod.inject : []
  for (const service of injectors) {
    if (ctx[service] === undefined) fail(scope, `声明了 inject: ['${service}']，但冒烟 ctx 里没有这个服务，无法激活`)
  }
  const apply = typeof mod.apply === 'function' ? mod.apply : undefined
  if (apply === undefined) {
    const hasDefault = mod.default !== undefined
    if (!hasDefault) fail(scope, '既没有导出 apply()，也没有默认导出服务类')
    return
  }
  await apply(ctx, {})
  collected.tools.forEach((definition, index) => checkToolShape(scope, definition, index))
}

async function smokeClient(scope, manifest, dir) {
  const target = manifest.exports?.['./client']
  if (typeof target !== 'string') return
  const file = join(dir, target)
  if (!existsSync(file)) return
  const source = readFileSync(file, 'utf8')

  /** @type {{id: string, factory: Function} | null} */
  let captured = null
  const sandboxWindow = { __ModuleLoader__: { load(definition) { captured = definition } } }
  try {
    // client.js 是"运行在浏览器里的脚本"，不是模块：直接当函数体执行。
    new Function('window', source)(sandboxWindow)
  } catch (error) {
    fail(scope, `client.js 执行失败：${error.message}`)
    return
  }
  if (captured === null) {
    fail(scope, 'client.js 没有调用 window.__ModuleLoader__.load(...)')
    return
  }
  if (captured.id !== manifest.name) fail(scope, `client.js 的 id (${captured.id}) 应等于包名 (${manifest.name})`)
  if (typeof captured.factory !== 'function') {
    fail(scope, 'load() 没有提供 factory(require)')
    return
  }

  const react = {
    createElement(type, props, ...children) {
      return { type, props: props ?? {}, children }
    },
  }
  const plugin = captured.factory(name => {
    if (name === 'react') return react
    return {}
  })
  if (typeof plugin?.apply !== 'function') {
    fail(scope, 'factory 必须返回 { inject, apply }')
    return
  }
  const registrations = []
  const slots = {
    inject(slotName, callback) {
      callback()
      return () => {}
    },
    register(options, component) {
      registrations.push({ options, component })
      return () => {}
    },
  }
  try {
    plugin.apply({ slots, inject: plugin.inject, on() { return () => {} }, effect(fn) { return fn() } })
  } catch (error) {
    fail(scope, `客户端插件的 apply 抛异常：${error.message}`)
    return
  }
  if (registrations.length === 0) {
    fail(scope, '客户端插件没有注册任何插槽')
    return
  }
  for (const { options, component } of registrations) {
    if (typeof options?.name !== 'string' || options.name === '') fail(scope, '插槽注册缺少 name')
    const identity = options?.id ?? options?.key
    if (typeof identity !== 'string' || identity === '') fail(scope, '插槽注册缺少 id/key')
    if (typeof component !== 'function') fail(scope, `插槽 ${options?.name} 的组件不是函数`)
  }
}

const packageSlugs = readdirSync(join(ROOT, 'packages'))
  .filter(name => statSync(join(ROOT, 'packages', name)).isDirectory())
  .sort()
  .filter(slug => only.length === 0 || only.includes(slug))

for (const slug of packageSlugs) {
  const scope = `packages/${slug}`
  const dir = join(ROOT, 'packages', slug)
  let manifest
  try {
    manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
  } catch (error) {
    fail(scope, `package.json 读取失败：${error.message}`)
    continue
  }
  const before = problems.length
  try {
    await smokeHost(scope, manifest, dir)
    await smokeClient(scope, manifest, dir)
  } catch (error) {
    fail(scope, `加载失败：${error.message}`)
  }
  const fresh = problems.slice(before)
  console.log(`${fresh.length === 0 ? '✓' : '✗'} ${scope}${fresh.length === 0 ? '' : `   (${fresh.length} 处)`}`)
}

if (problems.length > 0) {
  console.log('')
  for (const item of problems) console.log(`  ERROR  ${item.scope}  ${item.message}`)
}
console.log(`\n${problems.length === 0 ? '✓ 契约冒烟通过' : '✗ 契约冒烟失败'}   ${problems.length} 处`)
console.log('  这一层只验注册形状：装进 DSH、真调一次工具、刷新页面，仍然是必须的。')
process.exitCode = problems.length === 0 ? 0 : 1
