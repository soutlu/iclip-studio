import { afterEach, describe, expect, it, vi } from 'vitest'
import { server } from '@/testing/mocks/server'
import { mockTranscriptPage } from '@/testing/mocks/transcript'
import { FakeTranscriptServer, type SeedStream } from '@/testing/transcript-server'
import { TranscriptConnection } from './connection'
import { LocalPromptStore } from './local-prompts'
import { MainTranscriptPool } from './main-pool'
import type { TranscriptOperation } from './vendor'
import type { TranscriptView } from './view'

const TAIL_TEXT = '这是第 2 轮的回复。'
type FrameRef = {
  readonly frameId: string
  readonly stepId: string
  readonly turnId: string
  readonly type: 'frame'
}
const TAIL: FrameRef = { frameId: 't2.1.f3', stepId: 't2.1', turnId: 't2', type: 'frame' }
const HISTORY = mockTranscriptPage().items as unknown as SeedStream['items']
const fref = (n: number): FrameRef => ({
  frameId: `t${n}.1.f1`,
  stepId: `t${n}.1`,
  turnId: `t${n}`,
  type: 'frame',
})
const append = (offset: number, text: string, target: FrameRef = TAIL): TranscriptOperation[] => [
  { offset, op: 'append', target, text },
]
const turn = (n: number) => {
  const frames = [{ frameId: `t${n}.1.f1`, kind: 'text', role: 'assistant', text: `回复 ${n}` }]
  const steps = [
    { frames, kind: 'step', ordinal: 1, state: 'completed', stepId: `t${n}.1`, turnId: `t${n}` },
  ]
  return {
    content: [{ text: `问 ${n}`, type: 'text' }],
    kind: 'turn',
    ordinal: n,
    origin: { kind: 'user' },
    state: 'completed',
    steps,
    turnId: `t${n}`,
  }
}
const turns = (n: number) =>
  Array.from({ length: n }, (_, i) => turn(i + 1)) as unknown as SeedStream['items']
const textOf = (v: TranscriptView) =>
  v.items
    .flatMap((i) => (i.kind === 'turn' ? i.steps : []))
    .flatMap((s) => s.frames)
    .map((f) => ('text' in f ? f.text : ''))
    .join('|')
const pools: MainTranscriptPool[] = []
const setup = (
  opts: { conversations?: string[]; items?: SeedStream['items']; maxResident?: number } = {},
) => {
  const fake = new FakeTranscriptServer()
  for (const id of opts.conversations ?? ['c1'])
    fake.seed(id, 'main', { items: opts.items ?? HISTORY, title: '夜景' })
  server.use(...fake.handlers())
  const connection = new TranscriptConnection({
    createSocket: fake.createSocket,
    url: 'ws://test/api/ws',
  })
  connection.connect()
  const localPrompts = new LocalPromptStore()
  const pool = new MainTranscriptPool({
    connection,
    localPrompts,
    ...(opts.maxResident === undefined ? {} : { maxResident: opts.maxResident }),
  })
  pools.push(pool)
  return { connection, fake, localPrompts, pool }
}
const ready = (pool: MainTranscriptPool, id = 'c1') =>
  vi.waitFor(() => expect(pool.view(id).status).toBe('ready'))
const bcast = (
  fake: FakeTranscriptServer,
  type: 'transcript.reset' | 'transcript.ops',
  payload: object,
) =>
  fake.broadcast({
    payload: { agent_id: 'main', type, ...payload },
    seq: 0,
    session_id: 'c1',
    stream_epoch: fake.stream('c1').epoch,
    type,
  })
const snap = (items: unknown[] = []) => ({
  interactions: [],
  items,
  meta: {},
  prompts: [],
  tasks: [],
  todos: [],
})
const beginLocal = (lp: LocalPromptStore, id = 'c1') =>
  lp.begin(
    id,
    { content: [{ text: '再来', type: 'text' }], promptId: 'p1' },
    { prompts: [], turnActive: false, turns: [] },
  )

afterEach(() => {
  vi.useRealTimers()
  for (const p of pools.splice(0)) p.close()
})

