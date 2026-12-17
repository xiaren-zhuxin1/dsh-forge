#!/usr/bin/env node
/**
 * 单元测试：对每个带 test/ 的插件跑 node --test。
 *
 * 用法：
 *   node scripts/test.mjs            # 所有插件
 *   node scripts/test.mjs echo-tool  # 单个
 *
 * 约定：测试文件必须是 packages/<slug>/test/*.test.mjs，只依赖 node:test，不引第三方断言库。
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { ROOT } from './lib/registry.mjs'

const only = process.argv.slice(2).filter(arg => !arg.startsWith('--'))

function collectTests(dir, base = dir) {
  const out = []
  for (const name of readdirSync(dir).sort()) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) out.push(...collectTests(full, base))
    else if (name.endsWith('.test.mjs')) out.push(relative(base, full))
  }
  return out
}

const slugs = readdirSync(join(ROOT, 'packages'))
  .filter(name => statSync(join(ROOT, 'packages', name)).isDirectory())
  .sort()
  .filter(slug => only.length === 0 || only.includes(slug))

let failed = 0
let skipped = 0
let ran = 0

for (const slug of slugs) {
  const dir = join(ROOT, 'packages', slug)
  const testDir = join(dir, 'test')
  if (!existsSync(testDir)) {
    console.log(`- packages/${slug}   没有 test/，跳过`)
    skipped += 1
    continue
  }
  const files = collectTests(testDir)
  if (files.length === 0) {
    console.log(`- packages/${slug}   test/ 里没有 *.test.mjs，跳过`)
    skipped += 1
    continue
  }
  // 固定用 TAP reporter：Node 22+ 默认 spec 输出 `ℹ pass N`，解析不到计数。
  const result = spawnSync(process.execPath, ['--test', '--test-reporter=tap', ...files.map(file => join('test', file))], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...process.env, NODE_OPTIONS: '' },
  })
  ran += 1
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`
  const passMatch = /# pass (\d+)/.exec(output)
  const failMatch = /# fail (\d+)/.exec(output)
  const pass = passMatch === null ? '?' : passMatch[1]
  const fail = failMatch === null ? '?' : failMatch[1]

  if (result.status === 0) {
    console.log(`✓ packages/${slug}   ${pass} passed`)
  } else {
    failed += 1
    console.log(`✗ packages/${slug}   ${pass} passed / ${fail} failed`)
    const detail = output.split('\n').filter(line => /not ok|Error|assert|expected|actual/.test(line)).slice(0, 20)
    for (const line of detail) console.log(`    ${line}`)
  }
}

if (slugs.length === 0) console.log('（没有可跑的插件）')
console.log(`\n${failed === 0 ? '✓ 单元测试通过' : '✗ 单元测试失败'}   跑了 ${ran} 个单元，跳过 ${skipped} 个，失败 ${failed} 个`)
if (skipped > 0) console.log('  跳过的单元缺少 test/：追加需求时没有回归门，建议补上。')
process.exitCode = failed === 0 ? 0 : 1