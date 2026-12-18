/**
 * Local Linux system-metric sampler for the server resource monitor page.
 *
 * The sampler reads only this machine's `/proc` and `/sys` files. It keeps the
 * previous counter snapshot internally so CPU, disk-IO, network, and process
 * CPU rates are deltas between two local readings rather than invented values.
 */
import { mkdir, readFile, readdir, rename, statfs, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import os from 'node:os'

/** How often the Host refreshes its cached snapshot. */
export const SAMPLE_INTERVAL_MS = 3000
/** Suggested browser polling interval served with every snapshot. */
export const CLIENT_REFRESH_MS = 3000
/** Keep the daily traffic baseline warm even when the page is closed. */
export const TRAFFIC_SAMPLE_MS = 60000
/** The full /proc process scan is heavier than the counter files, so it runs less often. */
const PROCESS_SAMPLE_MS = 10000
/** Capacity and inode figures change slowly; avoid statfs on every two-second tick. */
const FILESYSTEM_SAMPLE_MS = 30000
/** Keep ten minutes of three-second samples for the page's sparklines. */
const HISTORY_LIMIT = 200
/** Drop old samples after a long idle gap instead of drawing a misleading flat bridge. */
const HISTORY_RESET_GAP_MS = 60000
/** Persistent baseline/accumulator for per-interface daily traffic. */
const TRAFFIC_STATE_DIR = process.env.DSH_HOME
  ? join(process.env.DSH_HOME, 'state', 'server-resource-monitor')
  : join(os.homedir(), '.local', 'state', 'server-resource-monitor')
const TRAFFIC_STATE_PATH = join(TRAFFIC_STATE_DIR, 'daily-traffic.json')
const TRAFFIC_SAVE_MS = 30000
/** Bridges, container links and tunnels are shown but excluded from physical totals. */
const VIRTUAL_INTERFACE_PATTERN = /^(?:lo|docker|veth|br-|virbr|vmnet|tun|tap|wg|tailscale|dummy)/i

const SECTOR_BYTES = 512
const PAGE_BYTES = 4096
/** Linux USER_HZ is 100 on the common architectures DSH runs on. */
const CLK_TCK = 100

/** Thresholds shared by the Host judgment and the Client's threshold hints. */
export const THRESHOLDS = Object.freeze({
  cpu: { tight: 60, insufficient: 85 },
  memory: { tight: 70, insufficient: 85 },
  swap: { tight: 60, insufficient: 85 },
  disk: { tight: 75, insufficient: 90 },
  diskIo: { tight: 60, insufficient: 85 },
  network: { tight: 70, insufficient: 90 },
  load: { tight: 0.7, insufficient: 1 },
})

/** Pseudo filesystems that do not represent capacity a user can reclaim. */
const PSEUDO_FILESYSTEMS = new Set([
  'autofs', 'binfmt_misc', 'bpf', 'cgroup', 'cgroup2', 'configfs', 'debugfs',
  'devpts', 'devtmpfs', 'efivarfs', 'fusectl', 'hugetlbfs', 'mqueue', 'nsfs', 'proc',
  'pstore', 'ramfs', 'rpc_pipefs', 'securityfs', 'selinuxfs', 'squashfs',
  'sysfs', 'tmpfs', 'tracefs',
])

/** Network and shared-folder mounts are shown but excluded from local disk pressure. */
const SHARED_FILESYSTEM_TYPES = new Set([
  '9p', 'cifs', 'davfs', 'fuseblk', 'nfs', 'nfs4', 'smb3', 'sshfs', 'vboxsf',
  'vmhgfs-fuse', 'fuse.vmhgfs-fuse',
])

/** Whole disks worth reporting; partitions are skipped so bytes are not counted twice. */
const WHOLE_DISK_PATTERN = /^(?:sd[a-z]+|vd[a-z]+|xvd[a-z]+|nvme\d+n\d+|mmcblk\d+|dm-\d+|md\d+|rbd\d+|nbd\d+)$/

const LEVEL_RANK = { sufficient: 0, tight: 1, insufficient: 2 }

function isSharedFilesystem(fsType, device) {
  return SHARED_FILESYSTEM_TYPES.has(fsType)
    || fsType.startsWith('fuse.')
    || device.startsWith('//')
}

function round(value, digits = 1) {
  if (value === null || value === undefined || value === '') return null
  const number = Number(value)
  if (!Number.isFinite(number)) return null
  const factor = 10 ** digits
  return Math.round(number * factor) / factor
}

function clamp(value, min = 0, max = 100) {
  return Math.min(max, Math.max(min, value))
}

function finiteOrNull(value) {
  if (value === null || value === undefined || value === '') return null
  const number = Number(value)
  return Number.isFinite(number) ? number : null
}

function levelFor(value, threshold) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return 'unknown'
  if (Number(value) >= threshold.insufficient) return 'insufficient'
  if (Number(value) >= threshold.tight) return 'tight'
  return 'sufficient'
}

