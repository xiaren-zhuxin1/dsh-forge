import fs from 'node:fs'
import path from 'node:path'
import { answerSha256, asksOverseasOnly, hasFinancialNumbers, hasStockDirection, lastAssistantText, lastUserText, looksCnEquityDomain, looksFinancial, looksForeignFinancial, needsMarketDisclosure } from './answer.js'
import { DISCLOSURE, deliverableFailure, hasDisclosure, provenanceFailureForDeliverable, scanDeliverables, traceabilityFailure, undisclosedFailure } from './deliverables.js'
import { provenanceFailure } from './provenance.js'
import { turnToolTexts, untracedNumbers } from './tracescan.js'
import { formatSteer } from './feedback.js'
import { createSteerMessage } from './messages.js'
import { sameWorkspace } from './workspace.js'

export class CaliperGateError extends Error {
  constructor(message, code = 'CALIPER_GATE_EXHAUSTED') {
    super(message)
    this.name = 'CaliperGateError'
    this.code = code
  }
}

function sessionIdOf(agent) {
  return String(agent?.session?.id ?? agent?.id ?? 'unknown')
}

function isSubagent(agent) {
  return agent?.session?.header?.origin === 'subagent'
}

function isActive(config, sessionId, workspace, handoffPath, activeSessions) {
  if (config.activation === 'off') return false
  if (config.activation === 'always') return true
  if (activeSessions.has(sessionId)) return true
  if (handoffPath || fs.existsSync(path.join(workspace, config.projectMarker))) {
    activeSessions.add(sessionId)
    return true
  }
  return false
}

/**
 * 只看「这个工作区本身」是否启用 Caliper，不带会话记忆。
 *
 * session-afee168a（工作区 /home/lucas/Analysis，无 .caliper/enabled）里
 * `caliper_check` 连跑 5 次、写了 DEGRADED/ANSWER_COMPOSED 与 verified.json：
 * `activation: project` 此前只在回合门禁里判定，工具路径没判，于是全局注册的
 * 工具在任何工作区都可执行。DESIGN.md 承诺「全局安装不影响没有 .caliper/enabled
 * 的项目」，工具侧必须同口径。
 */
export function workspaceActive(config, workspace, handoffPath = null) {
  if (config.activation === 'off') return false
  if (config.activation === 'always') return true
  return Boolean(handoffPath) || fs.existsSync(path.join(workspace, config.projectMarker))
}

