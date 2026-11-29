import { afterEach, describe, expect, it, vi } from 'vitest'
import { server } from '@/testing/mocks/server'
import { mockChildPage } from '@/testing/mocks/transcript'
import { FakeTranscriptServer, type SeedStream } from '@/testing/transcript-server'
import { TranscriptConnection } from './connection'
import { SubAgentTranscriptPool } from './sub-agent-pool'
import type { TranscriptView } from './view'

const CHILD = 'run-child'
const OTHER = 'run-other'
const ITEMS = mockChildPage('c1', 't2-child').items as unknown as SeedStream['items']
const textOf = (v: TranscriptView) =>
  v.items
    .flatMap((i) => (i.kind === 'turn' ? i.steps : []))
    .flatMap((s) => s.frames)
    .map((f) => ('text' in f ? f.text : ''))
    .join('|')
const pools: SubAgentTranscriptPool[] = []

afterEach(() => {
  vi.useRealTimers()
  for (const p of pools.splice(0)) p.close()
})

describe('SubAgentTranscriptPool', () => {
  it('读基线订阅、断档重读、空 reset 退避重读并支持同会话切换子代理退订前一个', async () => {
    const fake = new FakeTranscriptServer()
    fake.seed('c1', 'main', { items: [] })
    for (const id of [CHILD, OTHER]) fake.seed('c1', id, { items: ITEMS })
    server.use(...fake.handlers())
    const conn = new TranscriptConnection({
      createSocket: fake.createSocket,
      url: 'ws://test/api/ws',
    })
    conn.connect()
    const pool = new SubAgentTranscriptPool(conn)
    pools.push(pool)
    const ready = (agent = CHILD) =>
      vi.waitFor(() => expect(pool.view('c1', agent).status).toBe('ready'))

    pool.activate('c1', CHILD)
    await ready()
    expect(fake.pageRequests).toEqual([{ agentId: CHILD, beforeTurn: null, conversationId: 'c1' }])
    expect(fake.received('subscribe_v2').at(-1)?.payload).toMatchObject({
      transcript: { [CHILD]: 'delta' },
      transcript_since: { [CHILD]: 0 },
    })
    expect(textOf(pool.view('c1', CHILD))).toContain('S3-1 特写')

    const frame = { frameId: 't1.1.f2', stepId: 't1.1', turnId: 't1', type: 'frame' } as const
    const head = textOf(pool.view('c1', CHILD)).split('|').at(-1) ?? ''
    fake.push('c1', CHILD, [{ offset: head.length, op: 'append', target: frame, text: '甲' }], {
      deliver: false,
    })
    fake.push('c1', CHILD, [{ offset: head.length + 1, op: 'append', target: frame, text: '乙' }])
    await vi.waitFor(() => expect(textOf(pool.view('c1', CHILD))).toContain(`${head}甲乙`))
    expect(fake.pageRequests).toHaveLength(2)

    const stream = fake.stream('c1', CHILD)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const snapshot = { interactions: [], items: [], meta: {}, prompts: [], tasks: [], todos: [] }
    fake.broadcast({
      payload: {
        agent_id: CHILD,
        has_more_older: true,
        seq: stream.seq,
        snapshot,
        type: 'transcript.reset',
      },
      seq: 0,
      session_id: 'c1',
      stream_epoch: stream.epoch,
      type: 'transcript.reset',
    })
    await vi.advanceTimersByTimeAsync(100)
    expect(textOf(pool.view('c1', CHILD))).toContain('S3-1 特写')
    await vi.advanceTimersByTimeAsync(5_000)
    expect(fake.pageRequests).toHaveLength(3)
    vi.useRealTimers()

    pool.activate('c1', OTHER)
    await ready(OTHER)
    expect(fake.received('unsubscribe_v2')).toHaveLength(1)
    expect(fake.received('subscribe_v2').at(-1)?.payload?.transcript).toEqual({ [OTHER]: 'delta' })
  })
})
