import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { detectRepoRoot, resolveRuntime } from '../src/runtime.js'

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'caliper-runtime-'))
}

test('从插件目录向上两级识别仓库根', () => {
  const repo = tempDir()
  const plugin = path.join(repo, 'integrations', 'dsh-caliper-gate')
  fs.mkdirSync(path.join(repo, 'src', 'caliper'), { recursive: true })
  fs.mkdirSync(plugin, { recursive: true })
  assert.equal(detectRepoRoot(plugin), repo)
})

test('从 src 目录向上三级识别仓库根（index.js 的真实入口）', () => {
  const repo = tempDir()
  const src = path.join(repo, 'integrations', 'dsh-caliper-gate', 'src')
  fs.mkdirSync(path.join(repo, 'src', 'caliper'), { recursive: true })
  fs.mkdirSync(src, { recursive: true })
  assert.equal(detectRepoRoot(src), repo)
})

test('没有 src/caliper 时不误认仓库根', () => {
  const plugin = path.join(tempDir(), 'integrations', 'dsh-caliper-gate')
  fs.mkdirSync(plugin, { recursive: true })
  assert.equal(detectRepoRoot(plugin), null)
})

test('显式 command 不拼 python 模块且不注入 PYTHONPATH', () => {
  const runtime = resolveRuntime({ python: null, command: ['node', 'gate.js'], repoRoot: null }, tempDir(), {})
  assert.deepEqual([runtime.command, ...runtime.args], ['node', 'gate.js'])
  assert.deepEqual(runtime.env, {})
})
