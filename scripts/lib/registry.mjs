/**
 * 单元登记表与生成索引的共享实现。
 *
 * 被 validate / smoke / test / release / new-plugin / new-skill / sync-index 共同引用：
 * 单一来源决定"单元在哪、版本是什么、changelog 怎么算、索引怎么渲染"。
 * 只依赖 node: 内置模块，零第三方依赖。
 */
import { existsSync, readFileSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')

export const KINDS = ['plugin', 'skill']
export const STATUSES = ['experimental', 'stable', 'deprecated', 'archived']

const KIND_LABEL = { plugin: '插件', skill: 'Skill' }
const STATUS_LABEL = { experimental: '实验', stable: '稳定', deprecated: '弃用', archived: '归档' }

const REGISTRY_PATH = join(ROOT, 'registry', 'units.json')
const README_PATH = join(ROOT, 'README.md')
const INDEX_PATH = join(ROOT, 'docs', 'INDEX.md')

const UNITS_BEGIN = '<!-- units:begin 由 scripts/sync-index.mjs 生成，请勿手改 -->'
const UNITS_END = '<!-- units:end -->'

const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/

export function isSemver(value) {
  return typeof value === 'string' && SEMVER.test(value)
}

/** 递增主/次/修订号；预发布后缀在递增时丢弃。 */
export function bumpSemver(version, kind) {
  if (!isSemver(version)) throw new Error(`不是合法 semver：${version}`)
  const [major, minor, patch] = version.split('-')[0].split('+')[0].split('.').map(Number)
  if (kind === 'major') return `${major + 1}.0.0`
  if (kind === 'minor') return `${major}.${minor + 1}.0`
  if (kind === 'patch') return `${major}.${minor}.${patch + 1}`
  throw new Error(`bump 只能是 patch / minor / major：${kind}`)
}

/** 单元目录：packages/<slug> 或 skills/<slug>。 */
export function unitDir(unit) {
  return join(ROOT, unit.kind === 'skill' ? 'skills' : 'packages', unit.slug)
}

/** 单元 changelog 路径。 */
export function changelogPath(unit) {
  return join(unitDir(unit), 'CHANGELOG.md')
}

/** 取 changelog 第一个 `## [x.y.z] - 日期` 版本号；没有则 null。 */
export function firstChangelogVersion(text) {
  const match = /^##\s+\[([^\]]+)\]\s+-\s+\S+/m.exec(text)
  return match === null ? null : match[1]
}

/** tag 名：`<slug>@v<version>`。 */
export function tagName(unit, version) {
  return `${unit.slug}@v${version}`
}

export function findUnit(registry, slug) {
  return registry.units.find(unit => unit.slug === slug)
}

export async function readRegistry() {
  return JSON.parse(await readFile(REGISTRY_PATH, 'utf8'))
}

export async function writeRegistry(registry) {
  await writeFile(REGISTRY_PATH, `${JSON.stringify(registry, null, 2)}\n`)
}

function unitEntryLink(unit, prefix) {
  if (unit.kind === 'skill') return `[\`skills/${unit.slug}/SKILL.md\`](${prefix}skills/${unit.slug}/SKILL.md)`
  return `[\`packages/${unit.slug}\`](${prefix}packages/${unit.slug})`
}

function renderTable(registry, prefix) {
  const lines = [
    '| 类型 | 单元 | 版本 | 状态 | 入口 | 说明 |',
    '| --- | --- | --- | --- | --- | --- |',
  ]
  for (const unit of registry.units) {
    const kind = KIND_LABEL[unit.kind] ?? unit.kind
    const status = STATUS_LABEL[unit.status] ?? unit.status
    lines.push(`| ${kind} | \`${unit.slug}\` | ${unit.version} | ${status} | ${unitEntryLink(unit, prefix)} | ${unit.summary} |`)
  }
  return lines.join('\n')
}

function renderReadmeBlock(registry) {
  return `${UNITS_BEGIN}\n\n${renderTable(registry, '')}\n\n${UNITS_END}`
}

function renderIndex(registry) {
  return `# 单元索引

> 由 \`scripts/sync-index.mjs\` 从 [registry/units.json](../registry/units.json) 生成，请勿手改。
> 增删单元后运行 \`node scripts/sync-index.mjs\`，再用 \`node scripts/validate.mjs --strict\` 确认索引与登记表一致。

${renderTable(registry, '../')}

## 读法

- **类型**：\`插件\` 是可安装的 bundle（\`packages/<slug>\`）；\`Skill\` 是 \`SKILL.md\`（\`skills/<slug>\`）。
- **版本**：每个单元独立 semver。插件的真值在它的 \`package.json\`，Skill 的真值在 \`registry/units.json\`；两处必须与 changelog 的最新版本段一致。
- **状态**：\`实验\` 可以先变；\`稳定\` 的改动要遵守 [约定与版本](03-conventions.md#版本) 的兼容性规则；\`弃用\` 仍可用但不再加功能；\`归档\` 只读保留。
- **入口**：插件目录下 \`package.json\` 的 \`exports["."]\` 是 Host 入口，\`docs/DETAIL.md\` 是插件详情页正文。
`
}

/**
 * 从 registry 重生成 README 的 units 区块与 docs/INDEX.md。
 * @param {{ check?: boolean }} [options] - check 为 true 时只比较不写入。
 * @returns {Promise<{ inSync: boolean, changes: string[] }>}
 */
export async function syncIndex({ check = false } = {}) {
  const registry = await readRegistry()
  const changes = []

  const readme = existsSync(README_PATH) ? readFileSync(README_PATH, 'utf8') : ''
  const start = readme.indexOf(UNITS_BEGIN)
  const end = readme.indexOf(UNITS_END)
  if (start === -1 || end === -1 || end < start) {
    throw new Error('README.md 缺少 units:begin / units:end 标记，无法生成单元索引')
  }
  const nextReadme = `${readme.slice(0, start)}${renderReadmeBlock(registry)}${readme.slice(end + UNITS_END.length)}`
  if (nextReadme !== readme) {
    changes.push('README.md')
    if (!check) await writeFile(README_PATH, nextReadme)
  }

  const nextIndex = renderIndex(registry)
  const currentIndex = existsSync(INDEX_PATH) ? readFileSync(INDEX_PATH, 'utf8') : ''
  if (nextIndex !== currentIndex) {
    changes.push('docs/INDEX.md')
    if (!check) await writeFile(INDEX_PATH, nextIndex)
  }

  return { inSync: changes.length === 0, changes }
}
