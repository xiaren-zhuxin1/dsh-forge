import { randomUUID } from 'node:crypto'
import { answerSha256 } from './answer.js'

export function createReceiptStore(options = {}) {
  const ttlMs = options.ttlMs ?? 10 * 60_000
  const now = options.now ?? (() => Date.now())
  const records = new Map()

  const keyOf = (sessionId, hash) => `${sessionId}:${hash}`

  const prune = () => {
    const current = now()
    for (const [key, record] of records) {
      if (record.expiresAt <= current) records.delete(key)
    }
  }

  return {
    issue(input) {
      prune()
      const hash = answerSha256(input.answer)
      const record = {
        // 允许预占式签发：tool 层在 render 之前 mint 出 id 写进附注块，
        // issue 时用同一个 id，保证"答复里看到的收据号"与收据台账一致。
        id: typeof input.id === 'string' && input.id ? input.id : randomUUID(),
        sessionId: String(input.sessionId),
        turn: Number.isInteger(input.turn) && input.turn > 0 ? input.turn : null,
        workspace: typeof input.workspace === 'string' ? input.workspace : null,
        answerHash: hash,
        status: input.status,
        failures: Array.isArray(input.failures) ? input.failures.slice(0, 12) : [],
        createdAt: now(),
        expiresAt: now() + ttlMs,
      }
      records.set(keyOf(record.sessionId, hash), record)
      return record
    },
    get(sessionId, answer) {
      prune()
      const hash = answerSha256(answer)
      const record = records.get(keyOf(String(sessionId), hash))
      if (!record) return null
      if (record.expiresAt <= now()) {
        records.delete(keyOf(record.sessionId, hash))
        return null
      }
      return record
    },
    // 回合内最近一次签发的收据（不看 answer 哈希）。turn-stopping 在最终消息
    // 哈希不命中时用它点名根因：session-e9670ee3 实测，模型 COMPOSED 后用
    // bash 清理/润色文本再发出，三次 NO_RECEIPT 只说「没有收据」，模型不知道
    // 自己改坏了什么。有了它就能告诉模型"收据在，是你改了字"。
    latestForTurn(sessionId, turn) {
      prune()
      const target = String(sessionId)
      const wantedTurn = Number.isInteger(turn) && turn > 0 ? turn : null
      let latest = null
      for (const record of records.values()) {
        if (record.sessionId !== target) continue
        if (wantedTurn !== null && record.turn !== wantedTurn) continue
        // >= ：同一毫秒签发两张收据时，后签发的胜出（Map 保序，语义=最近一次）
        if (!latest || record.createdAt >= latest.createdAt) latest = record
      }
      return latest
    },
    clear(sessionId) {
      const target = String(sessionId)
      for (const [key, record] of records) {
        if (record.sessionId === target) records.delete(key)
      }
    },
    clearAll() {
      records.clear()
    },
    get size() {
      prune()
      return records.size
    },
  }
}
