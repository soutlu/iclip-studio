import { afterEach, describe, expect, it, vi } from 'vitest'
import { addMockConversation } from '@/testing/mocks/conversations'
import { FakeSocket, SERVER_HELLO } from '@/testing/ws'
import { type SessionUpdate, TranscriptConnection, type TranscriptOps } from './connection'

const SNAP = {
  attachments: [],
  interactions: [],
  items: [],
  meta: {},
  prompts: [],
  tasks: [],
  todos: [],
}
const AT = '2026-10-30T08:00:00+00:00'
const ENV = { owner_user_id: 'u1', timestamp: AT }
const BODY = '帧正文不进日志'
const mark = (seq: number, epoch = 'e1') => ({ epoch, seq })
const noop = { onOps: () => true, onReset: () => {} }
const openSock = (s?: FakeSocket) => {
  if (s) {
    s.readyState = 1
    s.deliver(SERVER_HELLO)
  }
}
const reset = (seq: number, cid = 'c1', epoch = 'e1') => ({
  payload: {
    agent_id: 'main',
    has_more_older: true,
    seq,
    snapshot: SNAP,
    type: 'transcript.reset',
  },
  session_id: cid,
  stream_epoch: epoch,
  timestamp: AT,
  type: 'transcript.reset',
})
const ops = (seq: number, cid = 'c1', list: TranscriptOps = [], epoch = 'e1', agent = 'main') => ({
  payload: { agent_id: agent, ops: list, seq, type: 'transcript.ops' },
  session_id: cid,
  stream_epoch: epoch,
  timestamp: AT,
  type: 'transcript.ops',
})
const fsEv = (
  cid: string,
  changes: Array<{ change: 'created' | 'modified' | 'deleted'; path: string }>,
) => ({ payload: { changes }, session_id: cid, timestamp: AT, type: 'event.fs.changed' })

