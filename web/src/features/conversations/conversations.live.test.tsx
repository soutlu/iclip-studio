import { act, waitFor } from '@testing-library/react'
import type { QueryClient } from '@tanstack/react-query'
import { http, HttpResponse } from 'msw'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { USER_QUERY_KEY } from '@/shared/auth/session'
import { addMockConversation, loginAs, mockAuthUser } from '@/testing/mocks/handlers'
import { server } from '@/testing/mocks/server'
import { renderWithProviders } from '@/testing/render'
import { sessionEnvelope } from '@/testing/ws'
import { DEFAULT_AUDIT_FILTERS, useAuditConversations } from './audit.api'
import { conversationsQueryKeys, type Conversation } from './conversations.api'
import { conversationRowsOf } from './conversation-rows'
import { useLiveConversations } from './conversations.live'
import { useVideoProgress } from './video-progress.api'

function Harness({ withAudit = false }: { withAudit?: boolean }) {
  useLiveConversations()
  useAuditConversations(DEFAULT_AUDIT_FILTERS, withAudit)
  useVideoProgress()
  return null
}

const AUDIT_KEY = conversationsQueryKeys.audit(DEFAULT_AUDIT_FILTERS)
const SIDEBAR_KEY = conversationsQueryKeys.sidebar('all')
const MORE_KEY = conversationsQueryKeys.more({ state: 'all' })
const PROGRESS_KEY = conversationsQueryKeys.videoProgress
const OTHER = '0199aaaa-bbbb-7ccc-8ddd-eeeeffff0009'

const convRow = (overrides: Partial<Conversation> = {}) =>
  Object.assign(addMockConversation('秋季片', '2026-09-20T00:00:00Z', overrides.ownerUserId), {
    completedAt: '2026-09-20T01:00:00Z',
    ...overrides,
  })
const mergeRead = (qc: QueryClient, rows: Conversation[]) => {
  const s = conversationRowsOf(qc)
  const b = s.open()
  const m = s.mergeRows(rows, b)
  b.close()
  return m
}
const seed = (qc: QueryClient, row: Conversation) => {
  mergeRead(qc, [{ ...row }])
  const page = { items: [row], nextCursor: 'c1' }
  qc.setQueryData(AUDIT_KEY, {
    pageParams: [null],
    pages: [{ items: [row], nextCursor: null, runningTotal: 0, total: 1 }],
  })
  qc.setQueryData(SIDEBAR_KEY, { collections: [], ungrouped: page, ungroupedCount: 2 })
  qc.setQueryData(MORE_KEY, { pageParams: [null], pages: [page] })
  qc.setQueryData(PROGRESS_KEY, {})
}
const inv = (qc: QueryClient, key: readonly unknown[]) =>
  qc.getQueryState(key)?.isInvalidated ?? false
const frame = (type: string, id: string, payload?: unknown, owner?: string) => ({
  ...sessionEnvelope(id, owner),
  ...(payload !== undefined ? { payload } : {}),
  session_id: id,
  type,
})
const actFrame = (id: string, payload: Record<string, unknown>, owner?: string) =>
  frame('event.session.work_changed', id, { pending_interaction: 'none', ...payload }, owner)
const genFrame = (id: string, kind: 'video' | 'image', status = 'submitted', owner?: string) =>
  frame('event.generation.changed', id, { id: 'j1', kind, operation: 'generate', status }, owner)
const mount = async (withAudit = false) => {
  loginAs(mockAuthUser)
  const r = await renderWithProviders(<Harness withAudit={withAudit} />)
  await waitFor(() => expect(r.queryClient.getQueryData(USER_QUERY_KEY)).toBeTruthy())
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  return r
}
const settle = (ms = 1500) =>
  act(async () => {
    await Promise.resolve()
    vi.advanceTimersByTime(ms)
  })

afterEach(() => {
  vi.useRealTimers()
  server.events.removeAllListeners()
})