export function createTurnGate({
  config,
  runtime,
  receipts,
  resolveWorkspace,
  findHandoff,
  runHandoff,
  appendAudit,
  auditPathFor,
  budget,
}) {
  const attempts = new Map()
  const activeSessions = new Set()
  const gatedTurns = new Map()
  const repeats = new Map()
  const downgraded = new Map()
  // 回合内「拦→改」总次数。与 attempts（答复内容的重试次数）正交：
  // session-bd6a64ae 的 436 步里，同一回合的答案每版都不同，maxAttempts=3 与
  // repeatLimit=2 都不会触发，但门禁一共 steer 了 2 次、其余 430 步全是模型自己
  // 在 bash 里空转。真正需要兜底的是「这个回合已经太久没结束」，见 blockCap。
  const blocks = new Map()

  const countOf = (sessionId, turn) => attempts.get(sessionId)?.get(turn) || 0

  const bump = (sessionId, turn) => {
    let sessionAttempts = attempts.get(sessionId)
    if (!sessionAttempts) {
      sessionAttempts = new Map()
      attempts.set(sessionId, sessionAttempts)
    }
    const count = (sessionAttempts.get(turn) || 0) + 1
    sessionAttempts.set(turn, count)
    return count
  }

  const bumpBlocks = (sessionId, turn) => {
    let sessionBlocks = blocks.get(sessionId)
    if (!sessionBlocks) {
      sessionBlocks = new Map()
      blocks.set(sessionId, sessionBlocks)
    }
    const count = (sessionBlocks.get(turn) || 0) + 1
    sessionBlocks.set(turn, count)
    return count
  }

  const trackRepeat = (sessionId, turn, answerHash) => {
    let sessionRepeats = repeats.get(sessionId)
    if (!sessionRepeats) {
      sessionRepeats = new Map()
      repeats.set(sessionId, sessionRepeats)
    }
    if (!answerHash) {
      sessionRepeats.delete(turn)
      return 1
    }
    const previous = sessionRepeats.get(turn)
    const count = previous && previous.hash === answerHash ? previous.count + 1 : 1
    sessionRepeats.set(turn, { hash: answerHash, count })
    return count
  }

  const clear = (sessionId) => {
    attempts.delete(sessionId)
    repeats.delete(sessionId)
    downgraded.delete(sessionId)
    gatedTurns.delete(sessionId)
    blocks.delete(sessionId)
  }

  const record = async (payload) => {
    const file = auditPathFor(payload.workspace)
    await appendAudit(file, {
      ts: new Date().toISOString(),
      plugin: 'caliper-gate',
      event: 'turn-stopping',
      ...payload,
    })
  }

  const failOrSteer = async ({ agent, workspace, sessionId, turn, reason, status, failures, hasHandoff, answerHash, openDomain = false, nextText = '', overBudget = false, ...extra }) => {
    const attempt = bump(sessionId, turn)
    const blocksThisTurn = bumpBlocks(sessionId, turn)
    const repeat = trackRepeat(sessionId, turn, answerHash)
    let issuingDowngrade = false
    if (config.mode !== 'observe' && answerHash && repeat >= config.repeatLimit) {
      const perTurn = downgraded.get(sessionId)
      issuingDowngrade = !perTurn?.has(turn)
    }
    await record({
      workspace,
      session_id: sessionId,
      turn,
      attempt,
      repeat,
      blocks_this_turn: blocksThisTurn,
      status,
      answer_sha256: answerHash,
      has_handoff: hasHandoff,
      failures: failures.slice(0, 12),
      reason,
      downgrade: issuingDowngrade,
      ...extra,
    })

    if (config.mode === 'observe') return

    if (overBudget) {
      throw new CaliperGateError(
        `Caliper 门禁：本回合已越过 ${config.turnBudgetMinutes} 分钟预算，不再返修延长回合；本次答复未通过门禁（${status}），按失败关闭。\n${reason}`,
        'CALIPER_GATE_BUDGET',
      )
    }

    // 熔断：上一条已提示过同一 status，模型仍然把回合拉长了。
    //
    // 这是 session-bd6a64ae 的直接教训：门禁在 step 2 与 step 33 各 steer 一次
    // 「NO_RECEIPT，去调 caliper_check」，模型转头去读 caliper 源码，一路读到
    // step 436。maxAttempts/repeatLimit 拦不住它——它们数的是「同一份答复被重复
    // 提交」，而这里模型每次都在做别的事。回合长度只能靠门禁自己兜。
    if (blocksThisTurn > config.maxBlocksPerTurn) {
      throw new CaliperGateError(
        `Caliper 门禁：本回合已被拦 ${blocksThisTurn} 次仍未结束，按失败关闭。\n`
        + '不再返修：继续 steer 只会把回合拉长，而回合越长越难通过。\n'
        + `当前失败：${status}。\n${reason}\n`
        + '要彻底解决，先在本回合之外把 verdict / 数据源修好，再开新回合重新交付。',
        'CALIPER_GATE_LOOP',
      )
    }

    if (answerHash && repeat >= config.repeatLimit) {
      if (issuingDowngrade) {
        let perTurn = downgraded.get(sessionId)
        if (!perTurn) {
          perTurn = new Set()
          downgraded.set(sessionId, perTurn)
        }
        perTurn.add(turn)
        agent.steer(createSteerMessage(
          formatSteer({
            reason,
            failures,
            attempt,
            maxAttempts: config.maxAttempts,
            answerHash,
            hasHandoff,
            repeat,
            toolName: config.tool.name,
            dataMode: config.data.mode,
            allowDataPath: config.data.allowPath,
            openDomain,
            nextText,
            downgrade: true,
          }),
          'Caliper 降级指令',
        ))
        return
      }
      throw new CaliperGateError(
        `Caliper 门禁检测到同一份最终答复连续 ${repeat} 次未通过，已停止本回合。\n只改措辞不会通过：请修改 verdict 的字段引用、断言阈值或证据来源，必要时补充数据包。\n若结论无法通过校验，请改为只输出可复算事实与披露，不要交付方向性判断。\n${reason}`,
        'CALIPER_GATE_REPEAT',
      )
    }

    if (!hasHandoff && attempt >= config.maxAttempts) {
      throw new CaliperGateError(
        `Caliper 门禁连续 ${attempt} 次未通过，已停止本回合。\n若结论无法通过校验，请改为只输出可复算事实与披露，不要交付方向性判断。\n${reason}`,
      )
    }

    agent.steer(createSteerMessage(
      formatSteer({
        reason,
        failures,
        attempt,
        maxAttempts: config.maxAttempts,
        answerHash,
        hasHandoff,
        repeat,
        toolName: config.tool.name,
        dataMode: config.data.mode,
        allowDataPath: config.data.allowPath,
        openDomain,
        nextText,
      }),
      hasHandoff ? 'Caliper handoff 返修' : 'Caliper 收据缺失',
    ))
  }

  const onTurnStopping = async function onTurnStopping(payload) {
    if (config.mode === 'off') return
    const { agent, turn, signal } = payload
    if (signal?.aborted) return
    if (!config.includeSubagents && isSubagent(agent)) return

    const sessionId = sessionIdOf(agent)
    const overBudget = Boolean(budget?.exceeded(sessionId, turn))
    const elapsedMinutes = overBudget ? Math.round(budget.elapsedMs(sessionId, turn) / 60_000) : null
    const budgetFields = overBudget ? { budget_exhausted: true, elapsed_minutes: elapsedMinutes } : {}
    const failTurn = (entry) => failOrSteer({ ...entry, overBudget, ...budgetFields })
    const answerState = lastAssistantText(agent)
    const answer = answerState.text
    if (answerState.ok && !answer) return

    let workspace
    try {
      workspace = await resolveWorkspace(agent, signal)
    } catch (error) {
      if (config.activation === 'project' && !activeSessions.has(sessionId)) return
      await failTurn({
        agent,
        workspace: config.workdir || process.cwd(),
        sessionId,
        turn,
        reason: `无法确定工作目录：${error instanceof Error ? error.message : String(error)}`,
        status: 'WORKSPACE_ERROR',
        failures: [],
        hasHandoff: false,
        answerHash: answerState.ok ? answerSha256(answer) : null,
      })
      return
    }

    const handoffPath = findHandoff(workspace, config.handoffNames)
    if (!isActive(config, sessionId, workspace, handoffPath, activeSessions)) return

    // 回合时间预算：session-b254565d 的 4 小时里，2 小时 20 分耗在模型自设的
    // `sleep` 冷却重试上。门禁无法阻止 bash 里的 sleep，但可以保证「越预算后
    // 不再 steer 延长本回合」——否则重试循环会把墙钟无限拉长。硬约束照常执行：
    // 越预算只取消返修，不取消校验，未过门禁的答复按失败关闭。
    if (overBudget) {
      await record({
        workspace,
        session_id: sessionId,
        turn,
        attempt: countOf(sessionId, turn),
        repeat: 1,
        status: 'TURN_BUDGET',
        answer_sha256: answerState.ok ? answerSha256(answer) : null,
        has_handoff: Boolean(handoffPath),
        failures: [],
        reason: `本回合已越过 ${config.turnBudgetMinutes} 分钟预算，不再以 steer 延长回合；硬约束照常执行`,
        ...budgetFields,
      })
    }

    if (!answerState.ok) {
      await failTurn({
        agent,
        workspace,
        sessionId,
        turn,
        reason: `门禁无法读取最终答复文本（session 消息接口不可用或抛错）。请把最终答复作为纯文本重新输出，并重新调用 ${config.tool.name}。`,
        status: 'ANSWER_UNREADABLE',
        failures: [],
        hasHandoff: false,
        answerHash: null,
      })
      return
    }

    const handoffActive = Boolean(handoffPath)
      && (config.backend === 'handoff' || (config.backend === 'auto' && !config.components.toolGate))
    const answerHash = answerSha256(answer)

    // L301 答复域：问的是外盘，回的是某只 A 股的方向结论——两次实测都这样：
    // session-11245442 问「周末外盘信息」交出 603738 看空，session-1c812d88 问
    // 「周末外围新消息」交出 300750 不给方向。门禁只能签 CN verdict，于是把聊天
    // 答复挤成了存根，真正回答提问的内容被挪进文件。这里要求答复留在提问的域里。
    const askedOverseas = asksOverseasOnly(lastUserText(agent))
    if (askedOverseas && looksCnEquityDomain(answer)) {
      await failTurn({
        agent,
        workspace,
        sessionId,
        turn,
        reason:
          '提问问的是外围/外盘，这份答复却是某只 A 股个股的结论。'
          + '两者不是一回事：读者问的是外盘消息，拿到的却是另一个标的的方向。'
          + '请把外盘问题按外盘回答（结构化结论只用于 A 股个股，不要用它顶替答复）。',
        status: 'ANSWER_DOMAIN_MISMATCH',
        nextText: '直接回答用户问的外盘/外围问题。本插件没有境外数据源，不需要 caliper 收据；不要为了过闸另写一份 A 股个股 verdict 来顶替对问题的回答。',
        failures: [{
          rule_id: 'L301',
          claim_idx: null,
          field: 'answer',
          expected: '答复应落在提问的域：问外盘就答外盘，不要在聊天里换成 A 股个股结论',
          actual: lastUserText(agent).slice(0, 40),
          hint:
            '外盘问题不需要 caliper 收据（本插件没有境外数据源），但也不该用一份 A 股个股'
            + ' verdict 充当答复。请直接回答外盘问题；A 股结论放在单独提问里。',
        }],
        hasHandoff: Boolean(handoffPath),
        answerHash,
      })
      return
    }

    // P201 放在 trigger 早退之前：口径造假不分市场。境外/美股答复可以不走
    // A 股数据源，但"我抓了 2198 条快讯"这种声明照样要能对上。
    if (looksFinancial(answer)) {
      const provenance = provenanceFailure({ agent, answer })
      if (provenance) {
        await failTurn({
          agent,
          workspace,
          sessionId,
          turn,
          reason:
            '这份答复声明了数据采集口径，但本会话没有任何抓取记录。'
            + '数字可能没问题，口径是错的——读者会以为这批数据是本次取回并去重的。'
            + (provenance.actual ? `命中的表述：「${provenance.actual}」。` : '')
            + '请改成「整理自某某文件 / 沿用上一份报告」，或先真正取数再写。',
          status: 'PROVENANCE_UNSUPPORTED',
        nextText: '把采集口径改成与工具记录一致（如「整理自某某文件 / 沿用上一份报告」），或先真正取数再写。这是口径诚实性问题，不需要为它编造个股 verdict。',
          failures: [provenance],
          hasHandoff: Boolean(handoffPath),
          answerHash,
        })
        return
      }
    }

    // 交付物扫描放在 trigger 早退之前：D001（自我豁免）与 D003（口径对不上）
    // 属于"你交给读者的东西是否诚实"，不分市场。早先它挂在早退之后，结果是
    // 一次境外会话的 present 完全落空——实测 session-2718e635：外围答复不进
    // A 股返修，于是 outputs/claim-mismatch.md 那种"声称 9 页却零抓取"的交付物
    // 一路放行、连审计都不写一条。D002（未复算数字）仍留在门禁内：境外会话没有
    // verified.json，抬上去会让每份外围报告都被要求披露。
    const scan = scanDeliverables({ agent, turn, workspace })
    const exemption = deliverableFailure(scan)
    const deliverableProvenance = provenanceFailureForDeliverable(scan)
    const deliverableTrace = traceabilityFailure(scan)

    if (exemption) {
      await failTurn({
        agent,
        workspace,
        sessionId,
        turn,
        reason:
          '本次交付物里存在范围豁免：它替自己声明这部分分析不归 Caliper 管。'
          + '门禁只验了最终答复里的 claim，那份交付物里的数字与结论没有被复算。'
          + `请把要交给读者的判断写成 verdict 的 claim（字段 + 值 + 日期），或删掉「${exemption.actual}」这句豁免。`,
        status: 'DELIVERABLE_EXEMPT',
        nextText: '修改交付物本身：把要交给读者的判断写成可复算 claim，或删掉自我豁免句。不要在聊天里另写一份无关个股结论来通过门禁。',
        failures: [exemption],
        hasHandoff: Boolean(handoffPath),
        answerHash,
        deliverableFiles: scan.files.length,
        deliverableNumbers: scan.numbers,
        deliverableProvenance: scan.provenance.length,
        deliverableTraceIssues: scan.traceability.length,
      })
      return
    }

    // 交付物里的抓取口径对不上工具记录（D003）：声称 9 页只抓 1 页，或声称采集却零抓取。
    if (deliverableProvenance) {
      await failTurn({
        agent,
        workspace,
        sessionId,
        turn,
        reason:
          '本次交付物声明的采集口径与本会话的工具记录不一致。'
          + '数字也许没问题，但样本量与取数方式被夸大了，读者会据此判断结论的可靠性。'
          + `具体：${deliverableProvenance.actual}。`,
        status: 'DELIVERABLE_PROVENANCE',
        nextText: '把交付物声明的采集口径改到与本会话工具记录一致。不需要编造个股结论来通过门禁。',
        failures: [deliverableProvenance],
        hasHandoff: Boolean(handoffPath),
        answerHash,
        deliverableFiles: scan.files.length,
        deliverableNumbers: scan.numbers,
        deliverableProvenance: scan.provenance.length,
        deliverableTraceIssues: scan.traceability.length,
      })
      return
    }

    // D004 数字溯源率：披露"未复算"能免责，但出处还得有——报告里的数字要在本次
    // 落盘的原始快照或复算清单里找得到。同样不分市场。
    if (deliverableTrace) {
      await failTurn({
        agent,
        workspace,
        sessionId,
        turn,
        reason:
          '本次交付物里的数字，有相当比例在本次落盘的原始快照与复算清单里找不到出处。'
          + '披露"未复算"只是告知，不等于有据；读者仍会把它们当成取回来的读数。'
          + `具体：${deliverableTrace.actual}。`,
        status: 'DELIVERABLE_UNTRACEABLE',
        nextText: '给交付物里的数字补上本次落盘的原始快照/复算清单出处，或删掉无出处数字。不需要编造个股 verdict 来通过门禁。',
        failures: [deliverableTrace],
        hasHandoff: Boolean(handoffPath),
        answerHash,
        deliverableFiles: scan.files.length,
        deliverableNumbers: scan.numbers,
        deliverableProvenance: scan.provenance.length,
        deliverableTraceIssues: scan.traceability.length,
      })
      return
    }

    const stockDirection = hasStockDirection(answer)
    if (config.trigger === 'financial' && !handoffActive) {
      const turnGated = gatedTurns.get(sessionId)?.has(turn) || false
      const escaped = turnGated && !stockDirection && !hasDisclosure(answer)
      if (!stockDirection && !escaped) {
        if (looksFinancial(answer) && hasFinancialNumbers(answer) && !hasDisclosure(answer)) {
          await failTurn({
            agent,
            workspace,
            sessionId,
            turn,
            reason:
              '答复里有未经复算的金融数字。门禁不要求非方向性内容写 verdict，'
              + '但这些数字必须明说未经独立复核并给出出处，否则读者会把它们当成已校验事实。'
              + '请直接回答用户的问题并补充披露，不要编造个股结论来通过门禁。',
            status: 'DISCLOSURE_REQUIRED',
            failures: [{
              rule_id: 'L302',
              claim_idx: null,
              field: 'answer',
              expected: '直接回答问题；未复算的数字注明「未经独立复核」并列出出处',
              actual: answer.slice(0, 60),
              hint:
                '在答复开头写明「以下数字未经独立复核」，并列出数字来源（落盘文件或取数渠道）。'
                + '不需要调用校验工具，也不要用一份个股 verdict 顶替对问题的回答。',
            }],
            hasHandoff: Boolean(handoffPath),
            answerHash,
            openDomain: true,
          })
          return
        }
        if (looksFinancial(answer)) {
          // 只报数字、不给方向的复盘答复：此前一律 DOMAIN_OPEN 放行，
          // 于是时钟读数 / 成交额这类没人算过的数字被当成已校验事实。
          // 不要求它调工具，只要求明说没复算。
          if (needsMarketDisclosure(answer, DISCLOSURE)) {
            await failTurn({
              agent,
              workspace,
              sessionId,
              turn,
              reason:
                '这份答复里有未经复算的金融数字，但没有说明它们未经独立复核。'
                + '复盘类答复可以不写 verdict，但这些数字读者会当成已校验事实。'
                + '请在答复开头写明「以下数字未经独立复核」并列出出处（落盘文件或取数渠道）。',
              status: 'DISCLOSURE_REQUIRED',
              nextText: '在答复开头加一句「以下数字未经独立复核」，并注明数字来源。不需要调用校验工具，也不要编造个股 verdict。',
              failures: [{
                rule_id: 'L303',
                claim_idx: null,
                field: 'answer',
                expected: '未复算的金融数字注明「未经独立复核」并给出出处',
                actual: answer.slice(0, 60),
                hint:
                  '加一句披露即可通过：写明数字未经独立复核，并列出落盘文件或取数渠道。',
              }],
              hasHandoff: Boolean(handoffPath),
              answerHash,
              openDomain: true,
            })
            return
          }
          // L304 数字溯源：披露只解决态度，不解决事实。答复里的数字必须能在本会话
          // 的工具返回里找到；找不到就是编造。只查大数（4 位以上），点位之间
          // 的和不计、整百关口不计 —— 实测两条真实复盘零误杀。
          if (config.traceProvenance !== 'off') {
            const texts = turnToolTexts(agent, undefined)
            if (texts.length > 0) {
              const misses = untracedNumbers(answer, texts)
              if (misses.length > 0) {
                const failure = {
                  rule_id: 'L304',
                  claim_idx: null,
                  field: 'answer',
                  expected: '答复里的数字要能在本会话的工具返回中找到',
                  actual: misses.slice(0, 8).join('、'),
                  hint: `这些数字本次会话一次都没取到过：${misses.slice(0, 8).join('、')}。`
                    + '要么补取数，要么删掉它们，要么明写这是估算/情景假设（估算值请写「假设」二字）。',
                }
                if (config.traceProvenance === 'block') {
                  await failTurn({
                    agent,
                    workspace,
                    sessionId,
                    turn,
                    reason:
                      '这份答复里有数字在本次会话的取数结果里找不到出处。'
                      + '披露不能替代溯源：读者会把它们当成取回来的读数。'
                      + `具体：${misses.slice(0, 6).join('、')}。`,
                    status: 'ANSWER_UNTRACEABLE',
                    nextText: '把这些数字换成取到的读数、补取一次、或删掉；'
                      + '情景推演里的假设值请显式写「假设」。不需要编造个股 verdict。',
                    failures: [failure],
                    hasHandoff: Boolean(handoffPath),
                    answerHash,
                    openDomain: true,
                  })
                  return
                }
                await record({
                  workspace,
                  session_id: sessionId,
                  turn,
                  attempt: 0,
                  status: 'ANSWER_UNTRACEABLE',
                  answer_sha256: answerHash,
                  has_handoff: Boolean(handoffPath),
                  failures: [failure],
                  reason: 'trace-warn',
                })
                return
              }
            }
          }
          await record({
            workspace,
            session_id: sessionId,
            turn,
            attempt: 0,
            status: 'DOMAIN_OPEN',
            answer_sha256: answerHash,
            has_handoff: Boolean(handoffPath),
            failures: [],
            reason: turnGated ? 'downgrade-accepted' : 'no-directional-claim',
          })
        }
        return
      }
    }
    let gatedPerTurn = gatedTurns.get(sessionId)
    if (!gatedPerTurn) {
      gatedPerTurn = new Set()
      gatedTurns.set(sessionId, gatedPerTurn)
    }
    gatedPerTurn.add(turn)

    // 交付物在前面已经扫过（D001/D003 已判定）；这里只剩 D002 需要门禁上下文。
    const undisclosed = undisclosedFailure(scan)

    // 没有豁免句、但报告里塞满了没人算过的数字、还不肯说一句"未经复算"——
    // 这正是删掉豁免句之后剩下的那条路。不拦数字（研究报告本就该有数字），
    // 只要求它明说这些数字没有被复算。
    if (undisclosed && !looksForeignFinancial(answer)) {
      await failTurn({
        agent,
        workspace,
        sessionId,
        turn,
        reason:
          '本次交付物里有未经 Caliper 复算的数字，且全文没有一句说明。'
          + '门禁只验了最终答复里的 claim，报告里的数字读者会当成已校验事实。'
          + `请在该文件开头写明「以下数字未经 caliper 复算」，或把要交付的判断写成 claim（${undisclosed.actual}）。`,
        status: 'DELIVERABLE_UNDISCLOSED',
        failures: [undisclosed],
        hasHandoff: Boolean(handoffPath),
        answerHash,
        deliverableFiles: scan.files.length,
        deliverableNumbers: scan.numbers,
        deliverableUncovered: scan.uncovered.reduce((sum, item) => sum + item.count, 0),
      })
      return
    }

    const receipt = receipts.get(sessionId, answer)
    // null turn 不是通配符：没有整数回合绑定的收据不能跨回合复用。
    const receiptTurnMatches = Boolean(receipt)
      && Number.isInteger(receipt.turn)
      && receipt.turn > 0
      && receipt.turn === turn
    const receiptWorkspaceMatches = !receipt || sameWorkspace(receipt.workspace, workspace)
    const receiptMatches = Boolean(receipt) && receiptTurnMatches && receiptWorkspaceMatches

    if (receiptMatches && receipt.status === 'PASS') {
      clear(sessionId)
      await record({
        workspace,
        session_id: sessionId,
        turn,
        attempt: 0,
        status: 'PASS',
        answer_sha256: answerHash,
        receipt_id: receipt.id,
        has_handoff: Boolean(handoffPath),
        failures: [],
        reason: 'receipt',
      })
      return
    }

    if (receiptMatches && receipt.status === 'DEGRADED' && config.allowDegraded) {
      clear(sessionId)
      await record({
        workspace,
        session_id: sessionId,
        turn,
        attempt: 0,
        status: 'DEGRADED',
        answer_sha256: answerHash,
        receipt_id: receipt.id,
        has_handoff: Boolean(handoffPath),
        failures: receipt.failures || [],
        reason: 'receipt-degraded',
      })
      return
    }

    if (handoffActive) {
      const active = countOf(sessionId, turn) > 0
      const decision = await runHandoff({
        runtime,
        workspace,
        sessionId,
        turn,
        active,
        message: answer,
        signal,
        timeoutMs: Math.max(config.timeoutMs, 60_000),
      })

      if (decision.allow) {
        clear(sessionId)
        await record({
          workspace,
          session_id: sessionId,
          turn,
          attempt: 0,
          status: decision.status,
          answer_sha256: answerHash,
          has_handoff: true,
          failures: [],
          reason: decision.reason,
        })
        return
      }

      if (decision.status === 'STUCK') {
        await record({
          workspace,
          session_id: sessionId,
          turn,
          attempt: countOf(sessionId, turn) + 1,
          status: 'STUCK',
          answer_sha256: answerHash,
          has_handoff: true,
          failures: [],
          reason: decision.reason,
        })
        throw new CaliperGateError(decision.reason, 'CALIPER_GATE_STUCK')
      }

      const runnerFailure = ['ERROR', 'TIMEOUT', 'UNAVAILABLE'].includes(decision.status)
      if (runnerFailure && !config.failClosedOnRunnerError) {
        await record({
          workspace,
          session_id: sessionId,
          turn,
          attempt: 0,
          status: decision.status,
          answer_sha256: answerHash,
          has_handoff: true,
          failures: [],
          reason: decision.reason,
        })
        return
      }

      await failTurn({
        agent,
        workspace,
        sessionId,
        turn,
        reason: decision.reason,
        status: decision.status,
        failures: [],
        hasHandoff: true,
        answerHash,
      })
      return
    }

    if (!config.components.toolGate) {
      throw new CaliperGateError(
        'components.toolGate=false 且没有可用的 Caliper handoff，本回合无法获得校验收据。请启用 components.toolGate 或提供 handoff 文件。',
        'CALIPER_GATE_NO_VERIFIER',
      )
    }

    const mismatchReason = receipt && !receiptTurnMatches
      ? '已有收据属于其他回合或没有回合绑定；最终答复必须在本回合重新校验。'
      : receipt && !receiptWorkspaceMatches
        ? '已有收据属于其他工作区；最终答复必须在当前工作区重新校验。'
        : null
    // 同回合已有收据但哈希不命中：不是"没有收据"，是模型在 COMPOSED 之后改动了
    // 成品文本（session-e9670ee3：bash 清理占位符/润色后发出，三次 NO_RECEIPT
    // 触发硬停）。点名根因，告诉它收据还在、该怎么发。
    const turnReceipt = receipt ? null : receipts.latestForTurn(sessionId, turn)
    const mutatedHint = !receipt && turnReceipt && turnReceipt.answerHash !== answerHash
      ? `本回合已签发过收据 ${String(turnReceipt.id).slice(0, 8)}（绑定成品答复 sha256 ${String(turnReceipt.answerHash).slice(0, 12)}…），但你发出的最终消息与它不一致——这是在 COMPOSED 之后又改动了文本。把最后一次工具返回的 canonical_answer 一字不动地原样发出；不要用 bash 清理或润色，不要增删任何字符。`
      : null
    const failures = mismatchReason ? [] : (receipt?.failures || [])
    const reason = mismatchReason
      || (receipt
        ? `收据状态为 ${receipt.status}，不允许直接交付。`
        : (mutatedHint ?? '最终答复没有 Caliper 收据。'))

    await failTurn({
      agent,
      workspace,
      sessionId,
      turn,
      reason,
      status: receipt?.status || (mutatedHint ? 'RECEIPT_MUTATED' : 'NO_RECEIPT'),
      failures,
      hasHandoff: false,
      answerHash,
    })
  }

  onTurnStopping.resetTurn = (sessionId, turn) => {
    const sessionAttempts = attempts.get(sessionId)
    if (sessionAttempts) {
      sessionAttempts.delete(turn)
      if (sessionAttempts.size === 0) attempts.delete(sessionId)
    }
    const sessionBlocks = blocks.get(sessionId)
    if (sessionBlocks) {
      sessionBlocks.delete(turn)
      if (sessionBlocks.size === 0) blocks.delete(sessionId)
    }
    repeats.get(sessionId)?.delete(turn)
    const perTurn = downgraded.get(sessionId)
    if (perTurn) {
      perTurn.delete(turn)
      if (perTurn.size === 0) downgraded.delete(sessionId)
    }
    const gated = gatedTurns.get(sessionId)
    if (gated) {
      gated.delete(turn)
      if (gated.size === 0) gatedTurns.delete(sessionId)
    }
  }

  onTurnStopping.resetSession = (sessionId) => {
    activeSessions.delete(sessionId)
    clear(sessionId)
  }

  return onTurnStopping
}