describe('MainTranscriptPool', () => {
  it('首屏读基线订阅、翻旧页合并并缓冲在途批次，在途本地发送触发再读', async () => {
    const { fake, localPrompts, pool } = setup({ items: turns(14) })
    const relInit = fake.holdPages()
    pool.activate('c1')
    await vi.waitFor(() => expect(fake.pageRequests).toHaveLength(1))
    beginLocal(localPrompts)
    relInit()
    await vi.waitFor(() => expect(fake.pageRequests).toHaveLength(2))
    await ready(pool)
    expect(fake.received('subscribe_v2')[0]?.payload).toMatchObject({
      transcript_epoch: { main: fake.stream('c1').epoch },
      transcript_since: { main: 0 },
    })
    expect(pool.view('c1')).toMatchObject({ hasMoreOlder: true, title: '夜景' })

    const release = fake.holdPages()
    const older = pool.loadOlder('c1')
    await vi.waitFor(() => expect(pool.view('c1').loadingOlder).toBe(true))
    fake.push('c1', 'main', append('回复 14'.length, '续', fref(14)))
    expect(textOf(pool.view('c1'))).not.toContain('回复 14续')
    release()
    await older
    await vi.waitFor(() => expect(textOf(pool.view('c1'))).toContain('回复 14续'))
    expect(textOf(pool.view('c1'))).not.toContain('回复 14续续')
    expect(fake.pageRequests.at(-1)).toMatchObject({ beforeTurn: 't5' })
    expect(pool.view('c1').hasMoreOlder).toBe(false)
  })

  it('断线补缺不重读；重启换 epoch、断档、错位与在途/空 reset 恢复', async () => {
    const { connection, fake, pool } = setup()
    pool.activate('c1')
    await ready(pool)

    fake.dropConnections()
    fake.push('c1', 'main', append(TAIL_TEXT.length, '甲'))
    fake.push('c1', 'main', append(TAIL_TEXT.length + 1, '乙'))
    connection.reconnect()
    await vi.waitFor(() => expect(textOf(pool.view('c1'))).toContain(`${TAIL_TEXT}甲乙`))
    expect(fake.pageRequests).toHaveLength(1)

    fake.restart()
    const restarted = fake.stream('c1').epoch
    connection.reconnect()
    await vi.waitFor(() => expect(connection.watermarkOf('c1', 'main')?.epoch).toBe(restarted))
    fake.push('c1', 'main', append(TAIL_TEXT.length + 2, '丙'))
    await vi.waitFor(() => expect(textOf(pool.view('c1'))).toContain(`${TAIL_TEXT}甲乙丙`))

    const reqs = fake.pageRequests.length
    fake.push('c1', 'main', append(TAIL_TEXT.length + 3, '丁'), { deliver: false })
    fake.push('c1', 'main', append(TAIL_TEXT.length + 4, '戊'))
    await vi.waitFor(() => expect(textOf(pool.view('c1'))).toContain(`${TAIL_TEXT}甲乙丙丁戊`))

    bcast(fake, 'transcript.ops', { ops: append(999, '错位'), seq: fake.stream('c1').seq + 1 })
    await vi.waitFor(() => expect(fake.pageRequests).toHaveLength(reqs + 2))
    expect(textOf(pool.view('c1'))).not.toContain('错位')

    const relRef = fake.holdPages()
    pool.refresh('c1')
    await vi.waitFor(() => expect(fake.pageRequests).toHaveLength(reqs + 3))
    bcast(fake, 'transcript.reset', { has_more_older: false, seq: 40, snapshot: snap([turn(9)]) })
    bcast(fake, 'transcript.ops', { ops: append('回复 9'.length, '后续', fref(9)), seq: 41 })
    relRef()
    await vi.waitFor(() => expect(textOf(pool.view('c1'))).toBe('回复 9后续'))

    const relEmpty = fake.holdPages()
    pool.refresh('c1')
    await vi.waitFor(() => expect(fake.pageRequests).toHaveLength(reqs + 4))
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    bcast(fake, 'transcript.reset', {
      has_more_older: true,
      seq: fake.stream('c1').seq,
      snapshot: snap(),
    })
    relEmpty()
    await vi.advanceTimersByTimeAsync(100)
    expect(textOf(pool.view('c1'))).toContain(TAIL_TEXT)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(fake.pageRequests).toHaveLength(reqs + 5)
  })

  it('LRU 淘汰（在途不订阅、使用中与本地未完成保留）与 404 不重试', async () => {
    const s1 = setup({ conversations: ['c0', 'c1', 'c2', 'c3', 'c4'], maxResident: 1 })
    s1.pool.activate('c0')
    await ready(s1.pool, 'c0')
    for (const id of ['c1', 'c2', 'c3']) {
      const rel = s1.pool.activate(id)
      await ready(s1.pool, id)
      if (id === 'c1') beginLocal(s1.localPrompts, 'c1')
      rel()
    }
    expect(s1.fake.received('unsubscribe_v2').map((f) => f.payload?.session_id)).toEqual(['c2'])

    const relPage = s1.fake.holdPages()
    s1.pool.activate('c4')()
    await vi.waitFor(() => expect(s1.fake.pageRequests.at(-1)?.conversationId).toBe('c4'))
    s1.pool.activate('c3')()
    relPage()
    await Promise.resolve()
    expect(
      s1.fake.received('subscribe_v2').filter((f) => f.payload?.session_id === 'c4'),
    ).toHaveLength(0)

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const s3 = setup({ conversations: [] })
    s3.pool.activate('missing')
    await vi.advanceTimersByTimeAsync(100)
    expect(s3.pool.view('missing')).toMatchObject({
      error: '该对话不存在或不属于当前账号，无法查看',
      status: 'error',
    })
    await vi.advanceTimersByTimeAsync(5_000)
    expect(s3.fake.pageRequests).toHaveLength(1)
  })
})
