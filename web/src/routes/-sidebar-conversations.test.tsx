import { act, cleanup, render as renderDom, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useLiveConversations } from '@/features/conversations'
import { Toaster, toast } from '@/shared/ui/toast'
import { stubIntersectionObserver } from '@/testing/intersection-observer'
import { mockConversations } from '@/testing/mocks/conversations'
import {
  addMockCollection,
  addMockConversation,
  addMockTask,
  loginAs,
  mockAuthUser,
  mockCollections,
} from '@/testing/mocks/handlers'
import { server } from '@/testing/mocks/server'
import { renderWithProviders } from '@/testing/render'
import { stubSidebarViewport } from '@/testing/scroll-viewport'
import { SERVER_HELLO, sessionEnvelope } from '@/testing/ws'
import { SidebarConversations } from './-sidebar-conversations'

beforeEach(stubSidebarViewport)
afterEach(() => {
  vi.useRealTimers()
  toast.dismiss()
  vi.unstubAllGlobals()
  window.localStorage.clear()
})

function LiveFrames() {
  useLiveConversations()
  return null
}
type User = ReturnType<typeof userEvent.setup>
const btn = (name: string | RegExp) => screen.getByRole('button', { name })
const fbtn = (name: string | RegExp) => screen.findByRole('button', { name })
const flnk = (name: string | RegExp) => screen.findByRole('link', { name })
const qlnk = (name: string | RegExp) => screen.queryByRole('link', { name })
const mitem = (name: string) => screen.findByRole('menuitem', { name })
const failJson = (detail: string, status = 503) => HttpResponse.json({ detail }, { status })
const frame = (id: string, type: string, payload?: unknown) => ({
  ...sessionEnvelope(id),
  ...(payload === undefined ? {} : { payload }),
  session_id: id,
  type,
})
const seed = (count: number, collectionId: string | null = null) =>
  Array.from({ length: count }, (_, i) => {
    const c = addMockConversation(`第${i}段`, new Date(Date.UTC(2026, 7, 29, 0, i)).toISOString())
    c.collectionId = collectionId
    return c
  })
