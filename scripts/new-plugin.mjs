#!/usr/bin/env node
/**
 * 从模板生成一个新插件包。
 *
 * 用法：
 *   node scripts/new-plugin.mjs <slug> [--kind host|ui] [--title "显示名"] [--description "一句话说明"]
 *
 * 生成到 packages/<slug>/，随后按 docs/01-plugin-anatomy.md 填真实行为。
 */
import { cp, readFile, readdir, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { findUnit, readRegistry, syncIndex, writeRegistry } from './lib/registry.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

function usage(message) {
  if (message !== undefined) console.error(`\n✗ ${message}`)
  console.error(`
用法: node scripts/new-plugin.mjs <slug> [选项]

  <slug>               包目录名，kebab-case，例如 time-badge
  --kind host|ui       插件形态（默认 host：只注册 Host 能力；ui：额外挂 Web 插槽）
  --title "..."        meta.title，默认由 slug 推出
  --description "..."  meta.description，默认是待填占位
`)
  process.exit(1)
}

const argv = process.argv.slice(2)
const positional = []
const options = {}
for (let index = 0; index < argv.length; index += 1) {
  const arg = argv[index]
  if (!arg.startsWith('--')) {
    positional.push(arg)
    continue
  }
  const key = arg.slice(2)
  if (key === 'help') usage()
  const value = argv[index + 1]
  if (value === undefined || value.startsWith('--')) usage(`--${key} 需要一个值`)
  options[key] = value
  index += 1
}

const slug = positional[0]
if (slug === undefined) usage('缺少 <slug>')
if (!/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(slug)) usage(`slug 必须是 kebab-case：${slug}`)
const kind = options.kind ?? 'host'
if (!['host', 'ui'].includes(kind)) usage(`--kind 只能是 host 或 ui：${kind}`)

const target = join(ROOT, 'packages', slug)
if (existsSync(target)) usage(`packages/${slug} 已存在`)
const registry = await readRegistry()
if (findUnit(registry, slug) !== undefined) usage(`registry/units.json 里已经登记了 ${slug}；换 slug，或先手动清理旧登记`)

const words = slug.split('-')
const defaultTitle = [words[0][0].toUpperCase() + words[0].slice(1), ...words.slice(1)].join(' ')
const title = options.title ?? defaultTitle
const description = options.description ?? 'TODO: 一句话说明这个插件提供什么能力，用户在哪能看到它。'
const today = new Date().toISOString().slice(0, 10)

const templateDir = join(ROOT, 'templates', kind === 'ui' ? 'plugin-ui' : 'plugin-host')
await cp(templateDir, target, { recursive: true })

const replacements = {
  '{{slug}}': slug,
  '{{tool}}': slug.replaceAll('-', '_'),
  '{{package}}': `@forge/${slug}`,
  '{{title}}': title,
  '{{description}}': description,
  '{{date}}': today,
  '{{year}}': String(new Date().getFullYear()),
}

async function rewrite(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      await rewrite(full)
      continue
    }
    let text = await readFile(full, 'utf8')
    for (const [needle, value] of Object.entries(replacements)) text = text.split(needle).join(value)
    await writeFile(full, text)
  }
}

await rewrite(target)

// 登记：registry 是唯一索引，脚手架负责写第一行，避免"目录建了但没登记"的漂移。
registry.units.push({
  slug,
  kind: 'plugin',
  version: '0.1.0',
  status: 'experimental',
  since: today,
  summary: description,
})
await writeRegistry(registry)
const index = await syncIndex()

console.log(`✓ 已生成 packages/${slug}（${kind}）`)
console.log(`✓ 已登记 registry/units.json，索引更新：${index.changes.join('、') || '无变化'}`)
console.log(`
下一步：
  1. 写实现        packages/${slug}/index.js${kind === 'ui' ? ' 与 client.js' : ''}
  2. 写测试        packages/${slug}/test/*.test.mjs（现在只有骨架断言，补真实行为）
  3. 改显示文案    packages/${slug}/locale/en.json、locale/zh.json
  4. 改详情文档    packages/${slug}/docs/DETAIL.md
  5. 三关校验      node scripts/validate.mjs ${slug} --strict && node scripts/smoke.mjs ${slug} && node scripts/test.mjs ${slug}
  6. 装进 DSH      Plugins > Add plugin > 选 packages/${slug} 目录，新会话验证
  7. 首次发布      node scripts/release.mjs ${slug} --tag-only
`)