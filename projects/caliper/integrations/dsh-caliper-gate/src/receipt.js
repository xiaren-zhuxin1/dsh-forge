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
