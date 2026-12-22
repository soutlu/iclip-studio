import { describe, expect, it, vi } from 'vitest'
import type { SessionRow } from '@/shared/conversation/session-updates'
import { ConversationRowStore } from './conversation-rows'

const ID = '0199aaaa-bbbb-7ccc-8ddd-eeeeffff0001'
const row = (overrides: Partial<SessionRow> = {}): SessionRow => ({
  activity: { busy: false, lastTurnReason: null, pendingInteraction: 'none' },
  agentId: 'storyboard',
  collectionId: null,
  completedAt: null,
  createdAt: '2026-10-01T00:00:00Z',
  deletedAt: null,
  forkTurn: null,
  forkedFrom: null,
  id: ID,
  lastRunId: null,
  ownerUserId: '0199aaaa-bbbb-7ccc-8ddd-eeeeffff0002',
  taskId: null,
  title: '原名',
  updatedAt: '2026-10-01T00:00:00Z',
  ...overrides,
})
const busy = { busy: true, lastTurnReason: null, pendingInteraction: 'none' } as const
const idle = { busy: false, lastTurnReason: 'completed', pendingInteraction: 'none' } as const

const openRead = (store: ConversationRowStore) => {
  const book = store.open()
  return <T extends SessionRow>(rows: T[]) => {
    const merged = store.mergeRows(rows, book)
    book.close()
    return merged
  }
}
const read = <T extends SessionRow>(store: ConversationRowStore, rows: T[]) => openRead(store)(rows)

describe('ConversationRowStore', () => {
  it('在途记录本按开本时机重放并互不干扰，无在途丢弃游离帧；track 正确开合并透传异常', async () => {
    const store = new ConversationRowStore()
    store.applyTitle(ID, '游离名')
    expect(store.get(ID)).toBeUndefined()

    const s1 = openRead(store)
    store.applyTitle(ID, '甲')
    const s2 = openRead(store)
    store.applyActivity(ID, busy)
    s1([row({ title: '旧库名', updatedAt: '2026-10-01T00:05:00Z' })])
    expect(store.get(ID)).toMatchObject({
      activity: busy,
      title: '甲',
      updatedAt: '2026-10-01T00:05:00Z',
    })
    store.applyTitle(ID, '乙')
    s2([row({ title: '甲' })])
    expect(store.get(ID)).toMatchObject({ activity: busy, title: '乙' })

    read(store, [row({ activity: { ...idle }, title: '最新库名' })])
    expect(store.get(ID)).toMatchObject({ activity: idle, title: '最新库名' })

    const merge = vi.fn()
    await expect(store.track(() => Promise.reject(new Error('失败')), merge)).rejects.toThrow(
      '失败',
    )
    await expect(
      store.track(() => Promise.reject(new DOMException('中止', 'AbortError')), merge),
    ).rejects.toThrow('中止')
    expect(merge).not.toHaveBeenCalled()

    let respond: (rows: SessionRow[]) => void = () => {}
    const reading = store.track(
      () =>
        new Promise<SessionRow[]>((r) => {
          respond = r
        }),
      (rows, book) => ({ book, merged: store.mergeRows(rows, book) }),
    )
    store.applyTitle(ID, '在途名')
    respond([row()])
    const { book, merged } = await reading
    expect([merged[0]?.title, book.closed]).toEqual(['在途名', true])
  })

  it('applyRow 保留活动、开跑清 completedAt、墓碑屏蔽活行但保留墓碑行；引用稳定与 batch 通知', () => {
    const store = new ConversationRowStore()
    store.applyRow(row({ activity: { ...busy }, title: '新建' }))
    store.applyActivity(ID, idle)
    store.applyRow(
      row({ activity: { ...busy }, collectionId: 'c1', completedAt: '2026-10-01T01:00:00Z' }),
    )
    expect(store.get(ID)).toMatchObject({ activity: idle, collectionId: 'c1' })

    const settle = openRead(store)
    store.applyActivity(ID, busy)
    store.applyRow(row({ activity: { ...idle }, collectionId: 'c2' }))
    settle([
      row({ activity: { ...idle }, collectionId: null, completedAt: '2026-10-01T01:00:00Z' }),
    ])
    expect(store.get(ID)).toMatchObject({ collectionId: 'c2', completedAt: null })

    const audit = { ...row(), latestMasterUrl: 'https://cdn.example/a.mp4' }
    const [first] = read(store, [audit])
    const listener = vi.fn()
    store.subscribe(listener)
    expect(read(store, [row()])[0]).toBe(store.get(ID))
    const input = [row()]
    expect(store.resolveAll(input, false)).toBe(store.resolveAll(input, false))
    store.batch(() => {
      store.applyTitle(ID, '改名')
      store.applyActivity(ID, busy)
    })
    expect(listener).toHaveBeenCalledTimes(1)
    expect(first?.latestMasterUrl).toBe('https://cdn.example/a.mp4')
    expect(store.get(ID)).not.toHaveProperty('latestMasterUrl')
    expect(store.resolve(audit)).toMatchObject({
      latestMasterUrl: 'https://cdn.example/a.mp4',
      title: '改名',
    })

    const live = row()
    const settleDel = openRead(store)
    store.applyRow(row({ title: '删前改名' }))
    store.applyDeleted(ID)
    expect(read(store, [live])).toEqual([])
    expect(store.resolve(live)).toBeNull()
    expect(store.resolveAll([live], true)).toEqual([live])
    settleDel([row({ deletedAt: '2026-10-01T02:00:00Z' })])
    expect(store.get(ID)?.deletedAt).toBe('2026-10-01T02:00:00Z')
  })
})
