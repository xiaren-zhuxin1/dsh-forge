#!/usr/bin/env node
/**
 * 把仓库里的 Skill 装进本机 DSH（默认软链，--copy 复制）。
 *
 * 用法：
 *   node scripts/install-skill.mjs <slug> [--copy] [--force] [--home /path/to/dsh-home]
 *
 * 目标：$DSH_HOME/skills/<slug>（DSH_HOME 默认 ~/.dsh）。
 * Skill 在会话启动时被发现，装完请开新会话验证。
 */
import { cp, mkdir, readlink, rm, symlink } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

function usage(message) {
  if (message !== undefined) console.error(`\n✗ ${message}`)
  console.error(`
用法: node scripts/install-skill.mjs <slug> [选项]

  <slug>        要安装的 skills/<slug>
  --copy        复制而不是软链（默认软链，改仓库即时生效）
  --force       目标已存在时覆盖
  --home PATH   指定 DSH_HOME（默认 $DSH_HOME 或 ~/.dsh）
  --list        只列出仓库里的 skill 与安装状态
`)
  process.exit(1)
}

const argv = process.argv.slice(2)
const positional = []
const flags = new Set()
let homeOption
for (let index = 0; index < argv.length; index += 1) {
  const arg = argv[index]
  if (!arg.startsWith('--')) {
    positional.push(arg)
    continue
  }
  if (arg === '--home') {
    homeOption = argv[index + 1]
    if (homeOption === undefined) usage('--home 需要一个路径')
    index += 1
    continue
  }
  flags.add(arg.slice(2))
}

const home = resolve(homeOption ?? process.env.DSH_HOME ?? join(homedir(), '.dsh'))
const skillsDir = join(home, 'skills')

if (flags.has('list')) {
  const { readdirSync, lstatSync } = await import('node:fs')
  const repoDir = join(ROOT, 'skills')
  const repo = existsSync(repoDir) ? readdirSync(repoDir).filter(name => lstatSync(join(repoDir, name)).isDirectory()) : []
  console.log(`DSH_HOME: ${home}`)
  for (const slug of repo.sort()) {
    const target = join(skillsDir, slug)
    let status = '未安装'
    if (existsSync(target)) {
      try {
        const link = await readlink(target)
        status = link === join(repoDir, slug) ? '已链接到本仓库' : `已存在（链接到 ${link}）`
      } catch {
        status = '已存在（实体目录）'
      }
    }
    console.log(`  ${status.padEnd(24)} ${slug}`)
  }
  process.exit(0)
}

const slug = positional[0]
if (slug === undefined) usage('缺少 <slug>')
if (!/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(slug)) usage(`slug 必须是 kebab-case：${slug}`)

const source = join(ROOT, 'skills', slug)
if (!existsSync(join(source, 'SKILL.md'))) usage(`skills/${slug}/SKILL.md 不存在`)

const target = join(skillsDir, slug)
if (existsSync(target)) {
  if (!flags.has('force')) usage(`${target} 已存在；确认要覆盖再加 --force`)
  await rm(target, { recursive: true, force: true })
}

await mkdir(skillsDir, { recursive: true })
if (flags.has('copy')) {
  await cp(source, target, { recursive: true })
  console.log(`✓ 已复制到 ${target}`)
} else {
  await symlink(source, target, 'dir')
  console.log(`✓ 已软链 ${target} → ${source}`)
}
console.log('  Skill 在会话启动时被发现：开一个新会话，确认它在技能列表里。')