export function createTurnBudget(config, options = {}) {
  const now = options.now ?? (() => Date.now())
  const starts = new Map()
  const key = (sessionId, turn) => `${sessionId}#${turn ?? 'null'}`

  const budgetMs = Math.max(0, Number(config?.turnBudgetMinutes ?? 45)) * 60_000

  const start = (sessionId, turn) => {
    if (budgetMs <= 0) return
    starts.set(key(sessionId, turn), now())
  }

  const elapsedMs = (sessionId, turn) => {
    const began = starts.get(key(sessionId, turn))
    return Number.isFinite(began) ? now() - began : 0
  }

  const exceeded = (sessionId, turn) => {
    if (budgetMs <= 0) return false
    return elapsedMs(sessionId, turn) > budgetMs
  }

  const clear = (sessionId, turn) => {
    starts.delete(key(sessionId, turn))
  }

  const clearSession = (sessionId) => {
    for (const k of [...starts.keys()]) {
      if (k.startsWith(`${sessionId}#`)) starts.delete(k)
    }
  }

  const clearAll = () => {
    starts.clear()
  }

  return { budgetMs, start, elapsedMs, exceeded, clear, clearSession, clearAll }
}
