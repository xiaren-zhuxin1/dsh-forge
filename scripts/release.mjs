#!/usr/bin/env node
/**
 * 发版：改版本 → 收 changelog → 重生成索引 → 校验 → 提交 → 打 tag。
 *
 * 用法：
 *   node scripts/release.mjs <slug> --bump patch|minor|major   语义递增
 *   node scripts/release.mjs <slug> --set 1.2.3                指定版本
 *   node scripts/release.mjs <slug> --tag-only                 只打 tag（首次入库补 tag）
 *
 * 选项：--dry-run 只打印计划；--no-commit 不提交；--no-tag 不打 tag；--no-validate 跳过校验
 *
 * 版本真值：插件写在 package.json，Skill 写在 registry/units.json；两处都同步 registry，
 * 并保证 CHANGELOG 的首个版本段与之一致（validate 会再查一遍）。
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  ROOT,
  bumpSemver,
  changelogPath,
  findUnit,
  isSemver,
  readRegistry,
  syncIndex,
  tagName,
  unitDir,
  writeRegistry,
} from './lib/registry.mjs'

function usage(message) {
  if (message !== undefined) console.error(`\n✗ ${message}`)
  console.error(`
用法: node scripts/release.mjs <slug> (--bump patch|minor|major | --set X.Y.Z | --tag-only) [选项]

  --dry-run       只打印计划，不写文件、不提交
  --no-commit     只改文件，不 git commit
  --no-tag        不创建 tag
  --no-validate   跳过发版前的 validate --strict
`)
  process.exit(1)
}

const argv = process.argv.slice(2)
const positional = []
const options = { dryRun: false, commit: true, tag: true, validate: true }
for (let index = 0; index < argv.length; index += 1) {
  const arg = argv[index]
  if (!arg.startsWith('--')) {
    positional.push(arg)
    continue
  }
  const key = arg.slice(2)
  if (['dry-run', 'no-commit', 'no-tag', 'no-validate'].includes(key)) {
    if (key === 'dry-run') options.dryRun = true
    if (key === 'no-commit') options.commit = false
    if (key === 'no-tag') options.tag = false
    if (key === 'no-validate') options.validate = false
    continue
  }
  if (['bump', 'set'].includes(key)) {
    const value = argv[index + 1]
    if (value === undefined || value.startsWith('--')) usage(`--${key} 需要一个值`)
    options[key] = value
    index += 1
    continue
  }
  if (key === 'tag-only') {
    options.tagOnly = true
    continue
  }
  if (key === 'help') usage()
  usage(`未知选项 --${key}`)
}

const slug = positional[0]
if (slug === undefined) usage('缺少 <slug>')

const modes = [options.bump !== undefined, options.set !== undefined, options.tagOnly === true].filter(Boolean)
if (modes.length !== 1) usage('必须且只能给一个：--bump / --set / --tag-only')

const registry = await readRegistry()
const unit = findUnit(registry, slug)
if (unit === undefined) usage(`registry/units.json 里没有 ${slug}；先登记或检查 slug`)

const current = unit.version
if (!isSemver(current)) usage(`registry 里的版本不是 semver：${current}`)

let next = current
if (options.bump !== undefined) {
  if (!['patch', 'minor', 'major'].includes(options.bump)) usage('--bump 只能是 patch / minor / major')
  next = bumpSemver(current, options.bump)
} else if (options.set !== undefined) {
  if (!isSemver(options.set)) usage(`--set 需要 x.y.z：${options.set}`)
  next = options.set
}

const tag = tagName(unit, next)
const dir = unitDir(unit)
const logPath = changelogPath(unit)
const date = new Date().toISOString().slice(0, 10)

function run(command, args, { allowFailure = false } = {}) {
  const result = spawnSync(command, args, { cwd: ROOT, encoding: 'utf8' })
  if (result.status !== 0 && !allowFailure) {
    throw new Error(`${command} ${args.join(' ')} 失败：${(result.stderr ?? result.stdout ?? '').trim()}`)
  }
  return result
}

function gitState() {
  const staged = run('git', ['diff', '--cached', '--quiet'], { allowFailure: true })
  return { hasStaged: staged.status !== 0 }
}

function tagExists() {
  return run('git', ['rev-parse', '-q', '--verify', `refs/tags/${tag}`], { allowFailure: true }).status === 0
}

function promoteChangelog(text, version) {
  const lines = text.split(/\r?\n/)
  const start = lines.findIndex(line => /^##\s+Unreleased\s*$/.test(line))
  if (start === -1) throw new Error('CHANGELOG.md 缺少 `## Unreleased` 段')
  let end = lines.findIndex((line, index) => index > start && /^##\s+/.test(line))
  if (end === -1) end = lines.length
  const body = lines.slice(start + 1, end).join('\n').trim()
  if (body === '') throw new Error('Unreleased 段是空的：先把这次改动写进去再发版')
  const rebuilt = [
    ...lines.slice(0, start),
    '## Unreleased',
    '',
    `## [${version}] - ${date}`,
    '',
    body,
    '',
    ...lines.slice(end),
  ]
  return `${rebuilt.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd()}\n`
}

console.log(`发布 ${slug}：${current} → ${next}${options.tagOnly ? '（仅打 tag）' : ''}`)
if (tagExists()) {
  console.error(`✗ tag ${tag} 已存在。tag 不移动、不复用；发错了请递增一个新版本。`)
  process.exit(1)
}

if (options.dryRun) {
  console.log(`  计划：${options.tagOnly ? '不改变版本与 changelog' : `写版本 ${next}、收 changelog`}`)
  console.log(`  计划：node scripts/sync-index.mjs && node scripts/validate.mjs --strict`)
  console.log(`  计划：git commit -m "chore(release): ${slug}@${next}" && git tag -a ${tag}`)
  process.exit(0)
}

if (!options.tagOnly) {
  // 1. 版本真值
  if (unit.kind === 'plugin') {
    const manifestPath = join(dir, 'package.json')
    const manifestText = await readFile(manifestPath, 'utf8')
    const replaced = manifestText.replace(/("version"\s*:\s*")[^"]+(")/, `$1${next}$2`)
    if (replaced === manifestText && next !== current) throw new Error('package.json 里没有找到 version 字段')
    await writeFile(manifestPath, replaced)
  }
  unit.version = next
  await writeRegistry(registry)

  // 2. changelog：把 Unreleased 收成版本段
  if (next !== current) {
    const text = await readFile(logPath, 'utf8')
    await writeFile(logPath, promoteChangelog(text, next))
  }
}

// 3. 重建索引
const index = await syncIndex()
if (index.changes.length > 0) console.log(`  索引已更新：${index.changes.join('、')}`)

// 4. 校验
if (options.validate) {
  const result = run(process.execPath, [join(ROOT, 'scripts', 'validate.mjs'), '--strict'], { allowFailure: true })
  process.stdout.write(result.stdout ?? '')
  if (result.status !== 0) {
    console.error('✗ 校验未通过，已中止发版（文件已改，可用 git restore 回滚）')
    process.exit(1)
  }
}

// 5. 提交
if (options.commit && !options.tagOnly) {
  run('git', ['add', '-A'])
  if (gitState().hasStaged) {
    run('git', ['commit', '-m', `chore(release): ${slug}@${next}`])
    console.log(`  已提交 chore(release): ${slug}@${next}`)
  } else {
    console.log('  没有文件变化，跳过提交')
  }
}

// 6. tag
if (options.tag) {
  run('git', ['tag', '-a', tag, '-m', `${slug} ${next}`])
  console.log(`  已打 tag ${tag}`)
}

console.log(`
完成。推送：
  git push && git push --tags
`)