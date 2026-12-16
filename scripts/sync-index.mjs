#!/usr/bin/env node
/**
 * 从 registry/units.json 生成单元索引。
 *
 * 用法：
 *   node scripts/sync-index.mjs          # 写入 README 的 units 区块与 docs/INDEX.md
 *   node scripts/sync-index.mjs --check  # 只检查是否最新（CI / validate 用）
 *
 * 生成物不要手改：改 registry 或改单元 manifest，然后重跑这个脚本。
 */
import { syncIndex } from './lib/registry.mjs'

const check = process.argv.includes('--check')

try {
  const result = await syncIndex({ check })
  if (check) {
    if (result.inSync) console.log('✓ 索引已是最新')
    else {
      console.log(`✗ 索引过期：${result.changes.join('、')}`)
      console.log('  运行 node scripts/sync-index.mjs 重新生成')
      process.exitCode = 1
    }
  } else {
    console.log(result.changes.length === 0 ? '✓ 索引无变化' : `✓ 已更新 ${result.changes.join('、')}`)
  }
} catch (error) {
  console.error(`✗ ${error.message}`)
  process.exitCode = 1
}