import { describe, expect, it } from 'vitest'
import { claimed } from './claims'
import type { TranscriptPrompt, TranscriptTurn } from './vendor'

const txt = (text: string) => [{ text, type: 'text' as const }]
const turn = (
  turnId: string,
  content: string,
  extra: Partial<TranscriptTurn> = {},
): TranscriptTurn => ({
  content: txt(content),
  kind: 'turn',
  ordinal: Number(turnId.slice(1)),
  origin: { kind: 'user' },
  state: 'running',
  steps: [],
  turnId,
  ...extra,
})
const prmMap = (...items: TranscriptPrompt[]) => new Map(items.map((p) => [p.promptId, p]))
const pending = { content: txt('再拆一段'), promptId: 'prm_1' }

describe('claimed', () => {
  it('按 triggerPromptId/文本/插队帧 promptIds 及 prompts 状态认领', () => {
    const empty = prmMap()
    expect(claimed(pending, [turn('t3', '改写', { triggerPromptId: 'prm_1' })], empty)).toBe(true)
    expect(claimed(pending, [turn('t2', '再拆一段', { triggerPromptId: 'prm_0' })], empty)).toBe(
      false,
    )
    expect(claimed(pending, [turn('t2', '再拆一段')], empty)).toBe(true)
    expect(claimed(pending, [turn('t2', '别的话')], empty)).toBe(false)

    const frame = {
      content: txt('再拆一段'),
      frameId: 't2.1.f2',
      kind: 'text' as const,
      promptIds: ['prm_1'],
      role: 'user' as const,
      text: '再拆一段',
    }
    const steps = [
      {
        frames: [frame],
        kind: 'step' as const,
        ordinal: 1,
        state: 'running' as const,
        stepId: 't2.1',
        turnId: 't2',
      },
    ]
    expect(
      claimed(pending, [turn('t2', '第一句', { steps, triggerPromptId: 'prm_0' })], empty),
    ).toBe(true)

    const base = { createdAt: '2026-09-05T00:00:00Z', promptId: 'prm_1' }
    for (const [status, ok] of [
      ['queued', true],
      ['aborted', true],
      ['running', false],
    ] as const) {
      expect(claimed(pending, [], prmMap({ ...base, status }))).toBe(ok)
    }
  })
})
