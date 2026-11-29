import { describe, expect, it, vi } from 'vitest'
import { LocalPromptStore, type LocalTimeline } from './local-prompts'
import type { TranscriptPrompt, TranscriptTurn } from './vendor'

const txt = (text: string) => [{ text, type: 'text' as const }]
const item = (promptId: string) => ({ content: txt(promptId), promptId })
const turn = (turnId: string, triggerPromptId: string): TranscriptTurn => ({
  content: txt('x'),
  kind: 'turn',
  ordinal: Number(turnId.slice(1)),
  origin: { kind: 'user' },
  state: 'running',
  steps: [],
  triggerPromptId,
  turnId,
})
const prm = (promptId: string, status: TranscriptPrompt['status']): TranscriptPrompt => ({
  content: txt(promptId),
  createdAt: '2026-10-01T00:00:00Z',
  promptId,
  status,
})
const idle: LocalTimeline = { prompts: [], turnActive: false, turns: [] }

describe('LocalPromptStore', () => {
  it('发送/回执/接替/完成与失败撤回状态机（含并发发送与 queued 接替）', () => {
    const store = new LocalPromptStore()
    expect(store.begin('c1', item('p1'), idle)).toBe(true)
    expect(store.get('c1')).toMatchObject({ inFlightPromptId: 'p1', pending: [item('p1')] })
    expect(store.getLocalTurnState('c1')).toEqual({ generation: 1, pending: 1 })
    expect(store.hasPendingLocalWork('c1', idle)).toBe(true)

    expect(store.begin('c1', item('p2'), idle)).toBe(false)
    store.rollback('c1', 'p2', false)
    store.rollback('c1', 'never', false)
    expect(store.get('c1')).toMatchObject({
      inFlightPromptId: 'p1',
      pending: [item('p1')],
      requests: ['p1'],
    })

    const genBefore = store.getLocalTurnState('c1').generation
    store.accepted('c1', 'p1')
    expect(store.getLocalTurnState('c1')).toEqual({ generation: genBefore + 1, pending: 0 })
    expect(store.hasPendingLocalWork('c1', idle)).toBe(true)
    expect(
      store.hasPendingLocalWork('c1', {
        prompts: [prm('p1', 'running')],
        turnActive: true,
        turns: [turn('t1', 'p1')],
      }),
    ).toBe(true)
    const done: LocalTimeline = {
      prompts: [prm('p1', 'completed')],
      turnActive: false,
      turns: [turn('t1', 'p1')],
    }
    expect(store.hasPendingLocalWork('c1', done)).toBe(false)

    expect(store.begin('c1', item('p3'), done)).toBe(true)
    store.rollback('c1', 'p3', true)
    expect(store.get('c1')).toMatchObject({ inFlightPromptId: null, pending: [] })
    expect(store.hasPendingLocalWork('c1', idle)).toBe(false)

    store.begin('c1', item('p4'), idle)
    store.begin('c1', item('p5'), { prompts: [prm('p4', 'queued')], turnActive: true, turns: [] })
    expect(store.get('c1').pending).toEqual([item('p5')])
  })

  it('settle 仅清当前轮、对话隔离、快照引用稳定与订阅退订', () => {
    const store = new LocalPromptStore()
    const empty = store.get('c2')
    const listener = vi.fn()
    const stop = store.subscribe(listener)

    store.begin('c1', item('p1'), idle)
    const snap = store.get('c1')
    expect(store.get('c1')).toBe(snap)
    expect(store.get('c2')).toBe(empty)
    expect(store.getLocalTurnState('c2')).toEqual({ generation: 0, pending: 0 })
    expect(listener).toHaveBeenCalledTimes(1)

    store.settle('c1', 'other')
    expect(store.get('c1').inFlightPromptId).toBe('p1')
    store.settle('c1', 'p1')
    expect(store.get('c1').inFlightPromptId).toBeNull()

    stop()
    const calls = listener.mock.calls.length
    store.accepted('c1', 'p1')
    expect(listener).toHaveBeenCalledTimes(calls)
    expect(store.get('c1')).not.toBe(snap)
  })
})
