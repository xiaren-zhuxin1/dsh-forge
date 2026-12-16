#!/usr/bin/env node
/**
 * dsh-forge 静态校验器。
 *
 * 只做静态结构校验：manifest 字段、patch 方言、运行时入口语法、locale/meta、
 * 图标字节、files 覆盖、SKILL.md frontmatter。不安装插件、不启动 DSH，
 * 因此"校验通过"只代表仓库内结构自洽，真实激活仍需在 DSH 里装一次看结果。
 *
 * 用法：
 *   node scripts/validate.mjs             # 全量校验
 *   node scripts/validate.mjs echo-tool   # 只校验某个 package
 *   node scripts/validate.mjs --strict    # 把 warning 也当作失败
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  KINDS,
  STATUSES,
  changelogPath,
  firstChangelogVersion,
  isSemver,
  readRegistry,
  syncIndex,
  unitDir,
} from './lib/registry.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const ICON_LIMIT = 256 * 1024
/** 不进 `files` 的仓库内文件：npm 自带 README/package.json，CHANGELOG 与测试不随包分发。 */
const NON_SHIPPED = new Set(['package.json', 'cordis.patch.yml', 'CHANGELOG.md', 'README.md'])

/** @type {{level: 'error' | 'warn', scope: string, message: string}[]} */
const findings = []
const fail = (scope, message) => findings.push({ level: 'error', scope, message })
const warn = (scope, message) => findings.push({ level: 'warn', scope, message })

const argv = process.argv.slice(2)
const strict = argv.includes('--strict')
const only = argv.filter(arg => !arg.startsWith('--'))

// ---------------------------------------------------------------------------
// 极简 YAML 子集解析：块状 sequence / mapping、行内标量、`{}` / `[]`、注释。
// 只覆盖 cordis.patch.yml 用到的那一片语法；`!!js` 记为字符串标签，不做求值。
// ---------------------------------------------------------------------------
function parseYaml(source) {
  const lines = []
  source.split(/\r?\n/).forEach((line, index) => {
    const trimmed = line.trim()
    if (trimmed === '' || trimmed.startsWith('#')) return
    if (line.includes('\t')) throw new Error(`第 ${index + 1} 行含制表符，DSH 的 YAML 只用空格缩进`)
    const indent = line.length - line.trimStart().length
    lines.push({ indent, text: line.trim(), line: index + 1 })
  })

  // 把 `- key: value` 拆成 `-` 与缩进 +2 的 `key: value`，让映射项与后续行对齐。
  const normalized = []
  for (const entry of lines) {
    if (entry.text === '-' || !entry.text.startsWith('- ')) {
      normalized.push(entry)
      continue
    }
    const rest = entry.text.slice(2).trim()
    normalized.push({ indent: entry.indent, text: '-', line: entry.line })
    if (/^[^:]+:(\s|$)/.test(rest)) {
      normalized.push({ indent: entry.indent + 2, text: rest, line: entry.line })
    } else if (rest.startsWith('!!js')) {
      normalized.push({ indent: entry.indent + 2, text: rest, line: entry.line })
    } else {
      normalized.push({ indent: entry.indent + 2, text: `"${rest}"`, line: entry.line })
    }
  }

  let cursor = 0
  const peek = () => normalized[cursor]

  function parseScalar(text, line) {
    if (text === '{}') return {}
    if (text === '[]') return []
    if (/^'.*'$/.test(text)) return text.slice(1, -1).replace(/''/g, "'")
    if (/^".*"$/.test(text)) return text.slice(1, -1)
    if (text === 'null' || text === '~') return null
    if (text === 'true') return true
    if (text === 'false') return false
    if (/^-?\d+$/.test(text)) return Number(text)
    if (text.startsWith('!!js')) return { __js: text.slice(4).trim() }
    if (text.startsWith('!')) return { __tag: text }
    return text
  }

  function parseNode(indent) {
    const head = peek()
    if (head === undefined || head.indent !== indent) {
      throw new Error(`第 ${head?.line ?? '末尾'} 行缩进不连续，期望 ${indent} 个空格`)
    }
    return head.text === '-' ? parseSequence(indent) : parseMapping(indent)
  }

  function parseSequence(indent) {
    const out = []
    for (;;) {
      const head = peek()
      if (head === undefined || head.indent !== indent || head.text !== '-') return out
      cursor += 1
      const next = peek()
      if (next === undefined || next.indent < indent) out.push(null)
      else if (next.indent === indent) out.push(null)
      else out.push(parseNode(next.indent))
    }
  }

  function parseMapping(indent) {
    const out = {}
    for (;;) {
      const head = peek()
      if (head === undefined || head.indent !== indent || head.text === '-') return out
      const match = /^([^:]+):(?:\s+(.*))?$/.exec(head.text)
      if (match === null) throw new Error(`第 ${head.line} 行不是 key: value 形式：${head.text}`)
      const key = match[1].trim()
      const rest = (match[2] ?? '').trim()
      if (Object.hasOwn(out, key)) throw new Error(`第 ${head.line} 行重复键 ${key}`)
      cursor += 1
      if (rest !== '') {
        out[key] = parseScalar(rest, head.line)
        continue
      }
      const next = peek()
      out[key] = next !== undefined && next.indent > indent ? parseNode(next.indent) : null
    }
  }

  return parseNode(peek()?.indent ?? 0)
}