function worstLevel(levels) {
  let worst = 'sufficient'
  let sawUnknown = false
  for (const level of levels) {
    if (level === 'unknown') {
      sawUnknown = true
      continue
    }
    if (LEVEL_RANK[level] > LEVEL_RANK[worst]) worst = level
  }
  if (sawUnknown && worst === 'sufficient') return 'unknown'
  return worst
}

function maxBy(items, pick) {
  let winner = null
  let winnerValue = -Infinity
  for (const item of items ?? []) {
    const value = pick(item)
    if (value === null || value === undefined || !Number.isFinite(Number(value))) continue
    if (Number(value) > winnerValue) {
      winner = item
      winnerValue = Number(value)
    }
  }
  return winner
}

function decodeMountField(value) {
  return value
    .replace(/\\040/g, ' ')
    .replace(/\\011/g, '\t')
    .replace(/\\012/g, '\n')
    .replace(/\\134/g, '\\')
}

function hexToIpv4(value) {
  const number = Number.parseInt(value, 16)
  if (!Number.isFinite(number)) return null
  return [number & 255, (number >> 8) & 255, (number >> 16) & 255, (number >> 24) & 255].join('.')
}

function localDateKey(date = new Date()) {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function isVirtualInterface(name) {
  return VIRTUAL_INTERFACE_PATTERN.test(name)
}

function parseMeminfo(text) {
  const values = new Map()
  for (const line of text.split('\n')) {
    const match = line.match(/^([^:]+):\s+(\d+)(?:\s+kB)?\s*$/)
    if (match) values.set(match[1], Number(match[2]) * 1024)
  }
  return values
}

function parseCpuTimes(parts) {
  const numbers = parts.slice(1).map(Number)
  return {
    user: numbers[0] || 0,
    nice: numbers[1] || 0,
    system: numbers[2] || 0,
    idle: numbers[3] || 0,
    iowait: numbers[4] || 0,
    irq: numbers[5] || 0,
    softirq: numbers[6] || 0,
    steal: numbers[7] || 0,
  }
}

function cpuTotal(times) {
  return times.user + times.nice + times.system + times.idle
    + times.iowait + times.irq + times.softirq + times.steal
}

function cpuUsage(previous, current) {
  if (previous === null) return null
  const total = cpuTotal(current) - cpuTotal(previous)
  if (!(total > 0)) return null
  const idle = Math.max(0, (current.idle + current.iowait) - (previous.idle + previous.iowait))
  const user = Math.max(0, (current.user + current.nice) - (previous.user + previous.nice))
  const system = Math.max(0, (current.system + current.irq + current.softirq)
    - (previous.system + previous.irq + previous.softirq))
  const iowait = Math.max(0, current.iowait - previous.iowait)
  const steal = Math.max(0, current.steal - previous.steal)
  return {
    usagePct: round(clamp((total - idle) / total * 100)),
    userPct: round(clamp(user / total * 100)),
    systemPct: round(clamp(system / total * 100)),
    iowaitPct: round(clamp(iowait / total * 100)),
    stealPct: round(clamp(steal / total * 100)),
  }
}

async function attemptSection(name, errors, operation) {
  try {
    return await operation()
  } catch (error) {
    errors.push(`${name}: ${error instanceof Error ? error.message : String(error)}`)
    return null
  }
}

function makeComponent(level, value, threshold, extra = {}) {
  return {
    level,
    value: finiteOrNull(value),
    tight: threshold.tight,
    insufficient: threshold.insufficient,
    ...extra,
  }
}

/**
 * Evaluate every component and produce the page's overall judgment.
 * @param {object} snapshot - raw metric snapshot.
 * @returns {object} overall level, component levels, and ordered bottleneck reasons.
 */
export function evaluateSnapshot(snapshot) {
  const components = {}

  const coreValues = (snapshot.cpu?.cores ?? [])
    .map(core => core.usagePct)
    .filter(value => Number.isFinite(value))
  const overallCpu = finiteOrNull(snapshot.cpu?.overall?.usagePct)
  const maxCore = coreValues.length > 0 ? Math.max(...coreValues) : null
  components.cpu = makeComponent(
    worstLevel([levelFor(overallCpu, THRESHOLDS.cpu), levelFor(maxCore, THRESHOLDS.cpu)]),
    overallCpu ?? maxCore,
    THRESHOLDS.cpu,
    { maxCorePct: round(maxCore) },
  )

  const memoryUsedPct = finiteOrNull(snapshot.memory?.usedPct)
  components.memory = makeComponent(levelFor(memoryUsedPct, THRESHOLDS.memory), memoryUsedPct, THRESHOLDS.memory)

  const swapTotal = finiteOrNull(snapshot.memory?.swapTotalBytes)
  const swapUsedPct = finiteOrNull(snapshot.memory?.swapUsedPct)
  components.swap = makeComponent(
    swapTotal === null ? 'unknown'
      : swapTotal < 64 * 1024 * 1024 ? 'sufficient' : levelFor(swapUsedPct, THRESHOLDS.swap),
    swapUsedPct ?? (swapTotal === 0 ? 0 : null),
    THRESHOLDS.swap,
  )

  const localFilesystems = (snapshot.disk?.filesystems ?? []).filter(item => !item.shared)
  const worstFilesystem = maxBy(localFilesystems, item => item.usedPct)
  components.disk = makeComponent(
    levelFor(worstFilesystem?.usedPct, THRESHOLDS.disk),
    worstFilesystem?.usedPct ?? null,
    THRESHOLDS.disk,
    worstFilesystem === null ? {} : {
      subject: worstFilesystem.mount,
      usedBytes: worstFilesystem.usedBytes,
      totalBytes: worstFilesystem.totalBytes,
    },
  )

  const worstDisk = maxBy(snapshot.disk?.io, item => item.busyPct)
  components.diskIo = makeComponent(
    levelFor(worstDisk?.busyPct, THRESHOLDS.diskIo),
    worstDisk?.busyPct ?? null,
    THRESHOLDS.diskIo,
    worstDisk === null ? {} : { subject: worstDisk.device },
  )

  const interfaces = snapshot.network ?? []
  const activeInterfaces = interfaces.filter(item => item.up !== false)
  const worstInterface = maxBy(activeInterfaces, item => item.utilizationPct)
  let maxErrorRate = 0
  let errorInterface = null
  for (const item of interfaces) {
    const rate = (finiteOrNull(item.errorsPerSec) ?? 0) + (finiteOrNull(item.dropsPerSec) ?? 0)
    if (rate > maxErrorRate) {
      maxErrorRate = rate
      errorInterface = item
    }
  }
  const networkLevel = maxErrorRate >= 10
    ? 'insufficient'
    : maxErrorRate >= 0.5
      ? 'tight'
      : worstInterface === null
        ? 'unknown'
        : worstInterface.utilizationPct === null || worstInterface.utilizationPct === undefined
          ? 'sufficient'
          : levelFor(worstInterface.utilizationPct, THRESHOLDS.network)
  components.network = makeComponent(
    networkLevel,
    worstInterface?.utilizationPct ?? null,
    THRESHOLDS.network,
    {
      subject: (maxErrorRate >= 0.5 ? errorInterface : worstInterface)?.interface ?? null,
      errorRate: round(maxErrorRate, 2),
    },
  )

  const loadOne = finiteOrNull(snapshot.load?.one)
  const coreCount = Math.max(1, finiteOrNull(snapshot.host?.coreCount) ?? 1)
  const perCore = loadOne === null ? null : loadOne / coreCount
  components.load = makeComponent(
    levelFor(perCore, THRESHOLDS.load),
    loadOne,
    THRESHOLDS.load,
    { perCore: round(perCore, 2) },
  )

  const order = ['cpu', 'memory', 'swap', 'disk', 'diskIo', 'network', 'load']
  const bottlenecks = order
    .filter(metric => components[metric].level === 'tight' || components[metric].level === 'insufficient')
    .map(metric => ({
      metric,
      level: components[metric].level,
      value: components[metric].value,
      ...(components[metric].subject === undefined ? {} : { subject: components[metric].subject }),
      ...(components[metric].maxCorePct === undefined ? {} : { maxCorePct: components[metric].maxCorePct }),
      ...(components[metric].perCore === undefined ? {} : { perCore: components[metric].perCore }),
      ...(components[metric].errorRate === undefined ? {} : { errorRate: components[metric].errorRate }),
    }))
    .sort((left, right) => LEVEL_RANK[right.level] - LEVEL_RANK[left.level])

  const overall = worstLevel(order.map(metric => components[metric].level))
  const cpuUse = Math.max(overallCpu ?? 0, maxCore ?? 0)
  const headroom = {
    cpuPct: overallCpu === null && maxCore === null ? null : round(100 - cpuUse),
    memoryBytes: snapshot.memory?.availableBytes ?? null,
    swapBytes: snapshot.memory?.swapFreeBytes ?? null,
    diskBytes: worstFilesystem?.availableBytes ?? null,
  }
  return { overall, components, bottlenecks, thresholds: THRESHOLDS, headroom }
}

/**
 * Stateful sampler. One instance per plugin activation; `sample()` refreshes
 * the cache and `read()` returns it without stacking concurrent scans.
 */
export class MonitorSampler {
  constructor({ intervalMs = SAMPLE_INTERVAL_MS, statePath = TRAFFIC_STATE_PATH } = {}) {
    this.intervalMs = intervalMs
    this.statePath = statePath
    this.snapshot = null
    this.lastSampleAt = 0
    this.pending = null
    this.previous = {
      cpuOverall: null,
      cpuCores: new Map(),
      disks: new Map(),
      networks: new Map(),
      processes: new Map(),
    }
    this.processCache = null
    this.lastProcessSampleAt = 0
    this.filesystemCache = null
    this.lastFilesystemSampleAt = 0
    this.history = []
    this.trafficState = null
    this.trafficPending = null
    this.lastTrafficSaveAt = 0
  }

  /**
   * Refresh the cached snapshot.
   * @returns {Promise<object>} the new snapshot.
   */
  async sample() {
    if (this.pending !== null) return this.pending
    this.pending = (async () => {
      const snapshot = await this.collect()
      this.snapshot = snapshot
      this.lastSampleAt = Date.now()
      return snapshot
    })()
    try {
      return await this.pending
    } finally {
      this.pending = null
    }
  }

  /**
   * Return a snapshot no older than one sample interval.
   * @returns {Promise<object>} cached or freshly sampled metrics.
   */
  async read() {
    if (this.snapshot === null) return this.sample()
    if (Date.now() - this.lastSampleAt > HISTORY_RESET_GAP_MS) this.history = []
    if (Date.now() - this.lastSampleAt > this.intervalMs) {
      try {
        await this.sample()
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        this.snapshot = {
          ...this.snapshot,
          stale: true,
          warnings: [...(this.snapshot.warnings ?? []), `sample: ${message}`],
        }
      }
    }
    return this.snapshot
  }

  async collect() {
    const collectedAt = new Date().toISOString()
    const errors = []
    if (process.platform !== 'linux') {
      return {
        schemaVersion: 2,
        available: false,
        collectedAt,
        refreshIntervalMs: CLIENT_REFRESH_MS,
        sampleIntervalMs: this.intervalMs,
        host: {
          hostname: os.hostname(),
          platform: process.platform,
          release: os.release(),
          arch: process.arch,
          uptimeSec: Math.round(os.uptime()),
          coreCount: os.cpus().length,
        },
        cpu: null,
        memory: null,
        disk: { filesystems: [], io: [] },
        network: [],
        networkSummary: null,
        load: null,
        processes: { total: null, top: [] },
        history: [],
        historyWindowMs: 0,
        judgment: evaluateSnapshot({}),
        error: `unsupported platform: ${process.platform}`,
      }
    }

    const cpu = await attemptSection('cpu', errors, () => this.readCpu())
    const memory = await attemptSection('memory', errors, () => this.readMemory())
    const [diskIo, network, load, networkSummary] = await Promise.all([
      attemptSection('disk-io', errors, () => this.readDiskIo()),
      attemptSection('network', errors, () => this.readNetwork()),
      attemptSection('load', errors, () => this.readLoad()),
      attemptSection('network-summary', errors, () => this.readNetworkSummary()),
    ])
    let filesystems = this.filesystemCache
    if (filesystems === null || Date.now() - this.lastFilesystemSampleAt >= FILESYSTEM_SAMPLE_MS) {
      const sampledFilesystems = await attemptSection(
        'disk-capacity',
        errors,
        () => this.readFilesystems(),
      )
      if (sampledFilesystems !== null) {
        filesystems = sampledFilesystems
        this.filesystemCache = sampledFilesystems
        this.lastFilesystemSampleAt = Date.now()
      }
    }
    let processInfo = this.processCache
    if (processInfo === null || Date.now() - this.lastProcessSampleAt >= PROCESS_SAMPLE_MS) {
      const sampledProcesses = await attemptSection(
        'processes',
        errors,
        () => this.readProcesses(memory?.totalBytes ?? null),
      )
      if (sampledProcesses !== null) {
        processInfo = sampledProcesses
        this.processCache = sampledProcesses
        this.lastProcessSampleAt = Date.now()
      }
    }

    const host = {
      hostname: os.hostname(),
      platform: process.platform,
      release: os.release(),
      arch: process.arch,
      uptimeSec: Math.round(os.uptime()),
      coreCount: cpu?.cores?.length ?? os.cpus().length,
    }
    const available = cpu !== null || memory !== null || load !== null
      || (filesystems !== null && filesystems.length > 0)
      || (diskIo !== null && diskIo.length > 0)
      || (network !== null && network.length > 0)

    const snapshot = {
      schemaVersion: 2,
      available,
      collectedAt,
      refreshIntervalMs: CLIENT_REFRESH_MS,
      sampleIntervalMs: this.intervalMs,
      host,
      cpu,
      memory,
      disk: {
        filesystems: filesystems ?? [],
        io: diskIo ?? [],
      },
      network: network ?? [],
      networkSummary: networkSummary ?? null,
      load,
      processes: {
        total: processInfo?.total ?? null,
        top: processInfo?.top ?? [],
      },
    }
    snapshot.judgment = evaluateSnapshot(snapshot)
    const networkValues = snapshot.network ?? []
    const rxValues = networkValues
      .map(item => item.rxBytesPerSec)
      .filter(value => Number.isFinite(value))
    const txValues = networkValues
      .map(item => item.txBytesPerSec)
      .filter(value => Number.isFinite(value))
    const historyPoint = {
      at: Date.parse(snapshot.collectedAt),
      cpuPct: snapshot.cpu?.overall?.usagePct ?? null,
      cpuStealPct: snapshot.cpu?.overall?.stealPct ?? null,
      maxCorePct: snapshot.judgment.components.cpu?.maxCorePct ?? null,
      memoryPct: snapshot.memory?.usedPct ?? null,
      swapPct: snapshot.memory?.swapUsedPct ?? null,
      diskPct: snapshot.judgment.components.disk?.value ?? null,
      diskIoPct: snapshot.judgment.components.diskIo?.value ?? null,
      rxBytesPerSec: rxValues.length === 0 ? null : rxValues.reduce((sum, value) => sum + value, 0),
      txBytesPerSec: txValues.length === 0 ? null : txValues.reduce((sum, value) => sum + value, 0),
      loadPerCore: snapshot.judgment.components.load?.perCore ?? null,
      processes: snapshot.processes?.total ?? null,
    }
    this.history.push(historyPoint)
    if (this.history.length > HISTORY_LIMIT) this.history.splice(0, this.history.length - HISTORY_LIMIT)
    snapshot.history = this.history.slice()
    snapshot.historyWindowMs = this.history.length > 1
      ? Math.max(0, this.history[this.history.length - 1].at - this.history[0].at)
      : 0
    if (errors.length > 0) snapshot.warnings = errors
    if (!available) snapshot.error = errors.join('; ') || 'no system metrics available'
    return snapshot
  }

  async readCpu() {
    const text = await readFile('/proc/stat', 'utf8')
    let overall = null
    const cores = []
    for (const line of text.split('\n')) {
      if (!line.startsWith('cpu')) continue
      const parts = line.trim().split(/\s+/)
      if (parts[0] === 'cpu') {
        overall = parseCpuTimes(parts)
        continue
      }
      const index = Number(parts[0].slice(3))
      if (Number.isInteger(index)) cores.push({ index, times: parseCpuTimes(parts) })
    }
    if (overall === null) throw new Error('/proc/stat has no aggregate cpu row')
    const result = {
      overall: cpuUsage(this.previous.cpuOverall, overall),
      cores: [],
    }
    const nextCores = new Map()
    cores.sort((left, right) => left.index - right.index)
    for (const core of cores) {
      const previous = this.previous.cpuCores.get(core.index) ?? null
      const usage = cpuUsage(previous, core.times)
      result.cores.push({ index: core.index, usagePct: usage?.usagePct ?? null })
      nextCores.set(core.index, core.times)
    }
    this.previous.cpuOverall = overall
    this.previous.cpuCores = nextCores
    return result
  }

  async readMemory() {
    const values = parseMeminfo(await readFile('/proc/meminfo', 'utf8'))
    const totalBytes = values.get('MemTotal') ?? null
    if (totalBytes === null) throw new Error('/proc/meminfo has no MemTotal')
    const availableBytes = values.get('MemAvailable')
      ?? ((values.get('MemFree') ?? 0) + (values.get('Buffers') ?? 0) + (values.get('Cached') ?? 0))
    const usedBytes = Math.max(0, totalBytes - availableBytes)
    const swapTotalBytes = values.get('SwapTotal') ?? 0
    const swapFreeBytes = values.get('SwapFree') ?? 0
    const swapUsedBytes = Math.max(0, swapTotalBytes - swapFreeBytes)
    return {
      totalBytes,
      usedBytes,
      availableBytes,
      usedPct: round(usedBytes / totalBytes * 100),
      buffersBytes: values.get('Buffers') ?? 0,
      cachedBytes: (values.get('Cached') ?? 0) + (values.get('SReclaimable') ?? 0),
      swapTotalBytes,
      swapUsedBytes,
      swapFreeBytes,
      swapUsedPct: swapTotalBytes > 0 ? round(swapUsedBytes / swapTotalBytes * 100) : 0,
    }
  }

  async readFilesystems() {
    const mounts = await readFile('/proc/mounts', 'utf8')
    const seen = new Set()
    const filesystems = []
    for (const line of mounts.split('\n')) {
      if (!line.trim()) continue
      const parts = line.trim().split(/\s+/)
      if (parts.length < 3) continue
      const device = decodeMountField(parts[0])
      const mount = decodeMountField(parts[1])
      const fsType = parts[2]
      if (PSEUDO_FILESYSTEMS.has(fsType)) continue
      if (seen.has(`${device}\u0000${mount}`)) continue
      seen.add(`${device}\u0000${mount}`)
      try {
        const stats = await statfs(mount)
        const blockSize = Number(stats.bsize)
        const blocks = Number(stats.blocks)
        const freeBlocks = Number(stats.bfree)
        const availableBlocks = Number(stats.bavail)
        if (!(blockSize > 0) || !(blocks > 0)) continue
        const totalBytes = blockSize * blocks
        const freeBytes = blockSize * freeBlocks
        const availableBytes = blockSize * availableBlocks
        const usedBytes = Math.max(0, totalBytes - freeBytes)
        const inodeTotal = Number(stats.files) > 0 ? Number(stats.files) : null
        const inodeFree = inodeTotal === null ? null : Math.max(0, Number(stats.ffree) || 0)
        const inodeUsedPct = inodeTotal === null
          ? null
          : round((inodeTotal - inodeFree) / inodeTotal * 100)
        filesystems.push({
          device,
          mount,
          fsType,
          shared: isSharedFilesystem(fsType, device),
          totalBytes,
          usedBytes,
          freeBytes,
          availableBytes,
          usedPct: round(usedBytes / totalBytes * 100),
          inodeTotal,
          inodeFree,
          inodeUsedPct,
        })
      } catch {
        // A mount can vanish between /proc/mounts and statfs; skip it.
      }
    }
    filesystems.sort((left, right) => {
      if (left.mount === '/') return -1
      if (right.mount === '/') return 1
      return (right.usedPct ?? 0) - (left.usedPct ?? 0)
    })
    return filesystems.slice(0, 16)
  }

  async readDiskIo() {
    const text = await readFile('/proc/diskstats', 'utf8')
    const now = Date.now()
    const previous = this.previous.disks
    const next = new Map()
    const devices = []
    for (const line of text.split('\n')) {
      const parts = line.trim().split(/\s+/)
      if (parts.length < 14) continue
      const device = parts[2]
      if (!WHOLE_DISK_PATTERN.test(device)) continue
      const reads = Number(parts[3])
      const sectorsRead = Number(parts[5])
      const writes = Number(parts[7])
      const sectorsWritten = Number(parts[9])
      const ioMs = Number(parts[12])
      if (![reads, sectorsRead, writes, sectorsWritten, ioMs].every(Number.isFinite)) continue
      const old = previous.get(device)
      let readBytesPerSec = null
      let writeBytesPerSec = null
      let readIops = null
      let writeIops = null
      let busyPct = null
      if (old !== undefined && now > old.at) {
        const seconds = (now - old.at) / 1000
        readBytesPerSec = Math.max(0, (sectorsRead - old.sectorsRead) * SECTOR_BYTES / seconds)
        writeBytesPerSec = Math.max(0, (sectorsWritten - old.sectorsWritten) * SECTOR_BYTES / seconds)
        readIops = Math.max(0, (reads - old.reads) / seconds)
        writeIops = Math.max(0, (writes - old.writes) / seconds)
        busyPct = clamp((ioMs - old.ioMs) / (now - old.at) * 100)
      }
      devices.push({
        device,
        readBytesPerSec: round(readBytesPerSec),
        writeBytesPerSec: round(writeBytesPerSec),
        readIops: round(readIops),
        writeIops: round(writeIops),
        busyPct: round(busyPct),
      })
      next.set(device, { at: now, reads, sectorsRead, writes, sectorsWritten, ioMs })
    }
    this.previous.disks = next
    devices.sort((left, right) => (right.busyPct ?? -1) - (left.busyPct ?? -1))
    return devices.slice(0, 12)
  }

  async readTrafficCounters() {
    const text = await readFile('/proc/net/dev', 'utf8')
    const counters = new Map()
    for (const line of text.split('\n')) {
      if (!line.includes(':')) continue
      const separator = line.indexOf(':')
      const name = line.slice(0, separator).trim()
      if (!name || name === 'lo') continue
      const values = line.slice(separator + 1).trim().split(/\s+/).map(Number)
      if (values.length < 16 || !values.every(Number.isFinite)) continue
      counters.set(name, {
        rxBytes: values[0],
        rxPackets: values[1],
        rxErrors: values[2],
        rxDrops: values[3],
        txBytes: values[8],
        txPackets: values[9],
        txErrors: values[10],
        txDrops: values[11],
      })
    }
    return counters
  }

  async readBootId() {
    try {
      return (await readFile('/proc/sys/kernel/random/boot_id', 'utf8')).trim()
    } catch {
      return null
    }
  }

  async ensureTrafficState() {
    if (this.trafficState !== null) return this.trafficState
    let state = null
    try {
      const parsed = JSON.parse(await readFile(this.statePath, 'utf8'))
      if (parsed !== null && typeof parsed === 'object'
        && typeof parsed.date === 'string'
        && parsed.interfaces !== null && typeof parsed.interfaces === 'object') {
        state = parsed
      }
    } catch {
      // The state file is optional; a missing/corrupt file starts a fresh day.
    }
    this.trafficState = state ?? {
      date: localDateKey(),
      bootId: null,
      interfaces: {},
      updatedAt: null,
    }
    return this.trafficState
  }

  async saveTrafficState(force = false) {
    if (this.trafficState === null) return
    if (!force && Date.now() - this.lastTrafficSaveAt < TRAFFIC_SAVE_MS) return
    try {
      await mkdir(dirname(this.statePath), { recursive: true })
      const temporary = `${this.statePath}.${process.pid}.tmp`
      await writeFile(temporary, `${JSON.stringify(this.trafficState)}\n`, { mode: 0o600 })
      await rename(temporary, this.statePath)
      this.lastTrafficSaveAt = Date.now()
    } catch {
      // Daily totals remain available in memory even when state persistence fails.
    }
  }

  async updateDailyTraffic(counters) {
    if (this.trafficPending !== null) await this.trafficPending
    this.trafficPending = this.updateDailyTrafficInternal(counters)
    try {
      return await this.trafficPending
    } finally {
      this.trafficPending = null
    }
  }

  async updateDailyTrafficInternal(counters) {
    const state = await this.ensureTrafficState()
    const today = localDateKey()
    const bootId = await this.readBootId()
    const bootChanged = state.bootId !== null && bootId !== null && state.bootId !== bootId
    if (state.date !== today) {
      state.date = today
      state.bootId = bootId
      state.interfaces = {}
    } else if (bootChanged) {
      for (const entry of Object.values(state.interfaces)) {
        entry.lastRx = null
        entry.lastTx = null
      }
      state.bootId = bootId
    }
    if (state.bootId === null) state.bootId = bootId
    const daily = new Map()
    for (const [name, current] of counters) {
      const existed = state.interfaces[name] !== undefined
      let entry = state.interfaces[name]
      if (entry === undefined || !Number.isFinite(entry.dayRx) || !Number.isFinite(entry.dayTx)) {
        entry = { lastRx: current.rxBytes, lastTx: current.txBytes, dayRx: 0, dayTx: 0 }
      }
      let deltaRx = 0
      let deltaTx = 0
      if (Number.isFinite(entry.lastRx) && Number.isFinite(entry.lastTx)) {
        if (current.rxBytes >= entry.lastRx && current.txBytes >= entry.lastTx) {
          deltaRx = current.rxBytes - entry.lastRx
          deltaTx = current.txBytes - entry.lastTx
        } else {
          // Counter reset or interface recreated: count what is visible since reset.
          deltaRx = current.rxBytes
          deltaTx = current.txBytes
        }
      } else if (existed && bootChanged) {
        // A reboot resets /proc/net/dev counters; keep the saved day total and add
        // the traffic accumulated since the new boot.
        deltaRx = current.rxBytes
        deltaTx = current.txBytes
      }
      entry.dayRx += deltaRx
      entry.dayTx += deltaTx
      entry.lastRx = current.rxBytes
      entry.lastTx = current.txBytes
      state.interfaces[name] = entry
      daily.set(name, { rxBytesToday: entry.dayRx, txBytesToday: entry.dayTx })
    }
    for (const name of Object.keys(state.interfaces)) {
      if (!counters.has(name)) delete state.interfaces[name]
    }
    state.updatedAt = new Date().toISOString()
    this.trafficState = state
    await this.saveTrafficState()
    return daily
  }

  /** Refresh daily traffic counters without collecting the heavier metrics. */
  async sampleTraffic() {
    const counters = await this.readTrafficCounters()
    await this.updateDailyTraffic(counters)
  }

  async readNetwork() {
    const trafficCounters = await this.readTrafficCounters()
    const daily = await this.updateDailyTraffic(trafficCounters)
    const interfaceAddresses = os.networkInterfaces()
    const now = Date.now()
    const previous = this.previous.networks
    const next = new Map()
    const interfaces = []
    for (const [name, counters] of trafficCounters) {
      const old = previous.get(name)
      let rxBytesPerSec = null
      let txBytesPerSec = null
      let rxPacketsPerSec = null
      let txPacketsPerSec = null
      let errorsPerSec = null
      let dropsPerSec = null
      if (old !== undefined && now > old.at) {
        const seconds = (now - old.at) / 1000
        rxBytesPerSec = Math.max(0, (counters.rxBytes - old.rxBytes) / seconds)
        txBytesPerSec = Math.max(0, (counters.txBytes - old.txBytes) / seconds)
        rxPacketsPerSec = Math.max(0, (counters.rxPackets - old.rxPackets) / seconds)
        txPacketsPerSec = Math.max(0, (counters.txPackets - old.txPackets) / seconds)
        errorsPerSec = Math.max(0, ((counters.rxErrors + counters.txErrors)
          - (old.rxErrors + old.txErrors)) / seconds)
        dropsPerSec = Math.max(0, ((counters.rxDrops + counters.txDrops)
          - (old.rxDrops + old.txDrops)) / seconds)
      }
      let operstate = 'up'
      let speedMbps = null
      try {
        operstate = (await readFile(`/sys/class/net/${name}/operstate`, 'utf8')).trim()
      } catch {
        // Virtual interfaces may not expose operstate; keep the default.
      }
      try {
        const speed = Number((await readFile(`/sys/class/net/${name}/speed`, 'utf8')).trim())
        if (Number.isFinite(speed) && speed > 0) speedMbps = speed
      } catch {
        // Virtual interfaces usually return EINVAL for speed.
      }
      let mtu = null
      try {
        const value = Number((await readFile(`/sys/class/net/${name}/mtu`, 'utf8')).trim())
        if (Number.isFinite(value) && value > 0) mtu = value
      } catch {
        // Some virtual interfaces do not expose an MTU file.
      }
      const ipv4 = []
      const ipv6 = []
      let mac = null
      for (const addressInfo of interfaceAddresses[name] ?? []) {
        if (addressInfo.internal) continue
        const family = String(addressInfo.family)
        if (family === 'IPv4' || family === '4') ipv4.push(addressInfo.address)
        else if (family === 'IPv6' || family === '6') ipv6.push(addressInfo.address)
        if (mac === null && addressInfo.mac && addressInfo.mac !== '00:00:00:00:00:00') {
          mac = addressInfo.mac
        }
      }
      const linkRate = speedMbps === null || (rxBytesPerSec === null && txBytesPerSec === null)
        ? null
        : Math.max(rxBytesPerSec ?? 0, txBytesPerSec ?? 0) * 8 / (speedMbps * 1_000_000) * 100
      const dailyCounters = daily.get(name)
      interfaces.push({
        interface: name,
        up: operstate === 'up' || operstate === 'unknown',
        virtual: isVirtualInterface(name),
        speedMbps,
        mtu,
        mac,
        ipv4: [...new Set(ipv4)],
        ipv6: [...new Set(ipv6)],
        rxBytesToday: dailyCounters?.rxBytesToday ?? 0,
        txBytesToday: dailyCounters?.txBytesToday ?? 0,
        rxBytesPerSec: round(rxBytesPerSec),
        txBytesPerSec: round(txBytesPerSec),
        rxPacketsPerSec: round(rxPacketsPerSec),
        txPacketsPerSec: round(txPacketsPerSec),
        errorsPerSec: round(errorsPerSec, 2),
        dropsPerSec: round(dropsPerSec, 2),
        utilizationPct: round(linkRate),
      })
      next.set(name, { at: now, ...counters })
    }
    this.previous.networks = next
    interfaces.sort((left, right) =>
      (right.rxBytesPerSec ?? 0) + (right.txBytesPerSec ?? 0)
      - (left.rxBytesPerSec ?? 0) - (left.txBytesPerSec ?? 0))
    return interfaces.slice(0, 12)
  }

  async readNetworkSummary() {
    const routes = await readFile('/proc/net/route', 'utf8')
    let defaultGateway = null
    let defaultInterface = null
    for (const line of routes.split('\n').slice(1)) {
      const parts = line.trim().split(/\s+/)
      if (parts.length < 4 || parts[1] !== '00000000') continue
      const flags = Number.parseInt(parts[3], 16)
      if (!Number.isFinite(flags) || (flags & 0x2) === 0) continue
      defaultGateway = hexToIpv4(parts[2])
      defaultInterface = parts[0]
      if (defaultGateway !== null) break
    }
    let dns = []
    try {
      const resolv = await readFile('/etc/resolv.conf', 'utf8')
      dns = [...resolv.matchAll(/^\s*nameserver\s+(\S+)/gm)].map(match => match[1])
    } catch {
      // DNS configuration is optional and may be managed by a local resolver.
    }
    return { defaultGateway, defaultInterface, dns: [...new Set(dns)] }
  }

  async readLoad() {
    const parts = (await readFile('/proc/loadavg', 'utf8')).trim().split(/\s+/)
    const [running = null, total = null] = (parts[3] ?? '').split('/').map(Number)
    return {
      one: Number(parts[0]),
      five: Number(parts[1]),
      fifteen: Number(parts[2]),
      running: Number.isFinite(running) ? running : null,
      total: Number.isFinite(total) ? total : null,
    }
  }

  async readProcesses(memTotalBytes) {
    const entries = await readdir('/proc', { withFileTypes: true })
    const pids = entries
      .filter(entry => entry.isDirectory() && /^\d+$/.test(entry.name))
      .map(entry => Number(entry.name))
    const now = Date.now()
    const previous = this.previous.processes
    const next = new Map()
    const processes = []
    for (const pid of pids) {
      try {
        const stat = await readFile(`/proc/${pid}/stat`, 'utf8')
        const match = stat.match(/^(\d+) \((.*)\) ([A-Z]) (.*)$/s)
        if (match === null) continue
        const fields = match[4].trim().split(/\s+/)
        const utime = Number(fields[10])
        const stime = Number(fields[11])
        const rssPages = Number(fields[20])
        if (![utime, stime, rssPages].every(Number.isFinite)) continue
        const cpuMs = (utime + stime) * 1000 / CLK_TCK
        const old = previous.get(pid)
        let cpuPct = null
        if (old !== undefined && now > old.at) {
          cpuPct = Math.max(0, (cpuMs - old.cpuMs) / (now - old.at) * 100)
        }
        const rssBytes = Math.max(0, rssPages * PAGE_BYTES)
        processes.push({
          pid,
          name: match[2],
          state: match[3],
          cpuPct: round(cpuPct),
          memPct: memTotalBytes !== null && memTotalBytes > 0
            ? round(rssBytes / memTotalBytes * 100)
            : null,
          rssBytes,
        })
        next.set(pid, { at: now, cpuMs })
      } catch {
        // A process can exit mid-scan; skip it.
      }
    }
    this.previous.processes = next
    processes.sort((left, right) => {
      const leftCpu = left.cpuPct ?? -1
      const rightCpu = right.cpuPct ?? -1
      if (rightCpu !== leftCpu) return rightCpu - leftCpu
      return (right.rssBytes ?? 0) - (left.rssBytes ?? 0)
    })
    return { total: pids.length, top: processes.slice(0, 10) }
  }
}
