import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { runCommand, summarizeProcessFailure } from '../src/runner.js'

class FakeChild extends EventEmitter {
  constructor() {
    super()
    this.stdout = new PassThrough()
    this.stderr = new PassThrough()
    this.stdin = new PassThrough()
  }

  kill() {
    this.emit('close', null)
  }
}

function spawnWith(code, stdout, stderr, delay = 0) {
  return () => {
    const child = new FakeChild()
    setTimeout(() => {
      child.stdout.write(stdout)
      child.stderr.write(stderr)
      child.emit('close', code)
    }, delay)
    return child
  }
}

test('收集 stdout 与退出码', async () => {
  const result = await runCommand('fake', [], { spawnImpl: spawnWith(0, 'ok', '') })
  assert.equal(result.ok, true)
  assert.equal(result.code, 0)
  assert.equal(result.stdout, 'ok')
})

test('非零退出码标记失败并保留 stderr', async () => {
  const result = await runCommand('fake', [], { spawnImpl: spawnWith(2, '', 'bad') })
  assert.equal(result.ok, false)
  assert.equal(result.code, 2)
  assert.equal(result.stderr, 'bad')
  assert.match(summarizeProcessFailure(result, 'verify'), /退出码 2/)
})

test('超时会终止子进程', async () => {
  const result = await runCommand('fake', [], {
    timeoutMs: 30,
    spawnImpl: () => new FakeChild(),
  })
  assert.equal(result.ok, false)
  assert.equal(result.timedOut, true)
})

test('取消信号会终止子进程', async () => {
  const controller = new AbortController()
  const promise = runCommand('fake', [], {
    signal: controller.signal,
    timeoutMs: 10_000,
    spawnImpl: () => new FakeChild(),
  })
  controller.abort()
  const result = await promise
  assert.equal(result.aborted, true)
})
