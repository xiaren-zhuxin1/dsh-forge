export function resolveTurn(agent, agents, fallback) {
  const session = agent?.session
  if (session && typeof agents?.turnBoundaryOf === 'function') {
    try {
      const lastTurn = agents.turnBoundaryOf(session)?.lastTurn
      if (Number.isInteger(lastTurn) && lastTurn > 0) return lastTurn
    } catch {
    }
  }
  const sessionId = String(session?.id ?? agent?.id ?? 'unknown')
  const value = fallback?.get(sessionId)
  return Number.isInteger(value) && value > 0 ? value : null
}
