import assert from 'node:assert/strict'
import { evaluateSnapshot, MonitorSampler } from '../metrics.js'

const empty = evaluateSnapshot({})
assert.equal(empty.overall, 'unknown', 'an empty snapshot must not look sufficient')
assert.equal(empty.components.cpu.level, 'unknown')
const sharedDisk = evaluateSnapshot({
  disk: {
    filesystems: [
      { mount: '/', usedPct: 10, shared: false },
      { mount: '/mnt/host-share', usedPct: 95, shared: true },
    ],
  },
})
assert.equal(sharedDisk.components.disk.level, 'sufficient', 'shared mounts must not drive local disk pressure')

const sampler = new MonitorSampler({ intervalMs: 2000 })

const first = await sampler.sample()
assert.equal(typeof first.collectedAt, 'string')
assert.equal(typeof first.host.hostname, 'string')
assert.ok(first.judgment && typeof first.judgment === 'object')
assert.ok(['sufficient', 'tight', 'insufficient', 'unknown'].includes(first.judgment.overall))

await new Promise(resolve => setTimeout(resolve, 2100))
const second = await sampler.sample()
assert.equal(second.available, true)
assert.equal(typeof second.cpu.overall.usagePct, 'number')
assert.ok(second.cpu.overall.usagePct >= 0 && second.cpu.overall.usagePct <= 100)
assert.ok(Array.isArray(second.cpu.cores) && second.cpu.cores.length > 0)
assert.ok(second.memory.totalBytes > 0)
assert.ok(Array.isArray(second.disk.filesystems))
assert.ok(Array.isArray(second.disk.io))
assert.ok(Array.isArray(second.network))
assert.ok(Array.isArray(second.network[0]?.ipv4), 'network interfaces must include IP addresses')
assert.equal(typeof second.network[0]?.mac, 'string', 'network interfaces must include a MAC address')
assert.ok(second.networkSummary && Array.isArray(second.networkSummary.dns), 'network summary must be present')
assert.ok(Array.isArray(second.history) && second.history.length >= 2)
assert.equal(typeof second.load.one, 'number')
assert.ok(Array.isArray(second.processes.top))
assert.ok(['sufficient', 'tight', 'insufficient', 'unknown'].includes(second.judgment.overall))
for (const metric of ['cpu', 'memory', 'swap', 'disk', 'diskIo', 'network', 'load']) {
  assert.ok(second.judgment.components[metric], `missing component ${metric}`)
  assert.ok(['sufficient', 'tight', 'insufficient', 'unknown'].includes(second.judgment.components[metric].level))
}

const cached = await sampler.read()
assert.equal(cached, second)

console.log(JSON.stringify({
  available: second.available,
  cpu: second.cpu.overall,
  coreCount: second.cpu.cores.length,
  memoryUsedPct: second.memory.usedPct,
  filesystems: second.disk.filesystems.length,
  disks: second.disk.io.length,
  interfaces: second.network.length,
  load: second.load,
  processes: second.processes.top.length,
  overall: second.judgment.overall,
  bottlenecks: second.judgment.bottlenecks,
}, null, 2))
