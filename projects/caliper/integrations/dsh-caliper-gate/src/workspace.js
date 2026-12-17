import path from 'node:path'

export function sameWorkspace(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string') return false
  const a = path.resolve(left)
  const b = path.resolve(right)
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
}