describe('useLiveConversations', () => {
  it('同拍活动帧合并补读、中止旧读且旧响应不覆写，无变化不补读；updated/created/deleted 作用域准确', async () => {
    const row = convRow({
      activity: { busy: false, lastTurnReason: null, pendingInteraction: 'none' },
      lastRunId: 'r1',
    })
    const [reads, aborted, gates] = [[] as string[], [] as boolean[], [] as (() => void)[]]
    server.use(
      http.get(`*/api/conversations/${row.id}`, async ({ request }) => {
        reads.push(row.id)
        const snap = { ...row, activity: { ...row.activity } }
        await new Promise<void>((r) => gates.push(r))
        aborted.push(request.signal.aborted)
        return HttpResponse.json({ conversation: snap })
      }),
    )
    const { queryClient: qc, socket } = await mount()
    seed(qc, row)

    row.lastRunId = 'r2'
    socket.deliver(actFrame(row.id, { busy: true }))
    socket.deliver(actFrame(row.id, { busy: false, last_turn_reason: 'failed' }))
    await settle(0)
    await vi.waitFor(() => expect(reads).toEqual([row.id]))

    row.lastRunId = 'r3'
    row.activity = { ...row.activity, busy: true }
    socket.deliver(actFrame(row.id, { busy: true }))
    await settle(0)
    await vi.waitFor(() => expect(gates).toHaveLength(2))
    gates[1]?.()
    await vi.waitFor(() => expect(conversationRowsOf(qc).get(row.id)?.lastRunId).toBe('r3'))
    gates[0]?.()
    await vi.waitFor(() => expect(aborted).toEqual([false, true]))
    expect(conversationRowsOf(qc).get(row.id)?.lastRunId).toBe('r3')

    const openKey = conversationsQueryKeys.sidebar('open')
    qc.setQueryData(openKey, {
      collections: [],
      ungrouped: { items: [row], nextCursor: null },
      ungroupedCount: 1,
    })
    socket.deliver(actFrame(row.id, { busy: true }))
    await settle()
    expect(reads).toHaveLength(2)
    expect(inv(qc, openKey)).toBe(false)

    const rows = conversationRowsOf(qc)
    const book = rows.open()
    const stale = { ...row }
    Object.assign(row, { completedAt: null, lastRunId: 'r9' })
    socket.deliver(frame('event.session.updated', row.id, { ...row }))
    await settle()
    rows.mergeRows([stale], book)
    book.close()
    expect(rows.get(row.id)).toMatchObject({ completedAt: null, lastRunId: 'r9' })

    const theirs = convRow({ ownerUserId: OTHER })
    socket.deliver(frame('event.session.created', theirs.id, { ...theirs }, OTHER))
    await settle()
    expect([inv(qc, AUDIT_KEY), inv(qc, SIDEBAR_KEY), inv(qc, MORE_KEY)]).toEqual([
      true,
      false,
      false,
    ])

    socket.deliver(frame('event.session.deleted', row.id))
    await settle()
    expect([rows.isDeleted(row.id), inv(qc, SIDEBAR_KEY)]).toEqual([true, true])
    expect(mergeRead(qc, [{ ...row }])).toEqual([])
  })

  it('失效边界与时间窗节流：无效帧不乱刷，一阵视频/活动帧各只重拉一次且视频帧不补读行', async () => {
    const listed = convRow({
      activity: { busy: true, lastTurnReason: null, pendingInteraction: 'none' },
    })
    const rowReads: string[] = []
    server.events.on('request:start', ({ request }) => {
      const p = new URL(request.url).pathname
      if (request.method === 'GET' && /^\/api\/conversations\/[0-9a-f-]{36}$/.test(p))
        rowReads.push(p)
    })
    const v1 = await mount()
    seed(v1.queryClient, listed)
    v1.socket.deliver({
      ...sessionEnvelope(listed.id),
      payload: { id: 'j', kind: 'video', operation: 'enhance', status: 'submitted' },
      type: 'event.generation.changed',
    })
    v1.socket.deliver(genFrame(listed.id, 'image'))
    listed.activity = { ...listed.activity, pendingInteraction: 'approval' }
    v1.socket.deliver(actFrame(listed.id, { busy: true, pending_interaction: 'approval' }))
    await settle()
    expect([inv(v1.queryClient, PROGRESS_KEY), inv(v1.queryClient, AUDIT_KEY)]).toEqual([
      false,
      false,
    ])
    v1.socket.deliver(actFrame(listed.id, { busy: false, last_turn_reason: 'completed' }))
    await settle()
    expect(inv(v1.queryClient, AUDIT_KEY)).toBe(true)
    v1.unmount()
    vi.useRealTimers()

    rowReads.length = 0
    let [auditReads, progressReads] = [0, 0]
    server.use(
      http.get('*/api/conversations/audit', () => {
        auditReads += 1
        return HttpResponse.json({ items: [], nextCursor: null, runningTotal: 0, total: 0 })
      }),
      http.get('*/api/conversations/video-progress', () => {
        progressReads += 1
        return HttpResponse.json({ conversations: {} })
      }),
    )
    const { socket } = await mount(true)
    await vi.waitFor(() => expect([auditReads, progressReads]).toEqual([1, 1]))
    for (let i = 0; i < 5; i += 1) {
      socket.deliver(genFrame(convRow().id, 'video', 'submitted', i % 2 === 0 ? undefined : OTHER))
    }
    await settle()
    await vi.waitFor(() => expect(progressReads).toBe(2))
    await settle()
    expect([progressReads, rowReads.length]).toEqual([2, 0])

    for (let i = 0; i < 5; i += 1) socket.deliver(actFrame(convRow().id, { busy: true }))
    await settle()
    await vi.waitFor(() => expect(auditReads).toBe(2))
    await settle()
    expect(auditReads).toBe(2)
  })
})
