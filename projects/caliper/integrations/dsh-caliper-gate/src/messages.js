import { randomUUID } from 'node:crypto'

export function textBlock(text) {
  return { type: 'text', text: String(text) }
}

export function createSteerMessage(text, summary = 'Caliper 门禁返修') {
  return {
    id: randomUUID(),
    role: 'user',
    content: [textBlock(text)],
    source: { kind: 'caliper-gate', form: 'notice', summary },
  }
}
