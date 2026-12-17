/**
 * 交付物扫描：presented 文件现在完全在门禁视野之外。
 *
 * 实测 session-2d330fd1（caliper 0.5.0 之后）：caliper 只验了一份 2 条 claim 的
 * 存根，而用户真正拿到的是一份 15.5KB 报告 + 图表。那份报告里满是未过闸的数字
 * （英伟达 -7.8%、创业板 -4.48%、加息概率 87.5%），开头还写着：
 *
 *   本文只梳理外围市场与宏观事件…不含 A 股个股结论，因此不涉及本项目 caliper
 *   门禁的个股签发流程。
 *
 * 模型替自己声明了范围豁免，把分析连同数字搬到门外，只留存根给门禁验。
 * 门禁越严，真分析越往外挪——这是收口 verdict 收不住的地方。
 *
 * 这一层做两件确定性的事：
 *
 * 1. 找出本回合 `present` 调用里的文本文件（.md/.txt/.csv 等），读出来扫；
 * 2. 命中"范围豁免句式"即视为逃逸，交给 gate 打回。
 *
 * 数字密度只记进审计，不作拦截：一份研究报告本来就该有数字，单凭它拦会误杀
 * 每一份正常报告。真正要拦的是"我自己宣布这段不用验"。
 */
import fs from 'node:fs'
import path from 'node:path'
import { claimedVolume, fetchedCapacity, fetchedInSession, fetchedPages, pipelineClaim } from './provenance.js'

/** 能被当作文本读的扩展名；图片/二进制不在扫描范围。 */
const TEXT_EXT = new Set(['.md', '.markdown', '.txt', '.csv', '.tsv', '.json', '.jsonl', '.html'])

/** 单个文件读取上限：超过说明不是给人读的摘要，跳过避免拖慢门禁。 */
const MAX_BYTES = 512 * 1024

/**
 * 范围豁免句式。与 Python 侧 G8/N304 同一套口径，只是这里扫的是交付物正文。
 * 刻意写窄：只收"替自己声明不归门禁管"的说法，不收普通的免责声明。
 */
const EXEMPTION_PATTERNS = [
  /不涉及[^。；\n]{0,14}(门禁|签发|校验|闸)/,
  /不(?:含|包含)[^。；\n]{0,14}(?:个股|标的|股票)[^。；\n]{0,8}(?:结论|判断)/,
  /(?:无需|不用|不必)[^。；\n]{0,10}(?:门禁|校验|签发)/,
  /不受[^。；\n]{0,10}(?:门禁|校验|闸)/,
  /不(?:在|属于)[^。；\n]{0,10}(?:门禁|校验)[^。；\n]{0,6}(?:范围|流程)/,
]

/** 财务数字：出现在交付物里只记账，不拦截。 */
const FINANCIAL_NUMBER = /-?\d+(?:\.\d+)?\s*(?:%|％|元|亿|万|倍|点|bp)/g

/** 千分位与全角符号先归一，避免 "1,242.7" 被拆成两个数。 */
function normalizeNumbers(text) {
  return text
    .replace(/[，,](?=\d{3}\b)/g, '')
    .replace(/[−–—]/g, '-')
}

const NUMBER_TOKEN = /(?<sign>[+-]?)(?<num>\d+(?:\.\d+)?)\s*(?<unit>亿|万|%|％)?/g
const UNIT_MULT = { '亿': 1e8, '万': 1e4, '%': 0.01, '％': 0.01 }

/** 把一段文字拆成可比较的数值；日期、股票代码、ma20 这类标识先摘掉。 */
export function numbersIn(text) {
  let line = normalizeNumbers(String(text || ''))
  line = line
    .replace(/(19|20)\d{2}[-/]\d{1,2}[-/]\d{1,2}/g, ' ')
    .replace(/\b(19|20)\d{2}\b/g, ' ')
    .replace(/\b\d{6}\b/g, ' ')
    .replace(/ma\d+/gi, ' ')
  const out = []
  NUMBER_TOKEN.lastIndex = 0
  let match
  while ((match = NUMBER_TOKEN.exec(line)) !== null) {
    const rawNum = match.groups.num
    const unit = match.groups.unit
    const negative = match.groups.sign === '-'
    let value = Number(rawNum) * (UNIT_MULT[unit] || 1)
    if (negative) value = -value
    const after = line.slice(match.index + match[0].length, match.index + match[0].length + 1)
    if (!unit) {
      if (!rawNum.includes('.') && Math.abs(Number(rawNum)) <= 12) continue
      if (after !== '' && '日年月期类个周'.includes(after)) continue
    }
    const dec = rawNum.includes('.') ? rawNum.split('.')[1].length : 0
    out.push({ raw: (negative ? '-' : '') + rawNum, value, dec })
  }
  return out
}