const renderList = async (initialPath = '/', permissions = mockAuthUser.permissions) => {
  loginAs(mockAuthUser, { permissions })
  return {
    ...(await renderWithProviders(
      <>
        <LiveFrames />
        <SidebarConversations onStartInCollection={vi.fn()} />
      </>,
      { initialPath },
    )),
    user: userEvent.setup({ delay: null }),
  }
}
const countReads = (pathname: string) => {
  const reads = { count: 0 }
  server.events.on('request:start', ({ request }) => {
    if (request.method === 'GET' && new URL(request.url).pathname === pathname) reads.count += 1
  })
  return reads
}
const pickFilter = async (user: User, option: string) => {
  const f = await screen.findByRole('radiogroup', { name: '任务筛选' })
  await user.click(within(f).getByRole('radio', { name: new RegExp(`^${option}`) }))
}
const workFrame = (id: string, busy: boolean, lastTurnReason?: 'completed') => {
  const row = mockConversations.find((one) => one.id === id)
  if (row) {
    row.activity = {
      ...row.activity,
      busy,
      lastTurnReason: lastTurnReason ?? row.activity.lastTurnReason,
    }
    if (busy) row.completedAt = null
  }
  return frame(id, 'event.session.work_changed', {
    busy,
    last_turn_reason: lastTurnReason,
    pending_interaction: 'none',
  })
}
const startRename = async (user: User, title: string) => {
  await user.click(await fbtn(`${title} 的更多操作`))
  await user.click(await mitem('重命名'))
  return screen.findByRole('textbox', { name: `重命名 ${title}` })
}
const deferred = <T,>() => {
  let resolve: (value: T) => void = () => {}
  const promise = new Promise<T>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

describe('SidebarConversations 列表、筛选与权限', () => {
  it('加载/503重试/403/无权限均不误报空列表；只读用户可打开对话但隐藏变更入口', async () => {
    const pending = deferred<Response>()
    let n = 0
    const emptyResp = HttpResponse.json({
      collections: [],
      ungrouped: { items: [], nextCursor: null },
      ungroupedCount: 0,
    })
    server.use(
      http.get('*/api/conversations', () => {
        n += 1
        if (n === 1) return pending.promise
        return n === 2 ? failJson('权限已变更', 403) : emptyResp
      }),
    )
    const { unmount, user } = await renderList()
    expect(await screen.findByText('正在加载任务…')).toBeVisible()
    expect(screen.queryByText('暂无任务')).toBeNull()
    pending.resolve(failJson('对话服务暂不可用'))
    expect(await screen.findByRole('alert')).toHaveTextContent('对话服务暂不可用')

    await user.click(btn('重新加载任务'))
    expect(await screen.findByRole('alert')).toHaveTextContent('当前账号没有查看任务权限')
    await user.click(btn('重新加载任务'))
    expect(await screen.findByText('暂无任务')).toBeVisible()
    unmount()

    const reads = countReads('/api/conversations')
    const denied = await renderList('/', ['tasks:read'])
    expect(await screen.findByText('当前账号没有查看任务权限')).toBeVisible()
    expect(reads.count).toBe(0)
    denied.unmount()

    const col = addMockCollection('只读合集')
    const conv = addMockConversation('可阅读的对话')
    server.resetHandlers()
    const ro = await renderList('/', ['agent:read', 'collections:read'])
    await ro.user.click(await flnk(conv.title))
    expect(ro.router.state.location.pathname).toBe(`/c/${conv.id}`)
    expect(screen.queryByRole('button', { name: `${conv.title} 的更多操作` })).toBeNull()
    expect(screen.queryByRole('button', { name: `${col.name} 的操作` })).toBeNull()
    expect(screen.queryByRole('button', { name: '新建合集' })).toBeNull()
  })

  it('筛选接线服务端（换档保焦点、取消完成离档）；归属权限/重试与删除确认/失败保留', async () => {
    const busy = addMockConversation('正在跑', '2026-08-29T00:00:00Z')
    busy.activity = { ...busy.activity, busy: true }
    const done = addMockConversation('收尾了', '2026-08-29T00:02:00Z')
    done.completedAt = '2026-08-29T01:00:00Z'
    const held = deferred<void>()
    server.use(
      http.get('*/api/conversations', async ({ request }) => {
        if (new URL(request.url).searchParams.get('state') === 'running') await held.promise
        return undefined
      }),
    )
    const first = await renderList()
    expect(await flnk('收尾了')).toBeVisible()
    const filter = screen.getByRole('radiogroup', { name: '任务筛选' })
    await first.user.click(within(filter).getByRole('radio', { name: '全部' }))
    await first.user.keyboard('{ArrowRight}')
    await first.user.keyboard(' ')
    expect(within(filter).getByRole('radio', { name: /^运行中/ })).toHaveFocus()
    expect(await screen.findByText('正在加载任务…')).toBeVisible()
    held.resolve()
    expect(await flnk('正在跑')).toBeVisible()
    await pickFilter(first.user, '已完成')
    await first.user.click(await fbtn('收尾了 的更多操作'))
    await first.user.click(await mitem('取消完成'))
    await waitFor(() => expect(qlnk('收尾了')).toBeNull())
    first.unmount()

    const col = addMockCollection('现有关联')
    const task = addMockTask('现有需求单')
    done.collectionId = col.id
    done.taskId = task.id
    const cand: string[] = []
    server.events.on('request:start', ({ request }) => {
      const p = new URL(request.url).pathname
      if (p === '/api/collections' || p === '/api/tasks') cand.push(p)
    })
    const lim = await renderList('/', ['agent:read', 'agent:run'])
    await lim.user.click(await fbtn('现有关联 (1)'))
    await lim.user.click(btn('收尾了 的更多操作'))
    await lim.user.click(await mitem('移到合集…'))
    const limDlg = await screen.findByRole('dialog', { name: '任务归属' })
    expect(within(limDlg).getByRole('combobox', { name: '合集' })).toBeDisabled()
    expect(within(limDlg).getByRole('combobox', { name: '需求单' })).toBeDisabled()
    expect(cand).toEqual([])
    lim.unmount()
    window.localStorage.clear()

    const c2 = addMockConversation('待操作任务')
    let failCol = true
    server.use(
      http.get('*/api/collections', () =>
        failCol ? failJson('失败') : HttpResponse.json({ items: [col] }),
      ),
      http.delete('*/api/conversations/:id', () => failJson('删失败'), { once: true }),
    )
    renderDom(<Toaster />)
    const topo = countReads('/api/conversations')
    const { user } = await renderList()
    await user.click(await fbtn('待操作任务 的更多操作'))
    await user.click(await mitem('移到合集…'))
    const dlg = await screen.findByRole('dialog', { name: '任务归属' })
    await within(dlg).findByText('读取合集失败，请重试')
    failCol = false
    await user.click(within(dlg).getByRole('button', { name: '重新加载合集' }))
    await waitFor(() => expect(within(dlg).getByRole('combobox', { name: '合集' })).toBeEnabled())
    await user.selectOptions(within(dlg).getByRole('combobox', { name: '合集' }), col.id)
    await user.selectOptions(within(dlg).getByRole('combobox', { name: '需求单' }), task.id)
    const b0 = topo.count
    await user.click(within(dlg).getByRole('button', { name: '保存' }))
    await waitFor(() => expect(c2.collectionId).toBe(col.id))
    expect(c2.taskId).toBe(task.id)
    expect(topo.count - b0).toBe(1)

    await user.click(await fbtn('现有关联 (2)'))
    await user.click(await fbtn('待操作任务 的更多操作'))
    await user.click(await mitem('删除'))
    const delDlg = await screen.findByRole('dialog', { name: '删除该任务？' })
    await user.click(within(delDlg).getByRole('button', { name: '删除' }))
    expect(await screen.findByText(/删失败/)).toBeVisible()
    await user.click(within(delDlg).getByRole('button', { name: '删除' }))
    await waitFor(() => expect(qlnk('待操作任务')).toBeNull())
  })
})

describe('SidebarConversations 原位编辑、分页与实时同步', () => {
  it('对话改名（全选/取消/空值不提交/回车/失焦/503重试）与合集原位新建/删除不删对话', async () => {
    const conv = addMockConversation('春季鞋款分镜')
    const patches: unknown[] = []
    server.events.on('request:start', async ({ request }) => {
      if (request.method === 'PATCH' && request.url.includes(`/conversations/${conv.id}`))
        patches.push(await request.clone().json())
    })
    server.use(
      http.patch('*/api/conversations/:id', () => failJson('改名失败'), { once: true }),
      http.post('*/api/collections', () => failJson('新建失败'), { once: true }),
    )
    const { user } = await renderList()
    let input = await startRename(user, '春季鞋款分镜')
    expect((input as HTMLInputElement).selectionEnd).toBe(6)
    await user.keyboard('秋季短靴{Escape}')
    expect(await flnk('春季鞋款分镜')).toHaveFocus()
    await startRename(user, '春季鞋款分镜')
    await user.keyboard('{Backspace}{Enter}')
    expect(patches).toEqual([])
    input = await startRename(user, '春季鞋款分镜')
    await user.keyboard('  夏季凉鞋分镜 {Enter}')
    await waitFor(() => expect(input).toBeInvalid())
    await user.keyboard('{Enter}')
    expect(await flnk('夏季凉鞋分镜')).toHaveFocus()
    await startRename(user, '夏季凉鞋分镜')
    await user.keyboard('秋季短靴')
    await user.click(screen.getByRole('heading', { name: '任务' }))
    expect(await flnk('秋季短靴')).toBeVisible()

    await user.click(btn('新建合集'))
    await user.keyboard('秋季{Escape}')
    expect(btn('新建合集')).toHaveFocus()
    await user.click(btn('新建合集'))
    await user.keyboard('春季童鞋{Enter}')
    await waitFor(() => expect(screen.getByRole('textbox', { name: '新合集名称' })).toBeInvalid())
    await user.keyboard('{Enter}')
    expect(await fbtn('春季童鞋 (0)')).toHaveFocus()
    if (mockCollections[0]) conv.collectionId = mockCollections[0].id
    await user.click(btn('春季童鞋 的操作'))
    await user.click(await mitem('删除'))
    await user.click(
      within(await screen.findByRole('dialog', { name: '删除合集' })).getByRole('button', {
        name: '删除',
      }),
    )
    await waitFor(() => expect(mockCollections).toHaveLength(0))
    expect(await flnk('秋季短靴')).toBeVisible()
  })

  it('分页（滚动接页/失败重试去重/合集跨刷新保展开/折叠期新建展开重拉）', async () => {
    const col = addMockCollection('合集0')
    const colRows = seed(11, col.id)
    seed(21)
    let fail = true
    server.use(
      http.get(`*/api/conversations/by-collection/${col.id}`, () =>
        fail
          ? failJson('下一页暂不可用')
          : HttpResponse.json({ items: colRows.slice(0, 2).reverse(), nextCursor: null }),
      ),
    )
    const viewport = stubIntersectionObserver()
    const { user } = await renderList()

    expect(await screen.findAllByRole('link', { name: /^第\d+段$/ })).toHaveLength(20)
    await viewport.scroll(true)
    await waitFor(() => expect(screen.getAllByRole('link', { name: /^第\d+段$/ })).toHaveLength(21))
    expect(screen.getAllByRole('group', { name: '更早' })).toHaveLength(1)

    await user.click(btn('合集0 (11)'))
    expect(await screen.findByRole('alert')).toHaveTextContent('下一页暂不可用')
    fail = false
    await user.click(btn(/^重新加载.*更多任务$/))
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
    expect(screen.getAllByRole('link', { name: '第1段' })).toHaveLength(2)

    cleanup()
    server.resetHandlers()
    const rel = await renderList()
    expect(await fbtn('合集0 (11)')).toHaveAttribute('aria-expanded', 'true')
    await rel.user.click(btn('合集0 (11)'))
    const added = addMockConversation('合集里新建的')
    added.collectionId = col.id
    rel.socket.deliver(frame(added.id, 'event.session.created', { ...added }))
    await rel.user.click(await fbtn('合集0 (12)'))
    expect(await flnk('合集里新建的')).toBeVisible()
  })

  it('实时列表同步：改名、异端增删、忽略他人事件、保页原位重拉/移入合集/重连/运行中离档', async () => {
    const col = addMockCollection('夏季亚麻系列')
    const rows = seed(25)
    for (const r of rows) r.activity = { ...r.activity, busy: true }
    const [tail, target] = rows
    if (!tail || !target) throw new Error('missing rows')
    const theirs = addMockConversation('别人的', undefined, '0199aaaa-bbbb-7ccc-8ddd-eeeeffff0009')
    stubIntersectionObserver({ inRange: true })
    const { socket, user } = await renderList()
    await waitFor(() => expect(screen.getAllByRole('link', { name: /^第\d+段$/ })).toHaveLength(25))

    const listReads = countReads('/api/conversations/ungrouped')
    const topoReads = countReads('/api/conversations')

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const advance = (ms = 1300) =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(ms)
      })

    tail.completedAt = new Date().toISOString()
    socket.deliver(frame(tail.id, 'event.session.updated', { ...tail }))
    await vi.waitFor(() => expect(screen.getByLabelText('已完成')).toBeVisible())
    socket.deliver(workFrame(theirs.id, false, 'completed'))
    expect([listReads.count, topoReads.count]).toEqual([0, 0])

    socket.deliver(frame(tail.id, 'session.meta.updated', { title: '夜景延时' }))
    await vi.waitFor(() => expect(screen.getByRole('link', { name: '夜景延时' })).toBeVisible())

    const created = addMockConversation('别处新建')
    socket.deliver(frame(created.id, 'event.session.created', { ...created }))
    await vi.waitFor(() => expect(screen.getByRole('link', { name: '别处新建' })).toBeVisible())
    expect(listReads.count).toBe(2)

    created.deletedAt = new Date().toISOString()
    socket.deliver(frame(created.id, 'event.session.deleted'))
    await advance()
    await vi.waitFor(() => expect(qlnk('别处新建')).toBeNull())

    tail.collectionId = col.id
    socket.deliver(frame(tail.id, 'event.session.updated', { ...tail }))
    await advance()
    await vi.waitFor(() => expect(qlnk('夜景延时')).toBeNull())
    await vi.waitFor(() => expect(btn('夏季亚麻系列 (1)')).toBeVisible())

    const b0 = listReads.count
    const h0 = socket.onmessage
    socket.onclose?.()
    await advance()
    expect(typeof socket.onmessage === 'function' && socket.onmessage !== h0).toBe(true)
    socket.deliver(SERVER_HELLO)
    await advance()
    await vi.waitFor(() => expect(listReads.count).toBe(b0 + 2))
    vi.useRealTimers()

    await pickFilter(user, '运行中')
    await waitFor(() => expect(screen.getByRole('link', { name: target.title })).toBeVisible())
    socket.deliver(workFrame(target.id, false, 'completed'))
    await waitFor(() => expect(qlnk(target.title)).toBeNull())
  })
})