// ---------------------------------------------------------------------------
// 文件级工具
// ---------------------------------------------------------------------------
function listFiles(dir, base = dir) {
  const out = []
  for (const name of readdirSync(dir).sort()) {
    if (name === 'node_modules' || name === '.git') continue
    const full = join(dir, name)
    if (statSync(full).isDirectory()) out.push(...listFiles(full, base))
    else out.push(relative(base, full).split('\\').join('/'))
  }
  return out
}

function globToRegExp(pattern) {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*/g, '\u0000')
    .replace(/\*/g, '[^/]*')
    .replace(/\u0000/g, '.*')
  return new RegExp(`^${escaped}$`)
}

async function checkSyntax(scope, filePath, isModule) {
  if (!existsSync(filePath)) return
  const run = target => {
    try {
      execFileSync(process.execPath, ['--check', target], { stdio: 'pipe' })
      return null
    } catch (error) {
      return (error.stderr?.toString() || error.message).trim().split('\n').slice(0, 3).join(' ')
    }
  }
  const direct = run(filePath)
  if (direct === null) return
  if (!isModule) {
    fail(scope, `JS 语法错误 ${relative(ROOT, filePath)}: ${direct}`)
    return
  }
  // node --check 默认按 CommonJS 解析；ESM 入口复制成 .mjs 再查一次。
  const temp = await mkdtemp(join(tmpdir(), 'dsh-forge-'))
  try {
    const shadow = join(temp, 'entry.mjs')
    await writeFile(shadow, readFileSync(filePath))
    const asModule = run(shadow)
    if (asModule !== null) fail(scope, `JS 语法错误 ${relative(ROOT, filePath)}: ${asModule}`)
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
}

function readJson(scope, filePath) {
  try {
    return JSON.parse(readFileSync(filePath, 'utf8'))
  } catch (error) {
    fail(scope, `${relative(ROOT, filePath)} 不是合法 JSON：${error.message}`)
    return null
  }
}

function iconKind(bytes) {
  const head = bytes.subarray(0, 16)
  if (head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png'
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'jpeg'
  if (head.subarray(0, 4).toString('latin1') === 'RIFF' && head.subarray(8, 12).toString('latin1') === 'WEBP') return 'webp'
  const text = bytes.subarray(0, 4096).toString('utf8')
  if (/<svg[\s>]/i.test(text)) return 'svg'
  return null
}

// ---------------------------------------------------------------------------
// 插件包校验
// ---------------------------------------------------------------------------
async function checkPackage(slug) {
  const scope = `packages/${slug}`
  const dir = join(ROOT, 'packages', slug)
  const manifestPath = join(dir, 'package.json')
  if (!existsSync(manifestPath)) {
    fail(scope, '缺少 package.json')
    return
  }
  const manifest = readJson(scope, manifestPath)
  if (manifest === null) return

  if (typeof manifest.name !== 'string' || !/^(@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/.test(manifest.name)) {
    fail(scope, 'package.json 的 name 缺失或不是合法包名')
  }
  if (manifest.private !== true) warn(scope, '本地插件建议 private: true，避免误发布到 npm')
  if (manifest.type !== 'module') warn(scope, 'type: module 是 DSH 插件的默认形态')

  // 运行时入口
  const main = manifest.exports?.['.'] ?? manifest.main
  const mainPath = typeof main === 'string' ? join(dir, main) : null
  if (mainPath === null) fail(scope, 'exports["."] 未指向运行时入口')
  else if (!existsSync(mainPath)) fail(scope, `运行时入口不存在：${main}`)
  else await checkSyntax(scope, mainPath, manifest.type === 'module')

  // bundle patch
  const patchRel = manifest.dsh?.bundle?.patch
  if (typeof patchRel !== 'string') {
    fail(scope, '缺少 dsh.bundle.patch，Plugin Manager 不会把它当 bundle')
  } else {
    const patchPath = join(dir, patchRel)
    if (!existsSync(patchPath)) fail(scope, `patch 文件不存在：${patchRel}`)
    else checkPatch(scope, patchPath, manifest)
  }

  // Web 客户端半区
  const client = manifest.dsh?.client
  if (client !== undefined) {
    if (client.platform !== 'web') warn(scope, 'dsh.client.platform 目前只有 web')
    const clientTarget = manifest.exports?.['./client']
    if (typeof clientTarget !== 'string') fail(scope, '声明了 dsh.client 但缺少 exports["./client"]')
    else {
      const clientPath = join(dir, clientTarget)
      if (!existsSync(clientPath)) fail(scope, `客户端入口不存在：${clientTarget}`)
      else {
        await checkSyntax(scope, clientPath, manifest.type === 'module')
        const source = readFileSync(clientPath, 'utf8')
        if (!source.includes('__ModuleLoader__')) {
          fail(scope, 'client.js 必须通过 window.__ModuleLoader__.load({ id, factory }) 注册')
        }
      }
    }
    if (client.immediately !== true) warn(scope, 'UI 插件通常需要 dsh.client.immediately: true')
  }

  // locale / meta
  const localeDir = join(dir, 'locale')
  const meta = {}
  for (const locale of ['en', 'zh']) {
    const file = join(localeDir, `${locale}.json`)
    if (!existsSync(file)) {
      fail(scope, `缺少 locale/${locale}.json`)
      continue
    }
    const values = readJson(scope, file)
    if (values === null) continue
    for (const field of ['title', 'description']) {
      const value = values.meta?.[field]
      if (typeof value !== 'string' || value.trim() === '') fail(scope, `locale/${locale}.json 缺少 meta.${field}`)
    }
    if (locale === 'en') {
      const title = values.meta?.title
      if (typeof title === 'string' && title.trim() !== title) warn(scope, 'meta.title 有多余空白')
      if (typeof title === 'string' && /\b(my|template|plugin)\b/i.test(title)) {
        warn(scope, 'meta.title 像是模板文案，改成这个插件真正做的事')
      }
    }
    if (locale === 'zh' && typeof values.meta?.title === 'string') {
      // 中文标题只需要存在即可，不强制语气。
    }
    for (const [key, value] of Object.entries(values.meta ?? {})) meta[key] = value
  }

  // 详情文档
  if (typeof meta.detail === 'string') {
    const detailPath = join(dir, meta.detail)
    if (!existsSync(detailPath)) fail(scope, `meta.detail 指向的文件不存在：${meta.detail}`)
    else if (statSync(detailPath).size > 1024 * 1024) fail(scope, `meta.detail 超过 1 MiB：${meta.detail}`)
  } else {
    warn(scope, '未提供 meta.detail，插件详情页会回退到 README')
  }

  // 图标
  const iconRel = manifest.icon ?? manifest.exports?.['./icon']
  if (typeof iconRel !== 'string') {
    warn(scope, '未导出 ./icon，Plugin Manager 会用默认图')
  } else {
    const iconPath = join(dir, iconRel)
    if (!existsSync(iconPath)) fail(scope, `图标不存在：${iconRel}`)
    else {
      const stat = statSync(iconPath)
      if (stat.size > ICON_LIMIT) fail(scope, `图标超过 256 KiB：${stat.size} 字节`)
      const bytes = readFileSync(iconPath)
      if (iconKind(bytes) === null) fail(scope, `图标字节无法识别为 svg/png/jpeg/webp：${iconRel}`)
      relCheck(scope, iconRel)
    }
  }

  // files 覆盖（本地目录安装会链接整个目录，打包发布才依赖 files）
  const files = Array.isArray(manifest.files) ? manifest.files.map(String) : []
  const all = listFiles(dir)
  if (files.length === 0) warn(scope, '未声明 files，打包发布时会漏文件')
  else {
    const patterns = files.map(globToRegExp)
    // npm 语义：files 里的目录表示"整个目录"。用显式目录名覆盖其内容。
    const dirPrefixes = files.filter((entry) => {
      if (entry.includes('*')) return false
      const full = join(dir, entry)
      return existsSync(full) && statSync(full).isDirectory()
    })
    for (const file of all) {
      if (NON_SHIPPED.has(file) || file.startsWith('test/') || file === (manifest.icon ?? null)) continue
      const covered = patterns.some(pattern => pattern.test(file))
        || dirPrefixes.some(prefix => file.startsWith(`${prefix}/`))
      if (!covered) warn(scope, `${file} 未包含在 files 里`)
    }
  }
  for (const entry of files) {
    if (entry.includes('*')) continue
    if (!existsSync(join(dir, entry))) fail(scope, `files 声明了不存在的路径：${entry}`)
  }

  // 回归门：插件必须有单元测试，命名必须是 *.test.mjs（否则 node --test 会漏跑）
  const testDir = join(dir, 'test')
  if (!existsSync(testDir)) warn(scope, '没有 test/ 目录；以后追加需求时没有回归门')
  else {
    const tests = listFiles(testDir)
    if (tests.length === 0) warn(scope, 'test/ 目录为空')
    for (const file of tests) {
      if (!file.endsWith('.test.mjs')) warn(scope, `测试文件应命名为 *.test.mjs：test/${file}`)
    }
  }

  return manifest
}

function relCheck(scope, relPath) {
  if (relPath.startsWith('/') || relPath.startsWith('..')) fail(scope, `路径必须留在包内：${relPath}`)
}

function checkPatch(scope, patchPath, manifest) {
  let patches
  try {
    patches = parseYaml(readFileSync(patchPath, 'utf8'))
  } catch (error) {
    fail(scope, `patch 解析失败：${error.message}`)
    return
  }
  const list = Array.isArray(patches) ? patches : [patches]
  if (list.length === 0) {
    fail(scope, 'patch 为空')
    return
  }
  const ids = new Set()
  let inserted = 0
  for (const [index, patch] of list.entries()) {
    if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) {
      fail(scope, `第 ${index + 1} 个 patch 不是映射`)
      continue
    }
    const allowed = ['insert', 'id', 'name', 'config', 'disabled', 'inject', 'intercept', 'isolate', 'group']
    for (const key of Object.keys(patch)) {
      if (!allowed.includes(key)) warn(scope, `patch 出现未识别的键 ${key}`)
    }
    if (!Array.isArray(patch.insert)) {
      if (patch.insert !== undefined) fail(scope, 'insert 必须是行数组')
      continue
    }
    for (const [rowIndex, row] of patch.insert.entries()) {
      inserted += 1
      if (row === null || typeof row !== 'object' || Array.isArray(row)) {
        fail(scope, `insert[${rowIndex}] 不是映射`)
        continue
      }
      if (typeof row.id !== 'string' || row.id.trim() === '') fail(scope, `insert[${rowIndex}] 缺少 id`)
      else if (ids.has(row.id)) fail(scope, `patch 里 id 重复：${row.id}`)
      else ids.add(row.id)
      if (row.group === true) continue
      if (typeof row.name !== 'string' || row.name.trim() === '') fail(scope, `insert[${rowIndex}] 缺少 name`)
      else if (manifest?.name && row.name !== manifest.name) {
        warn(scope, `row.name (${row.name}) 与包名 (${manifest.name}) 不一致，确认是故意的`)
      }
    }
  }
  if (inserted === 0) warn(scope, 'patch 没有 insert 任何行，装上去不会产生可见效果')
}

// ---------------------------------------------------------------------------
// Skill 校验
// ---------------------------------------------------------------------------
function checkSkill(slug) {
  const scope = `skills/${slug}`
  const dir = join(ROOT, 'skills', slug)
  const file = join(dir, 'SKILL.md')
  if (!existsSync(file)) {
    fail(scope, '缺少 SKILL.md')
    return
  }
  const source = readFileSync(file, 'utf8')
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(source)
  if (match === null) {
    fail(scope, 'SKILL.md 必须以 --- YAML frontmatter 开头')
    return
  }
  const meta = {}
  for (const raw of match[1].split(/\r?\n/)) {
    if (raw.trim() === '') continue
    const sep = raw.indexOf(':')
    if (sep === -1) {
      fail(scope, `frontmatter 行不是 key: value：${raw}`)
      continue
    }
    meta[raw.slice(0, sep).trim()] = raw.slice(sep + 1).trim()
  }
  if (meta.name !== slug) fail(scope, `frontmatter name (${meta.name ?? '缺失'}) 必须等于目录名 ${slug}`)
  const description = meta.description ?? ''
  // 中文信息密度高：达标线按语种区分，避免把"写得准"误判成"写得太短"。
  const minLength = /[\u4e00-\u9fff]/.test(description) ? 24 : 40
  if (description === '') fail(scope, '缺少 description，Skill 不会被正确路由')
  else if (description.length < minLength) {
    warn(scope, `description 太短（${description.length} < ${minLength}），模型难以判断何时该加载它`)
  } else if (description.length > 1024) fail(scope, 'description 超过 1024 字符')
  if (!source.slice(match[0].length).trim().startsWith('#')) warn(scope, '正文建议以一级标题开头')

  // 引用的本地资源必须存在
  const body = source.slice(match[0].length)
  for (const ref of body.matchAll(/`(references\/[^`\s]+|scripts\/[^`\s]+|assets\/[^`\s]+)`/g)) {
    if (!existsSync(join(dir, ref[1]))) warn(scope, `正文引用了不存在的资源：${ref[1]}`)
  }
}

// ---------------------------------------------------------------------------
// 单元登记表
// ---------------------------------------------------------------------------
function checkRegistry(registry, packageSlugs, skillSlugs) {
  if (registry.schema !== 1) fail('registry', `registry/units.json 的 schema 必须是 1，当前 ${registry.schema}`)
  if (!Array.isArray(registry.units)) {
    fail('registry', 'registry/units.json 缺少 units 数组')
    return
  }
  const seen = new Set()
  for (const unit of registry.units) {
    const scope = unit.kind === 'plugin' ? `packages/${unit.slug}` : `skills/${unit.slug}`
    const key = `${unit.kind}/${unit.slug}`
    if (!KINDS.includes(unit.kind)) fail('registry', `kind 非法：${unit.kind}（${unit.slug}）`)
    if (!STATUSES.includes(unit.status)) fail(scope, `status 非法：${unit.status}`)
    if (!isSemver(unit.version)) fail(scope, `version 不是合法 semver：${unit.version}`)
    if (typeof unit.summary !== 'string' || unit.summary.trim() === '') fail(scope, 'registry 缺少 summary')
    if (seen.has(key)) fail(scope, 'registry 里重复登记')
    seen.add(key)

    if (!existsSync(unitDir(unit))) {
      fail(scope, 'registry 登记了不存在的单元目录')
      continue
    }

    const logPath = changelogPath(unit)
    if (!existsSync(logPath)) fail(scope, '缺少单元 CHANGELOG.md')
    else {
      const latest = firstChangelogVersion(readFileSync(logPath, 'utf8'))
      if (latest === null) fail(scope, 'CHANGELOG.md 没有版本段（## [x.y.z] - 日期）')
      else if (latest !== unit.version) fail(scope, `CHANGELOG 最新版本 ${latest} 与 registry ${unit.version} 不一致`)
    }

    if (unit.kind === 'plugin') {
      const manifestPath = join(ROOT, 'packages', unit.slug, 'package.json')
      if (existsSync(manifestPath)) {
        const manifest = readJson(scope, manifestPath)
        if (manifest !== null && manifest.version !== unit.version) {
          fail(scope, `package.json version ${manifest.version} 与 registry ${unit.version} 不一致（运行 scripts/release.mjs 同步）`)
        }
      }
    }
  }

  for (const slug of packageSlugs) {
    if (!seen.has(`plugin/${slug}`)) fail(`packages/${slug}`, '未在 registry/units.json 登记')
  }
  for (const slug of skillSlugs) {
    if (!seen.has(`skill/${slug}`)) fail(`skills/${slug}`, '未在 registry/units.json 登记')
  }
}

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------
const packageSlugs = existsSync(join(ROOT, 'packages'))
  ? readdirSync(join(ROOT, 'packages')).filter(name => statSync(join(ROOT, 'packages', name)).isDirectory()).sort()
  : []
const skillSlugs = existsSync(join(ROOT, 'skills'))
  ? readdirSync(join(ROOT, 'skills')).filter(name => statSync(join(ROOT, 'skills', name)).isDirectory()).sort()
  : []

let registry
try {
  registry = await readRegistry()
  checkRegistry(registry, packageSlugs, skillSlugs)
} catch (error) {
  fail('registry', `读取 registry/units.json 失败：${error.message}`)
}

try {
  const { inSync, changes } = await syncIndex({ check: true })
  if (!inSync) fail('repo', `生成的索引过期（${changes.join('、')}），运行 node scripts/sync-index.mjs`)
} catch (error) {
  fail('repo', error.message)
}

console.log(`dsh-forge 校验  ${ROOT}`)
console.log(`  packages: ${packageSlugs.length}   skills: ${skillSlugs.length}   units: ${registry?.units?.length ?? 0}${strict ? '   模式: strict' : ''}\n`)

for (const slug of packageSlugs) {
  const before = findings.length
  await checkPackage(slug)
  const fresh = findings.slice(before)
  const errors = fresh.filter(item => item.level === 'error').length
  const warns = fresh.length - errors
  console.log(`${errors === 0 ? '✓' : '✗'} packages/${slug}${warns > 0 ? `   (${warns} warn)` : ''}`)
}

for (const slug of skillSlugs) {
  const before = findings.length
  checkSkill(slug)
  const fresh = findings.slice(before)
  const errors = fresh.filter(item => item.level === 'error').length
  const warns = fresh.length - errors
  console.log(`${errors === 0 ? '✓' : '✗'} skills/${slug}${warns > 0 ? `   (${warns} warn)` : ''}`)
}

for (const required of ['README.md', 'AGENTS.md', 'LICENSE', 'CHANGELOG.md', 'docs/00-quickstart.md', 'docs/06-versioning-and-release.md', 'registry/units.json']) {
  if (!existsSync(join(ROOT, required))) fail('repo', `缺少仓库文件 ${required}`)
}

const scoped = only.length === 0
  ? findings
  : findings.filter(item => only.some(slug => item.scope.endsWith(`/${slug}`)))

if (scoped.length > 0) {
  console.log('')
  for (const item of scoped) {
    console.log(`  ${item.level === 'error' ? 'ERROR' : 'WARN '}  ${item.scope}  ${item.message}`)
  }
}

const errors = scoped.filter(item => item.level === 'error').length
const warns = scoped.length - errors
const failed = errors > 0 || (strict && warns > 0)
console.log(`\n${failed ? '✗ 校验失败' : '✓ 校验通过'}   ${errors} error · ${warns} warn`)
if (errors === 0 && warns > 0 && !strict) {
  console.log('  提示：warning 通常是模板文案、缺失图标或 files 覆盖不全，发布前应清零。')
}
process.exitCode = failed ? 1 : 0