describe('TranscriptConnection', () => {
  let socket: FakeSocket
  let received: Array<[string, TranscriptOps]>
  let accept: boolean

  function connect(cids: string[] = ['c1'], now = () => 1_000) {
    socket = new FakeSocket()
    received = []
    accept = true
    const conn = new TranscriptConnection({
      createSocket: () => socket as unknown as WebSocket,
      now,
      url: 'ws://test/ws',
    })
    conn.connect()
    for (const cid of cids)
      conn.subscribe(cid, {
        onOps: (_a, l) => {
          received.push([cid, l])
          return accept
        },
        onReset: () => received.push([cid, []]),
      })
    socket.deliver(SERVER_HELLO)
    return conn
  }

  afterEach(() => vi.useRealTimers())

  it('订阅分流、水位推进/拒收/换 epoch、档位切换与 ping/stale', () => {
    let clock = 1_000
    const conn = connect(['c1', 'c2'], () => clock)
    expect(socket.frames().map((f) => f.payload?.['session_id'])).toEqual(['c1', 'c2'])
    expect(socket.frames()[0]?.payload).not.toHaveProperty('transcript_since')

    socket.deliver(ops(3, 'c1'))
    socket.deliver(ops(9, 'c2'))
    accept = false
    socket.deliver(ops(4, 'c1'))
    expect([received.map(([c]) => c), conn.watermarkOf('c1', 'main')]).toEqual([
      ['c1', 'c2', 'c1'],
      mark(3),
    ])
    accept = true
    socket.deliver(ops(2, 'c1', [], 'e2'))
    expect(conn.watermarkOf('c1', 'main')).toEqual(mark(2, 'e2'))
    socket.deliver(reset(1, 'c1'))
    expect(conn.watermarkOf('c1', 'main')).toEqual(mark(1))

    conn.subscribe('c3', noop, 'delta', 'main', mark(12, 'e7'))
    conn.subscribe('c3', noop, 'turn', 'main')
    const subs = socket
      .frames()
      .filter((f) => f.type === 'subscribe_v2' && f.payload?.['session_id'] === 'c3')
    expect(subs[0]?.payload).toMatchObject({
      transcript_epoch: { main: 'e7' },
      transcript_since: { main: 12 },
    })
    expect(subs[1]?.payload).not.toHaveProperty('transcript_since')

    socket.deliver({ payload: { nonce: 'abc' }, type: 'ping' })
    expect([socket.frames().at(-1), conn.health().stale]).toEqual([
      { payload: { nonce: 'abc' }, type: 'pong' },
      false,
    ])
    clock += 31_000
    expect(conn.health().stale).toBe(true)
  })

  it('断线重连退避携水位、not_found 不重订、close/connect 隔离与 reconnect()', async () => {
    vi.useFakeTimers()
    const conn = connect(['c1', 'c2'])
    let refused = false
    conn.subscribe('c-gone', { ...noop, onNotFound: () => void (refused = true) })
    socket.deliver({
      id: socket.frames().find((f) => f.payload?.['session_id'] === 'c-gone')?.id,
      payload: { not_found: ['c-gone'] },
      type: 'ack',
    })
    expect(refused).toBe(true)

    socket.deliver(ops(5, 'c1'))
    socket.deliver(ops(6, 'c2'))
    const before = socket
    before.onclose?.()
    vi.advanceTimersByTime(2_000)
    socket.deliver(SERVER_HELLO)
    expect(
      before
        .frames()
        .filter((f) => f.type === 'subscribe_v2')
        .slice(3)
        .map((f) => [f.payload?.['session_id'], f.payload?.['transcript_since']]),
    ).toEqual([
      ['c1', { main: 5 }],
      ['c2', { main: 6 }],
    ])

    const sockets: FakeSocket[] = []
    const applied: TranscriptOps[] = []
    const c2 = new TranscriptConnection({
      createSocket: () => {
        const s = new FakeSocket()
        s.readyState = 0
        s.close = () => {
          const c = s.readyState === 0
          s.readyState = 2
          setTimeout(() => {
            s.readyState = 3
            if (c) s.onerror?.()
            s.onclose?.()
          }, 0)
        }
        sockets.push(s)
        return s as unknown as WebSocket
      },
      url: 'ws://test/ws',
    })
    c2.connect()
    c2.subscribe('c1', { onOps: (_a, b) => void applied.push(b), onReset: () => {} })
    c2.close()
    c2.connect()
    openSock(sockets[1])
    await vi.advanceTimersByTimeAsync(2_000)
    sockets[1]?.deliver(ops(7))
    expect([applied, c2.health().connected]).toEqual([[[]], true])

    c2.reconnect()
    expect(sockets[1]?.onclose).toBeNull()
    openSock(sockets[2])
    expect(sockets[2]?.frames()[0]?.payload?.['transcript_since']).toEqual({ main: 7 })
    c2.close()
    await vi.runOnlyPendingTimersAsync()
  })

  it('非法帧告警不泄正文并丢弃；合法全局帧免订阅接收并支持退订', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const conn = connect()
    const seen: SessionUpdate[] = []
    const stop = conn.watchSessions((u) => seen.push(u))
    socket.deliver(ops(5))

    for (const [raw, type] of [
      [`{"type":"${BODY}`, undefined],
      [
        JSON.stringify({
          ...ENV,
          payload: { title: { text: BODY } },
          session_id: 'c9',
          type: 'session.meta.updated',
        }),
        'session.meta.updated',
      ],
    ] as const) {
      warn.mockClear()
      socket.onmessage?.({ data: raw })
      expect(warn).toHaveBeenCalledWith(expect.any(String), { issues: expect.any(Array), type })
      expect(JSON.stringify(warn.mock.calls)).not.toContain(BODY)
    }
    expect([conn.watermarkOf('c1', 'main'), seen]).toEqual([mark(5), []])

    const row = addMockConversation('新对话')
    const ev = (type: string, session_id: string, payload?: object) => ({
      ...ENV,
      ...(payload ? { payload } : {}),
      session_id,
      type,
    })
    for (const msg of [
      ev('session.meta.updated', 'c9', { title: '夜景' }),
      ev('event.session.work_changed', 'c9', { busy: true, pending_interaction: 'approval' }),
      ev('event.generation.changed', 'c9', {
        id: 'j1',
        kind: 'image',
        metadata: { frame: 3 },
        operation: 'generate',
        status: 'submitted',
      }),
      ev('event.session.created', row.id, row),
      ev('event.session.deleted', row.id),
    ])
      socket.deliver(msg)
    expect(seen).toMatchObject([
      { conversationId: 'c9', kind: 'title', title: '夜景' },
      { busy: true, conversationId: 'c9', kind: 'activity' },
      { conversationId: 'c9', jobId: 'j1', kind: 'generation', metadata: { frame: 3 } },
      { conversationId: row.id, kind: 'created', row },
      { conversationId: row.id, kind: 'deleted' },
    ])
    stop()
    socket.deliver(ev('session.meta.updated', 'c9', { title: '后来的' }))
    expect(seen).toHaveLength(5)
  })

  it('watchFs 目录/递归分流；子代理独立水位、404 精准退订与退订', () => {
    const conn = connect(['c1'])
    const [exact, whole, dir]: [string[], string[], string[]] = [[], [], []]
    conn.watchFs('c1', ['video_shot.json'], (l) => exact.push(...l.map((c) => c.path)))
    conn.watchFs('c1', [''], (l) => whole.push(...l.map((c) => c.path)), { recursive: true })
    conn.watchFs('c1', ['frames'], (l) => dir.push(...l.map((c) => c.path)))

    socket.deliver(fsEv('c2', [{ change: 'modified', path: 'video_shot.json' }]))
    socket.deliver(
      fsEv('c1', [
        { change: 'modified', path: 'video_shot.json' },
        { change: 'created', path: 'frames/a.json' },
        { change: 'created', path: 'frames/grids/b.json' },
      ]),
    )
    expect([exact, whole, dir]).toEqual([
      ['video_shot.json'],
      ['video_shot.json', 'frames/a.json', 'frames/grids/b.json'],
      ['frames/a.json'],
    ])

    socket.deliver(ops(5, 'c1'))
    let healthyRefused = false
    let staleRefused = false
    conn.subscribe(
      'c1',
      { ...noop, onNotFound: () => void (healthyRefused = true) },
      'delta',
      'run-a',
    )
    expect(socket.frames().at(-1)?.payload).toMatchObject({
      transcript: { main: 'delta', 'run-a': 'delta' },
      transcript_since: { main: 5 },
    })
    socket.deliver(ops(3, 'c1', [], 'e1', 'run-a'))
    conn.subscribe(
      'c1',
      { ...noop, onNotFound: () => void (staleRefused = true) },
      'delta',
      'stale',
    )
    socket.deliver({
      code: 404,
      id: socket.frames().at(-1)?.id,
      msg: 'agent not in session',
      type: 'ack',
    })
    expect([staleRefused, healthyRefused, conn.watermarkOf('c1', 'run-a')]).toEqual([
      true,
      false,
      mark(3),
    ])

    conn.unsubscribe('c1', 'run-a')
    expect(socket.frames().at(-1)?.payload).toEqual({ agent_ids: ['run-a'], session_id: 'c1' })
    conn.unsubscribe('c1', 'main')
    expect(socket.frames().at(-1)?.payload).toEqual({ session_id: 'c1' })
  })
})