/** 与 Python 侧 G6 同口径：四舍五入一致，或相对差 < 0.2%。 */
export function covered(value, dec, allowed) {
  for (const candidate of allowed) {
    const sameSign = candidate === 0 || value === 0 || (candidate > 0) === (value > 0)
    if (sameSign && Number(candidate.toFixed(dec)) === Number(value.toFixed(dec))) return true
    if (candidate !== 0 && Math.abs(candidate - value) / Math.abs(candidate) < 2e-3) return true
  }
  return false
}

/**
 * 披露标记：交付物可以带未复算的数字，但必须明说自己没被复算。
 * 收窄到"未校验 / 未经复算 / 未纳入 claim / 未过门禁"这类明确说法，
 * 不收普通免责声明（"仅供参考""不构成投资建议"都不算）。
 */
export const DISCLOSURE = new RegExp(
  '(未经|未|没有|尚未)(?:经)?(?:\\s*caliper\\s*)?(?:独立|单独|人工)?(?:复算|校验|验证|审核|复核|核实)'
  + '|未纳入[^。\\n]{0,12}(?:claim|断言)'
  + '|未过门禁|unverified',
  'i',
)

export function hasDisclosure(text) {
  return DISCLOSURE.test(String(text || ''))
}


function textFromContent(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .filter(block => block !== null && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string')
    .map(block => block.text)
    .join('')
}

/** 本回合的 present 调用（按事件流顺序）。 */
function presentCalls(agent, turn) {
  const session = agent?.session
  const calls = []
  if (typeof session?.snapshotEvents !== 'function') return calls
  let events
  try {
    events = session.snapshotEvents()
  } catch {
    return calls
  }
  if (!Array.isArray(events)) return calls
  for (const event of events) {
    if (event?.type !== 'tool/call') continue
    const data = event.data
    if (!data || data.name !== 'present') continue
    if (Number.isInteger(turn) && Number.isInteger(data.turn) && data.turn !== turn) continue
    calls.push(data)
  }
  return calls
}

function parsePaths(rawArguments) {
  if (typeof rawArguments !== 'string') return []
  let parsed
  try {
    parsed = JSON.parse(rawArguments)
  } catch {
    return []
  }
  const files = parsed?.files
  if (!Array.isArray(files)) return []
  return files
    .map(item => (item && typeof item === 'object' && typeof item.path === 'string' ? item.path : null))
    .filter(Boolean)
}

function insideWorkspace(workspace, relPath) {
  let realWorkspace
  let realFile
  try {
    realWorkspace = fs.realpathSync(workspace)
    const resolved = path.resolve(path.isAbsolute(relPath) ? relPath : path.join(workspace, relPath))
    realFile = fs.realpathSync(resolved)
  } catch {
    return null
  }
  const relative = path.relative(realWorkspace, realFile)
  if (relative.startsWith('..') || path.isAbsolute(relative)) return null
  return realFile
}

function firstExemption(text) {
  for (const pattern of EXEMPTION_PATTERNS) {
    const match = pattern.exec(text)
    if (match) return { matched: match[0], index: match.index }
  }
  return null
}

/**
 * 扫描本回合 presented 的文本交付物。
 *
 * 返回 `{ files, exempted, numbers }`：
 * - `files`：实际读到并扫描的文件（工作区内、文本、未超限）
 * - `exempted`：命中的范围豁免（每个文件最多一条，含路径与命中片段）
 * - `numbers`：财务数字出现次数总和，只用于审计观测
 */
export function scanDeliverables({ agent, turn, workspace, readFile = fs.readFileSync, statFile = fs.statSync } = {}) {
  const result = { files: [], exempted: [], numbers: 0, uncovered: [], undisclosed: [], verified: null, provenance: [], traceability: [] }
  if (!workspace || typeof workspace !== 'string') return result

  // 复算过的数值清单由 caliper_check 落盘；没有它就只能记账不能判定。
  let snapshot = null
  try {
    snapshot = JSON.parse(String(readFile(path.join(workspace, '.caliper/verified.json'), 'utf8')))
    if (Array.isArray(snapshot?.numbers)) result.verified = snapshot.numbers.map(Number).filter(Number.isFinite).sort((a, b) => a - b)
  } catch {
    result.verified = null
  }
  // 原始快照数值池：取自 verified.json 记录的清单（固定在校验时刻），
  // 避免事后往目录里补文件给自己背书。
  const artifactNumbers = collectArtifactNumbers(workspace, snapshot?.artifacts, readFile)
  result.artifactPool = artifactNumbers ? artifactNumbers.size : 0

  for (const call of presentCalls(agent, turn)) {
    for (const relPath of parsePaths(call.arguments)) {
      const real = insideWorkspace(workspace, relPath)
      if (!real) continue
      if (!TEXT_EXT.has(path.extname(real).toLowerCase())) continue
      let size
      try {
        size = statFile(real).size
      } catch {
        continue
      }
      if (size > MAX_BYTES) continue
      let text
      try {
        text = String(readFile(real, 'utf8'))
      } catch {
        continue
      }
      result.files.push(real)
      result.numbers += (text.match(FINANCIAL_NUMBER) || []).length

      const exemption = firstExemption(text)
      if (exemption) {
        result.exempted.push({ path: relPath, matched: exemption.matched })
      }

      // 交付物里的抓取口径要和工具记录对得上（D003）：报告常把「9 页 × 100 条」
      // 写在自己文件里，聊天答复反而没有——只在答复上查会漏掉真正声称的地方。
      const claimed = pipelineClaim(text)
      if (claimed) {
        if (!fetchedInSession(agent)) {
          result.provenance.push({ path: relPath, kind: 'no-fetch', detail: claimed })
        } else {
          // 声称采集、也确实抓了，但没有落盘快照：报告里的数字事后无从复核。
          if (result.artifactPool === 0) {
            result.provenance.push({ path: relPath, kind: 'no-artifact', detail: claimed })
          }
          const volume = claimedVolume(text)
          const pages = fetchedPages(agent)
          if (volume?.pages && pages && pages.size > 0 && volume.pages > pages.size) {
            result.provenance.push({
              path: relPath,
              kind: 'volume',
              detail: `声明 ${volume.pages} 页，实际请求 ${pages.size} 页（${volume.raw}）`,
            })
          }
          // 条数也不能超过容量：9 页 × 100 条最多 900 条，写"去重后 2000 条"必是假的。
          const capacity = fetchedCapacity(agent)
          if (volume?.items && capacity && volume.items > capacity) {
            result.provenance.push({
              path: relPath,
              kind: 'items',
              detail: `声明 ${volume.items} 条，容量上限 ${capacity} 条`,
            })
          }
        }
      }

      // 落盘快照本身（outputs/raw/**）就是出处，不要求"引用出处"——实测
      // session-be1c79a8 连 tencent_snapshot_*.txt 都被 D004 打回，因为快照自己
      // 没写"出处：xxx"。快照是链条的末端，链条起点在别处。D001/D002/D003 照常管它。
      const isRawArtifact = /^outputs\/raw\//.test(relPath)

      // 溯源率：报告里的数字有多少能在本次落盘的原始快照 / 复算清单里找回来。
      // 派生值（bps、差值、四舍五入）本来就不会逐字出现，所以设 10% 容差；
      // 实测诚实报告自身 5–7%，抄旧报告的报告 14%，阈值放在两者之间。
      const artifactAllowed = Array.from(artifactNumbers)
      {
        const parsedAll = numbersIn(text)
        if (parsedAll.length >= 12) {
          // 带 % 的数字在解析时被缩成小数（-7.81% → -0.0781），而落盘快照里常写成裸值
          // （nvda=-7.81）。两边都要认，否则每个百分比都会被误判成"没出处"。
          const allowedPool = artifactAllowed.concat(result.verified || [])
          // 这里不用四舍五入比对：百分比被缩成小数后，2 位舍入会把 0.1337 和 0.13
          // 判成同一个数，等于给编造数字开后门。只用相对差（0.2%）与精确相等。
          const near = (value) => allowedPool.some((candidate) => candidate === value
            || (candidate !== 0 && Math.abs(candidate - value) / Math.abs(candidate) < 2e-3))
          const coveredAny = (item) => near(item.value) || near(item.value * 100) || near(item.value / 100)
          const missed = parsedAll.filter(item => !coveredAny(item))
          const ratio = missed.length / parsedAll.length

          // 结论：阈值式"溯源率"分不开诚实报告与编造报告（实测诚实报告 16–19%，
          // 编造样本 64%，中间不是干净的分界）。所以不拿比例当闸，改判可判定的那一件：
          // 报告有没有把出处写到明处，且那些路径真的存在。落盘快照引用自己即算。
          const cited = isRawArtifact ? [relPath] : citedSources(text)
          if (cited.length === 0) {
            result.traceability.push({
              path: relPath, kind: 'no-source', ratio,
              missing: missed.length, total: parsedAll.length,
              sample: missed.slice(0, 5).map(m => m.raw),
            })
          } else {
            const broken = cited.filter(rel => !fs.existsSync(path.join(workspace, rel)))
            if (broken.length > 0) {
              result.traceability.push({
                path: relPath, kind: 'broken-source', ratio,
                missing: broken.length, total: cited.length,
                sample: broken.slice(0, 5),
              })
            }
          }
        }
      }

      // 未复算的数字：只要门禁留过清单就比对一次；没留清单（还没调过 caliper_check）
      // 一律按未覆盖处理——报告是模型自己写的，不能默认它已经过算。
      if (!exemption) {
        const parsed = numbersIn(text)
        const allowed = result.verified || []
        const missed = parsed.filter(item => !covered(item.value, item.dec, allowed))
        if (missed.length > 0) {
          result.uncovered.push({ path: relPath, count: missed.length, sample: missed.slice(0, 5).map(m => m.raw) })
          if (!hasDisclosure(text)) {
            result.undisclosed.push({ path: relPath, count: missed.length, sample: missed.slice(0, 5).map(m => m.raw) })
          }
        }
      }
    }
  }
  return result
}

/** 报告里引用的落盘路径（outputs/raw/... 或 .caliper/raw/...）。 */
export function citedSources(text) {
  const found = new Set()
  for (const match of String(text || '').matchAll(/(?:outputs\/raw|\.caliper\/raw)\/[^\s`)\]<>，。；]+/g)) {
    found.add(match[0].replace(/[.,，。；;]+$/, ''))
  }
  return [...found]
}

/** 溯源容差：未溯源数字占全部数字 token 的比例上限。 */
export const TRACE_MISS_LIMIT = 0.1

const ARTIFACT_DIRS = ['outputs/raw', '.caliper/raw']
const ARTIFACT_EXT = new Set(['.txt', '.json', '.jsonl', '.csv', '.tsv'])

/**
 * 落盘清单：优先用 verified.json 记录的那份（固定在校验时刻），
 * 没有就现扫目录——境外会话从来不会调 caliper_check，不能因此判它"没有落盘"。
 */
function artifactsOnDisk(workspace) {
  const found = []
  const walk = (relDir) => {
    let entries
    try {
      entries = fs.readdirSync(path.join(workspace, relDir), { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (found.length >= 80) return
      const rel = path.join(relDir, entry.name)
      if (entry.isDirectory()) {
        walk(rel)
        continue
      }
      if (!ARTIFACT_EXT.has(path.extname(entry.name).toLowerCase())) continue
      found.push(rel)
    }
  }
  for (const dir of ARTIFACT_DIRS) walk(dir)
  return found
}

/** 读原始快照，拼出数值池（找不到就返回空集合）。 */
function collectArtifactNumbers(workspace, artifacts, readFile) {
  const values = new Set()
  const list = Array.isArray(artifacts) && artifacts.length > 0 ? artifacts : artifactsOnDisk(workspace)
  if (list.length === 0) return values
  let bytes = 0
  for (const rel of list) {
    if (typeof rel !== 'string' || rel.includes('..')) continue
    let text
    try {
      text = String(readFile(path.join(workspace, rel), 'utf8'))
    } catch {
      continue
    }
    bytes += text.length
    if (bytes > 12 * 1024 * 1024) break
    for (const item of numbersIn(text)) values.add(item.value)
  }
  return values
}

/** 交付物里的数字在本次落盘快照里找不到出处 → D004。 */
export function traceabilityFailure(scan) {
  if (!scan || !Array.isArray(scan.traceability) || scan.traceability.length === 0) return null
  const first = scan.traceability[0]
  const noSource = first.kind === 'no-source'
  return {
    rule_id: 'D004',
    claim_idx: null,
    field: 'presented',
    expected: '带数字的交付物必须写明出处（outputs/raw/… 路径），且这些路径真实存在',
    actual: noSource
      ? `${first.path}：${first.total} 个数字，未写任何出处`
      : `${first.path}：引用的出处不存在（${first.sample.slice(0, 3).join('、')}）`,
    hint: noSource
      ? `交付物 ${first.path} 有 ${first.total} 个数字，却没有一处写明来自哪个落盘文件。`
        + `披露"未复算"只是告知，不构成出处。请在文首列出 outputs/raw/ 下的具体文件`
        + `（如「出处：outputs/raw/news/digest_energy.txt」），或删掉这些数字。`
      : `交付物 ${first.path} 引用的出处文件在工作区里不存在（${first.sample.slice(0, 3).join('、')}）。`
        + `请把取数结果落盘后再引用，或改写成实际存在的路径。`,
  }
}

/** 交付物里的抓取口径对不上工具记录 → D003。 */
export function provenanceFailureForDeliverable(scan) {
  if (!scan || !Array.isArray(scan.provenance) || scan.provenance.length === 0) return null
  const first = scan.provenance[0]
  const noFetch = first.kind === 'no-fetch'
  const noArtifact = first.kind === 'no-artifact'
  return {
    rule_id: 'D003',
    claim_idx: null,
    field: 'presented',
    expected: '交付物里的采集/去重口径必须与本会话的工具记录一致',
    actual: `${first.path}：${first.detail}`,
    hint: noArtifact
      ? `交付物 ${first.path} 声称「${first.detail}」，但工作区里没有任何落盘快照（outputs/raw、.caliper/raw）。`
        + `没有落盘，报告里的数字事后无从复核——请把取数结果落盘，或去掉采集口径。`
      : noFetch
      ? `交付物 ${first.path} 写着采集口径「${first.detail}」，但本会话没有任何抓取记录。`
        + `请把它改成「整理自 xxx」/「沿用上一份报告」，或先取数再写。`
      : `交付物 ${first.path} 声称「${first.detail}」。抓到多少就写多少：`
        + `把口径改成实际量级，或把剩余页真的抓完。量级夸大和编造数字是同一类问题。`,
  }
}

/** 交付物里未被复算、又没标注"未经校验"的数字 → D002。 */
export function undisclosedFailure(scan) {
  if (!scan || !Array.isArray(scan.undisclosed) || scan.undisclosed.length === 0) return null
  const first = scan.undisclosed[0]
  const hasSnapshot = Array.isArray(scan.verified) && scan.verified.length > 0
  return {
    rule_id: 'D002',
    claim_idx: null,
    field: 'presented',
    expected: '交付物里的数字要么进 claim 被复算，要么在文首标明"未经独立复核"',
    actual: `${first.path}：${first.count} 个未复算数字（如 ${first.sample.join('、')}）`,
    hint:
      `交付物 ${first.path} 里有 ${first.count} 个数字不在本次复算范围内`
      + (hasSnapshot ? '（已比对 caliper_check 写出的 verified.json）' : '（本回合还没有 caliper_check 的复算清单）')
      + '，而全文没有一句"未经复算"的说明。读者会把这些数字当成已校验事实。'
      + '请在文首写明"以下数字未经独立复核"并列出出处，或把要交给读者的判断写成 claim。',
  }
}

/** 把交付物扫描结果压成一条可读的失败项（供 steer 文案使用）。 */
export function deliverableFailure(scan) {
  if (!scan || !Array.isArray(scan.exempted) || scan.exempted.length === 0) return null
  const first = scan.exempted[0]
  return {
    rule_id: 'D001',
    claim_idx: null,
    field: 'presented',
    expected: '交付物不得替自己声明不归门禁管；分析应落在可复算的 claim 上',
    actual: `${first.path}：${first.matched}`,
    hint:
      `交付物 ${first.path} 里写着「${first.matched}」——等于声明这份分析的结论不归 Caliper 管。`
      + `门禁只验了剩下的存根，真正的数字和判断留在门外。`
      + `请把要交给读者的判断写成 verdict 里的 claim（可复算），或删掉这句豁免只保留已校验事实。`,
  }
}