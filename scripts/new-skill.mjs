#!/usr/bin/env node
/**
 * 从模板生成一个新 Skill。
 *
 * 用法：
 *   node scripts/new-skill.mjs <slug> [--description "什么时候该用这个 skill"]
 *
 * 生成到 skills/<slug>/SKILL.md。
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

function usage(message) {
  if (message !== undefined) console.error(`\n✗ ${message}`)
  console.error(`
用法: node scripts/new-skill.mjs <slug> [选项]

  <slug>                目录名，kebab-case；同时是 frontmatter 的 name
  --description "..."   frontmatter 的 description，决定模型何时加载它
  --title "..."         正文一级标题，默认由 slug 推出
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

const target = join(ROOT, 'skills', slug)
if (existsSync(target)) usage(`skills/${slug} 已存在`)

const words = slug.split('-')
const title = options.title ?? [words[0][0].toUpperCase() + words[0].slice(1), ...words.slice(1)].join(' ')
const description = options.description
  ?? 'TODO: 用一句话说明「什么任务该加载这个 skill」，把触发场景写进去，而不是描述实现。'

let template = await readFile(join(ROOT, 'templates', 'skill', 'SKILL.md'), 'utf8')
for (const [needle, value] of Object.entries({ '{{slug}}': slug, '{{title}}': title, '{{description}}': description })) {
  template = template.split(needle).join(value)
}

await mkdir(target, { recursive: true })
await writeFile(join(target, 'SKILL.md'), template)

console.log(`✓ 已生成 skills/${slug}/SKILL.md`)
console.log(`
下一步：
  1. 写触发条件    frontmatter 的 description 决定路由，写清「什么时候用」
  2. 写步骤        正文给流程、命令、校验点；长资料拆到 references/
  3. 校验          node scripts/validate.mjs ${slug}
  4. 装进 DSH      node scripts/install-skill.mjs ${slug}，新会话生效
`)