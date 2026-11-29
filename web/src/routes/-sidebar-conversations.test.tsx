import { cleanup, render as renderDom, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  addMockCollection,
  addMockConversation,
  addMockTask,
  loginAs,
  mockAuthUser,
  mockCollections,
} from '@/testing/mocks/handlers'
import { useLiveConversations } from '@/features/conversations'
import { server } from '@/testing/mocks/server'
import { renderWithProviders } from '@/testing/render'
import { Toaster } from '@/shared/ui/toast'
import { SidebarConversations } from './-sidebar-conversations'
import { type mockConversations } from '@/testing/mocks/conversations'
import { stubIntersectionObserver } from '@/testing/intersection-observer'
import { sessionEnvelope } from '@/testing/ws'
import { stubSidebarViewport } from '@/testing/scroll-viewport'

beforeEach(stubSidebarViewport)

afterEach(() => {
  vi.unstubAllGlobals()
})

function LiveFrames() {
  useLiveConversations()
  return null
}

const seedConversations = (count: number, collectionId: string | null = null) =>
  Array.from({ length: count }, (_, index) => {
    const conversation = addMockConversation(
      `第${index}段`,
      new Date(Date.UTC(2026, 7, 29, 0, index)).toISOString(),
    )
    conversation.collectionId = collectionId
    return conversation
  })

const render = async (initialPath = '/', permissions = mockAuthUser.permissions) => {
  loginAs(mockAuthUser, { permissions })
  const user = userEvent.setup()
  const onStartInCollection = vi.fn()
  const { router, socket } = await renderWithProviders(
    <>
      <LiveFrames />
      <SidebarConversations onStartInCollection={onStartInCollection} />
    </>,
    { initialPath },
  )
  return { onStartInCollection, router, socket, user }
}

const countReads = (pathname: string) => {
  const reads = { count: 0 }
  server.events.on('request:start', ({ request }) => {
    if (request.method === 'GET' && new URL(request.url).pathname === pathname) reads.count += 1
  })
  return reads
}

const pickFilter = async (user: ReturnType<typeof userEvent.setup>, option: string) => {
  const filter = await screen.findByRole('radiogroup', { name: '任务筛选' })
  await user.click(within(filter).getByRole('radio', { name: new RegExp(`^${option}`) }))
}

const markBusy = (conversation: (typeof mockConversations)[number]) => {
  conversation.activity = { ...conversation.activity, busy: true }
}

describe('SidebarConversations', () => {
  it('首次请求期间显示加载，失败后显示错误并可重试，不误报空列表', async () => {
    let finishRequest: ((response: Response) => void) | undefined
    const firstResponse = new Promise<Response>((resolve) => {
      finishRequest = resolve
    })
    let attempts = 0
    server.use(
      http.get('*/api/conversations', () => {
        attempts += 1
        return attempts === 1
          ? firstResponse
          : HttpResponse.json({
              collections: [],
              ungroupedCount: 0,
              ungrouped: { items: [], nextCursor: null },
            })
      }),
    )
    const { user } = await render()
    expect(await screen.findByText('正在加载任务…')).toBeVisible()
    expect(screen.queryByText('暂无任务')).not.toBeInTheDocument()
    finishRequest?.(HttpResponse.json({ detail: '对话服务暂不可用' }, { status: 503 }))

    expect(await screen.findByRole('alert')).toHaveTextContent('对话服务暂不可用')
    expect(screen.queryByText('暂无任务')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '重新加载任务' }))

    expect(await screen.findByText('暂无任务')).toBeVisible()
    expect(screen.getByText('暂无合集')).toBeVisible()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('缺少 agent:read 时明确提示无权限，不查询侧栏或误报空列表', async () => {
    const listed: string[] = []
    server.events.on('request:start', ({ request }) => {
      if (new URL(request.url).pathname === '/api/conversations') listed.push(request.url)
    })
    await render('/', ['tasks:read'])

    expect(await screen.findByText('当前账号没有查看任务权限')).toBeVisible()
    expect(listed).toEqual([])
    expect(screen.queryByText('暂无任务')).not.toBeInTheDocument()
  })

  it('只读用户能打开对话，但没有重命名、归属、删除和合集管理入口', async () => {
    const collection = addMockCollection('只读合集')
    const conversation = addMockConversation('可阅读的对话')
    const { router, user } = await render('/', ['agent:read', 'collections:read'])

    await user.click(await screen.findByRole('link', { name: conversation.title }))
    expect(router.state.location.pathname).toBe(`/c/${conversation.id}`)
    expect(
      screen.queryByRole('button', { name: `${conversation.title} 的更多操作` }),
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: `${collection.name} 的操作` }),
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: `在「${collection.name}」里新建任务` }),
    ).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '新建合集' })).not.toBeInTheDocument()
  })

  it('服务端拒绝读取时显示权限错误，不把拒绝解释为空列表', async () => {
    server.use(
      http.get('*/api/conversations', () =>
        HttpResponse.json({ detail: '权限已变更' }, { status: 403 }),
      ),
    )
    await render()

    expect(await screen.findByRole('alert')).toHaveTextContent('当前账号没有查看任务权限')
    expect(screen.queryByRole('heading', { name: '任务' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '重新加载任务' })).toBeEnabled()
  })

  it('没有候选读取权限时保留现有关联，禁止误改且不请求候选接口', async () => {
    const collection = addMockCollection('现有关联')
    const task = addMockTask('现有需求单')
    const conversation = addMockConversation('保持归属')
    conversation.collectionId = collection.id
    conversation.taskId = task.id
    const candidateRequests: string[] = []
    server.events.on('request:start', ({ request }) => {
      const path = new URL(request.url).pathname
      if (path === '/api/collections' || path === '/api/tasks') candidateRequests.push(path)
    })
    const { user } = await render('/', ['agent:read', 'agent:run'])
    await user.click(await screen.findByRole('button', { name: '现有关联 (1)' }))
    await user.click(screen.getByRole('button', { name: '保持归属 的更多操作' }))
    await user.click(await screen.findByRole('menuitem', { name: '移到合集…' }))
    const dialog = await screen.findByRole('dialog', { name: '任务归属' })

    const collectionSelect = within(dialog).getByRole('combobox', { name: '合集' })
    const taskSelect = within(dialog).getByRole('combobox', { name: '需求单' })
    expect(collectionSelect).toBeDisabled()
    expect(collectionSelect).toHaveValue(collection.id)
    expect(taskSelect).toBeDisabled()
    expect(taskSelect).toHaveValue(task.id)
    expect(within(dialog).getByRole('button', { name: '保存' })).toBeDisabled()
    expect(candidateRequests).toEqual([])
  })

  it('候选读取失败时只禁用失败字段，重新加载成功后允许选择', async () => {
    const collection = addMockCollection('可选合集')
    addMockConversation('等待候选')
    let failed = true
    server.use(
      http.get('*/api/collections', () =>
        failed
          ? HttpResponse.json({ detail: '合集暂不可用' }, { status: 503 })
          : HttpResponse.json({ items: [collection] }),
      ),
    )
    const { user } = await render()
    await user.click(await screen.findByRole('button', { name: '等待候选 的更多操作' }))
    await user.click(await screen.findByRole('menuitem', { name: '移到合集…' }))
    const dialog = await screen.findByRole('dialog', { name: '任务归属' })
    await within(dialog).findByText('读取合集失败，请重试')
    expect(within(dialog).getByRole('combobox', { name: '合集' })).toBeDisabled()
    await waitFor(() =>
      expect(within(dialog).getByRole('combobox', { name: '需求单' })).toBeEnabled(),
    )

    failed = false
    await user.click(within(dialog).getByRole('button', { name: '重新加载合集' }))

    await waitFor(() =>
      expect(within(dialog).getByRole('combobox', { name: '合集' })).toBeEnabled(),
    )
    await user.selectOptions(within(dialog).getByRole('combobox', { name: '合集' }), collection.id)
    expect(within(dialog).getByRole('button', { name: '保存' })).toBeEnabled()
  })

  it('筛选接线到服务端：运行中只列此刻在跑的，已完成按属主标记', async () => {
    markBusy(addMockConversation('正在跑', new Date(Date.UTC(2026, 7, 29, 0, 0)).toISOString()))
    addMockConversation('还在弄', new Date(Date.UTC(2026, 7, 29, 0, 1)).toISOString())
    const finished = addMockConversation(
      '收尾了',
      new Date(Date.UTC(2026, 7, 29, 0, 2)).toISOString(),
    )
    finished.completedAt = new Date(Date.UTC(2026, 7, 29, 1, 0)).toISOString()
    const listed: string[] = []
    server.events.on('request:start', ({ request }) => {
      if (request.url.includes('/api/conversations?')) listed.push(request.url)
    })
    const { user } = await render()

    expect(await screen.findByRole('link', { name: '收尾了' })).toBeVisible()
    expect(screen.getAllByRole('link')).toHaveLength(3)

    await pickFilter(user, '运行中')

    await waitFor(() =>
      expect(screen.queryByRole('link', { name: '收尾了' })).not.toBeInTheDocument(),
    )
    expect(screen.getAllByRole('link').map((link) => link.textContent)).toEqual(['正在跑'])
    expect(listed.at(-1)).toContain('state=running')

    await pickFilter(user, '已完成')

    expect(await screen.findByRole('link', { name: '收尾了' })).toBeVisible()
    expect(screen.queryByRole('link', { name: '正在跑' })).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: '还在弄' })).not.toBeInTheDocument()
    expect(listed.at(-1)).toContain('state=done')
  })

  it('换档时拓扑还在读：筛选留在原处、选中项当场切换并留住焦点，加载提示出在它下方；读到后列表出现', async () => {
    const running = addMockConversation('正在跑')
    markBusy(running)
    addMockConversation('闲着的')
    let release: (() => void) | undefined
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    server.use(
      http.get('*/api/conversations', async ({ request }) => {
        if (new URL(request.url).searchParams.get('state') !== 'running') return undefined
        await held
        return undefined
      }),
    )
    const { user } = await render()
    expect(await screen.findByRole('link', { name: '闲着的' })).toBeVisible()
    const filter = screen.getByRole('radiogroup', { name: '任务筛选' })

    await user.click(within(filter).getByRole('radio', { name: '全部' }))
    await user.keyboard('{ArrowRight} ')

    const runningRadio = within(filter).getByRole('radio', { name: /^运行中/ })
    expect(screen.getByRole('radiogroup', { name: '任务筛选' })).toBe(filter)
    expect(runningRadio).toBeChecked()
    expect(runningRadio).toHaveFocus()
    const loading = await screen.findByText('正在加载任务…')
    expect(loading).toHaveAttribute('role', 'status')
    expect(filter.compareDocumentPosition(loading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(screen.queryByRole('link', { name: '闲着的' })).not.toBeInTheDocument()

    release?.()

    expect(await screen.findByRole('link', { name: '正在跑' })).toBeVisible()
    expect(screen.queryByText('正在加载任务…')).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: '闲着的' })).not.toBeInTheDocument()
    expect(runningRadio).toHaveFocus()
  })

  it('行菜单标记完成：角标出现，再点一次取消', async () => {
    addMockConversation('春季鞋款分镜', new Date(Date.UTC(2026, 7, 29, 0, 0)).toISOString())
    const { user } = await render()

    await user.click(await screen.findByRole('button', { name: '春季鞋款分镜 的更多操作' }))
    await user.click(await screen.findByRole('menuitem', { name: '标记完成' }))

    expect(await screen.findByLabelText('已完成')).toBeVisible()

    await user.click(await screen.findByRole('button', { name: '春季鞋款分镜 的更多操作' }))
    await user.click(await screen.findByRole('menuitem', { name: '取消完成' }))

    await waitFor(() => expect(screen.queryByLabelText('已完成')).not.toBeInTheDocument())
  })

  it('行菜单删除先弹确认：取消不发删除请求，确认后才删掉那一行', async () => {
    const conversation = addMockConversation('要删的那段')
    const deletes: string[] = []
    server.events.on('request:start', ({ request }) => {
      if (request.method === 'DELETE') deletes.push(new URL(request.url).pathname)
    })
    const { user } = await render()

    await user.click(await screen.findByRole('button', { name: '要删的那段 的更多操作' }))
    await user.click(await screen.findByRole('menuitem', { name: '删除' }))
    const dialog = await screen.findByRole('dialog', { name: '删除该任务？' })
    expect(within(dialog).getByText('要删的那段')).toBeVisible()
    await user.click(within(dialog).getByRole('button', { name: '取消' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(deletes).toEqual([])
    expect(screen.getByRole('link', { name: '要删的那段' })).toBeVisible()

    await user.click(screen.getByRole('button', { name: '要删的那段 的更多操作' }))
    await user.click(await screen.findByRole('menuitem', { name: '删除' }))
    await user.click(
      within(await screen.findByRole('dialog', { name: '删除该任务？' })).getByRole('button', {
        name: '删除',
      }),
    )

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(screen.queryByRole('link', { name: '要删的那段' })).not.toBeInTheDocument()
    expect(deletes).toEqual([`/api/conversations/${conversation.id}`])
  })

  it('删除失败时弹窗留着并报错，那一行还在', async () => {
    addMockConversation('删不掉的那段')
    server.use(
      http.delete('*/api/conversations/:conversationId', () =>
        HttpResponse.json({ detail: '对话服务暂不可用' }, { status: 503 }),
      ),
    )
    renderDom(<Toaster />)
    const { user } = await render()

    await user.click(await screen.findByRole('button', { name: '删不掉的那段 的更多操作' }))
    await user.click(await screen.findByRole('menuitem', { name: '删除' }))
    const dialog = await screen.findByRole('dialog', { name: '删除该任务？' })
    await user.click(within(dialog).getByRole('button', { name: '删除' }))

    expect(await screen.findByText(/对话服务暂不可用/)).toBeVisible()
    expect(dialog).toBeVisible()

    await user.click(within(dialog).getByRole('button', { name: '取消' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(screen.getByRole('link', { name: '删不掉的那段' })).toBeVisible()
  })

  it('任务区：第一页 20 条，滚到列表末尾自动接上剩下的，接着归进同一个时间分组', async () => {
    seedConversations(21)
    const viewport = stubIntersectionObserver()
    await render()

    expect(await screen.findAllByRole('link', { name: /^第\d+段$/ })).toHaveLength(20)
    expect(screen.queryByRole('button', { name: /更多任务/ })).not.toBeInTheDocument()

    await viewport.scroll(true)

    await waitFor(() => expect(screen.getAllByRole('link', { name: /^第\d+段$/ })).toHaveLength(21))
    expect(screen.getAllByRole('group', { name: '更早' })).toHaveLength(1)
    expect(
      within(screen.getByRole('group', { name: '更早' })).getAllByRole('link', {
        name: /^第\d+段$/,
      }),
    ).toHaveLength(21)
  })

  it('合集收着不读分页；展开就把多页一并读全，换筛选后仍展开，分页按新档位读', async () => {
    const collection = addMockCollection('夏季亚麻系列')
    seedConversations(25, collection.id).forEach(markBusy)
    const pageReads = countReads(`/api/conversations/by-collection/${collection.id}`)
    const pageStates: (string | null)[] = []
    server.events.on('request:start', ({ request }) => {
      const url = new URL(request.url)
      if (url.pathname === `/api/conversations/by-collection/${collection.id}`)
        pageStates.push(url.searchParams.get('state'))
    })
    const { user } = await render()

    const toggle = await screen.findByRole('button', { name: '夏季亚麻系列 (25)' })
    expect(pageReads.count).toBe(0)
    await user.click(toggle)

    await waitFor(() => expect(screen.getAllByRole('link', { name: /^第\d+段$/ })).toHaveLength(25))
    expect(pageReads.count).toBe(2)
    expect(screen.queryByRole('button', { name: /更多任务/ })).not.toBeInTheDocument()

    await pickFilter(user, '运行中')
    expect(await screen.findByRole('button', { name: '夏季亚麻系列 (25)' })).toHaveAttribute(
      'aria-expanded',
      'true',
    )
    await waitFor(() => expect(screen.getAllByRole('link', { name: /^第\d+段$/ })).toHaveLength(25))
    expect(pageStates.at(-1)).toBe('running')

    await pickFilter(user, '全部')
    expect(await screen.findByRole('button', { name: '夏季亚麻系列 (25)' })).toHaveAttribute(
      'aria-expanded',
      'true',
    )
    expect(screen.getAllByRole('link', { name: /^第\d+段$/ })).toHaveLength(25)
  })

  it('合集收着时里面新建了一段：再展开就从头重拉已读的页，新的一段在里面', async () => {
    const collection = addMockCollection('夏季亚麻系列')
    seedConversations(11, collection.id)
    const cursors: (string | null)[] = []
    server.events.on('request:start', ({ request }) => {
      const url = new URL(request.url)
      if (url.pathname === `/api/conversations/by-collection/${collection.id}`) {
        cursors.push(url.searchParams.get('cursor'))
      }
    })
    const { socket, user } = await render()

    await user.click(await screen.findByRole('button', { name: '夏季亚麻系列 (11)' }))
    await waitFor(() => expect(screen.getAllByRole('link', { name: /^第\d+段$/ })).toHaveLength(11))
    expect(cursors).toHaveLength(1)
    await user.click(screen.getByRole('button', { name: '夏季亚麻系列 (11)' }))

    const created = addMockConversation('合集里新建的')
    created.collectionId = collection.id
    socket.deliver({
      ...sessionEnvelope(created.id),
      type: 'event.session.created',
      session_id: created.id,
      payload: { ...created },
    })
    const toggle = await screen.findByRole('button', { name: '夏季亚麻系列 (12)' })
    expect(cursors).toHaveLength(1)
    await user.click(toggle)

    expect(await screen.findByRole('link', { name: '合集里新建的' })).toBeVisible()
    expect(screen.getAllByRole('link', { name: /^第\d+段$/ })).toHaveLength(11)
    expect(cursors.slice(1)).toEqual([null, expect.any(String)])
  })

  it('展开着的合集在收起合集列表、刷新页面之后仍展开', async () => {
    const entries = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => entries.get(key) ?? null,
      setItem: (key: string, value: string) => void entries.set(key, value),
    })
    const collections = Array.from({ length: 4 }, (_, index) => addMockCollection(`合集${index}`))
    const oldest = collections[0]
    if (oldest === undefined) throw new Error('没有合集')
    seedConversations(1, oldest.id)
    const { user } = await render()

    await user.click(await screen.findByRole('button', { name: '全部合集' }))
    await user.click(screen.getByRole('button', { name: '合集0 (1)' }))
    expect(await screen.findByRole('link', { name: '第0段' })).toBeVisible()

    await user.click(screen.getByRole('button', { name: '收起合集' }))
    await user.click(screen.getByRole('button', { name: '全部合集' }))
    expect(screen.getByRole('button', { name: '合集0 (1)' })).toHaveAttribute(
      'aria-expanded',
      'true',
    )
    expect(screen.getByRole('link', { name: '第0段' })).toBeVisible()

    cleanup()
    const reloaded = await render()
    await reloaded.user.click(await screen.findByRole('button', { name: '全部合集' }))
    expect(screen.getByRole('button', { name: '合集0 (1)' })).toHaveAttribute(
      'aria-expanded',
      'true',
    )
    expect(screen.getByRole('link', { name: '第0段' })).toBeVisible()
  })

  it.each(['ungrouped', 'collection'])(
    '%s 分页失败保留已读内容，原位置重试后接上剩余对话',
    async (bucket) => {
      const collection = bucket === 'collection' ? addMockCollection('分页合集') : null
      const count = collection ? 11 : 21
      const rows = seedConversations(count, collection?.id)
      let failed = true
      server.use(
        http.get(
          collection
            ? `*/api/conversations/by-collection/${collection.id}`
            : '*/api/conversations/ungrouped',
          () =>
            failed
              ? HttpResponse.json({ detail: '下一页暂不可用' }, { status: 503 })
              : HttpResponse.json({ items: rows.slice(0, 1), nextCursor: null }),
        ),
      )
      stubIntersectionObserver({ inRange: true })
      const { user } = await render()
      if (collection)
        await user.click(
          await screen.findByRole('button', { name: `${collection.name} (${count})` }),
        )

      expect(await screen.findByRole('alert')).toHaveTextContent('下一页暂不可用')
      expect(screen.getAllByRole('link', { name: /^第\d+段$/ })).toHaveLength(count - 1)
      failed = false
      await user.click(screen.getByRole('button', { name: /^重新加载.*更多任务$/ }))

      await waitFor(() =>
        expect(screen.getAllByRole('link', { name: /^第\d+段$/ })).toHaveLength(count),
      )
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
      expect(screen.queryByRole('button', { name: /更多任务/ })).not.toBeInTheDocument()
    },
  )

  it.each(['ungrouped', 'collection'])(
    '%s 下一页与首页重叠时，每段对话只展示一次',
    async (bucket) => {
      const collection = bucket === 'collection' ? addMockCollection('分页合集') : null
      const count = collection ? 11 : 21
      const rows = seedConversations(count, collection?.id)
      server.use(
        http.get(
          collection
            ? `*/api/conversations/by-collection/${collection.id}`
            : '*/api/conversations/ungrouped',
          () => HttpResponse.json({ items: rows.slice(0, 2).reverse(), nextCursor: null }),
        ),
      )
      stubIntersectionObserver({ inRange: true })
      const { user } = await render()
      if (collection)
        await user.click(
          await screen.findByRole('button', { name: `${collection.name} (${count})` }),
        )

      await waitFor(() =>
        expect(screen.getAllByRole('link', { name: /^第\d+段$/ })).toHaveLength(count),
      )
      expect(screen.getAllByRole('link', { name: '第1段' })).toHaveLength(1)
      expect(screen.getByRole('link', { name: '第0段' })).toBeVisible()
    },
  )

  it('归属弹窗把对话移进合集后，侧栏跟着变，拓扑只重拉一次', async () => {
    const collection = addMockCollection('夏季亚麻系列')
    const [conversation] = seedConversations(1)
    let topologyReads = 0
    server.events.on('request:start', ({ request }) => {
      if (request.method === 'GET' && new URL(request.url).pathname === '/api/conversations') {
        topologyReads += 1
      }
    })
    const { user } = await render()
    await screen.findByText('第0段')

    await user.click(screen.getByRole('button', { name: '第0段 的更多操作' }))
    await user.click(await screen.findByRole('menuitem', { name: '移到合集…' }))
    const dialog = await screen.findByRole('dialog', { name: '任务归属' })
    await user.selectOptions(within(dialog).getByLabelText('合集'), collection.id)
    const readsBeforeSave = topologyReads
    await user.click(within(dialog).getByRole('button', { name: '保存' }))

    await waitFor(() => expect(conversation?.collectionId).toBe(collection.id))
    expect(await screen.findByRole('button', { name: '夏季亚麻系列 (1)' })).toBeVisible()
    expect(screen.queryByRole('link', { name: '第0段' })).not.toBeInTheDocument()
    expect(topologyReads - readsBeforeSave).toBe(1)
  })

  it('筛「已完成」时把一段取消完成，重拉之后它不在这一档里了', async () => {
    const conversation = addMockConversation('收尾了')
    conversation.completedAt = new Date().toISOString()
    const { user } = await render()

    await pickFilter(user, '已完成')
    expect(await screen.findByRole('link', { name: '收尾了' })).toBeVisible()

    await user.click(await screen.findByRole('button', { name: '收尾了 的更多操作' }))
    await user.click(await screen.findByRole('menuitem', { name: '取消完成' }))

    await waitFor(() =>
      expect(screen.queryByRole('link', { name: '收尾了' })).not.toBeInTheDocument(),
    )
    expect(conversation.completedAt).toBeNull()
  })
})

describe('侧栏原位编辑', () => {
  type User = ReturnType<typeof userEvent.setup>

  const recordWrites = () => {
    const writes: { body: unknown; method: string; path: string }[] = []
    server.events.on('request:start', async ({ request }) => {
      if (request.method !== 'PATCH' && request.method !== 'POST') return
      const path = new URL(request.url).pathname
      if (!/^\/api\/(conversations\/[^/]+|collections(\/[^/]+)?)$/.test(path)) return
      writes.push({ body: await request.clone().json(), method: request.method, path })
    })
    return writes
  }

  const startRename = async (user: User, title: string) => {
    await user.click(await screen.findByRole('button', { name: `${title} 的更多操作` }))
    await user.click(await screen.findByRole('menuitem', { name: '重命名' }))
    return screen.findByRole('textbox', { name: `重命名 ${title}` })
  }

  it('对话改名：进入时聚焦并全选原名，输入即替换，回车保存后行回到链接并接回焦点', async () => {
    const conversation = addMockConversation('春季鞋款分镜')
    const writes = recordWrites()
    const { user } = await render()

    const input = await startRename(user, '春季鞋款分镜')
    expect(input).toHaveFocus()
    expect(input).toHaveValue('春季鞋款分镜')
    expect([
      (input as HTMLInputElement).selectionStart,
      (input as HTMLInputElement).selectionEnd,
    ]).toEqual([0, '春季鞋款分镜'.length])
    await user.keyboard('  夏季凉鞋分镜 {Enter}')

    expect(await screen.findByRole('link', { name: '夏季凉鞋分镜' })).toHaveFocus()
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
    expect(writes).toEqual([
      {
        body: { title: '夏季凉鞋分镜' },
        method: 'PATCH',
        path: `/api/conversations/${conversation.id}`,
      },
    ])
  })

  it('对话改名：点到别处失焦也保存', async () => {
    addMockConversation('春季鞋款分镜')
    const writes = recordWrites()
    const { user } = await render()

    await startRename(user, '春季鞋款分镜')
    await user.keyboard('秋季短靴')
    await user.click(screen.getByRole('heading', { name: '任务' }))

    expect(await screen.findByRole('link', { name: '秋季短靴' })).toBeVisible()
    expect(screen.getByRole('link', { name: '秋季短靴' })).not.toHaveFocus()
    expect(writes).toHaveLength(1)
  })

  it('对话改名：点在编辑行里输入框以外的地方，仍在编辑、不保存', async () => {
    addMockConversation('春季鞋款分镜')
    const writes = recordWrites()
    const { user } = await render()

    const input = await startRename(user, '春季鞋款分镜')
    await user.keyboard('秋季短靴')
    const surface = input.parentElement
    if (!surface) throw new Error('编辑行缺少外层输入面')
    await user.click(surface)

    expect(input).toHaveFocus()
    expect(input).toHaveValue('秋季短靴')
    expect(writes).toEqual([])
  })

  it.each([
    { case: 'Esc 放弃已输入的新名', keys: '秋季短靴{Escape}' },
    { case: '清空后回车', keys: '{Backspace}{Enter}' },
    { case: '只输入空白后回车', keys: '   {Enter}' },
    { case: '名字没变直接回车', keys: '{Enter}' },
  ])('对话改名：$case，退出编辑、不发请求、原名不变，焦点回到标题链接', async ({ keys }) => {
    addMockConversation('春季鞋款分镜')
    const writes = recordWrites()
    const { user } = await render()

    await startRename(user, '春季鞋款分镜')
    await user.keyboard(keys)

    expect(await screen.findByRole('link', { name: '春季鞋款分镜' })).toHaveFocus()
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
    expect(writes).toEqual([])
  })

  it('对话改名失败：留在编辑态并说明原因，回车重试成功后退出', async () => {
    addMockConversation('春季鞋款分镜')
    server.use(
      http.patch(
        '*/api/conversations/:conversationId',
        () => HttpResponse.json({ detail: '对话服务暂不可用' }, { status: 503 }),
        { once: true },
      ),
    )
    renderDom(<Toaster />)
    const writes = recordWrites()
    const { user } = await render()

    await startRename(user, '春季鞋款分镜')
    await user.keyboard('秋季短靴{Enter}')

    const input = screen.getByRole('textbox', { name: '重命名 春季鞋款分镜' })
    await waitFor(() => expect(input).toBeInvalid())
    expect(input).toHaveValue('秋季短靴')
    expect(input).toHaveFocus()
    expect(input).toHaveAccessibleDescription(/对话服务暂不可用/)
    expect(screen.getAllByText(/对话服务暂不可用/).length).toBeGreaterThan(1)

    await user.keyboard('{Enter}')
    expect(await screen.findByRole('link', { name: '秋季短靴' })).toBeVisible()
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
    expect(writes).toHaveLength(2)
  })

  it('对话改名失败后 Esc 放弃：退出编辑，保留原名', async () => {
    addMockConversation('春季鞋款分镜')
    server.use(
      http.patch('*/api/conversations/:conversationId', () =>
        HttpResponse.json({ detail: '对话服务暂不可用' }, { status: 503 }),
      ),
    )
    const { user } = await render()

    await startRename(user, '春季鞋款分镜')
    await user.keyboard('秋季短靴{Enter}')
    await waitFor(() =>
      expect(screen.getByRole('textbox', { name: '重命名 春季鞋款分镜' })).toBeInvalid(),
    )
    await user.keyboard('{Escape}')

    expect(await screen.findByRole('link', { name: '春季鞋款分镜' })).toBeVisible()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it.each([
    { case: 'Esc', keys: '秋季{Escape}' },
    { case: '空名回车', keys: '{Enter}' },
  ])('新建合集的编辑行：$case 时撤掉这一行，不发请求，焦点回到「+」', async ({ keys }) => {
    const writes = recordWrites()
    const { user } = await render()
    await screen.findByText('暂无合集')

    await user.click(screen.getByRole('button', { name: '新建合集' }))
    expect(screen.getByRole('textbox', { name: '新合集名称' })).toHaveFocus()
    await user.keyboard(keys)

    expect(screen.queryByRole('textbox', { name: '新合集名称' })).not.toBeInTheDocument()
    expect(screen.getByText('暂无合集')).toBeVisible()
    expect(screen.getByRole('button', { name: '新建合集' })).toHaveFocus()
    expect(writes).toEqual([])
  })

  it('新建合集失败：编辑行留着并说明原因，回车重试后建成', async () => {
    server.use(
      http.post(
        '*/api/collections',
        () => HttpResponse.json({ detail: '合集服务暂不可用' }, { status: 503 }),
        { once: true },
      ),
    )
    const { user } = await render()
    await screen.findByText('暂无合集')

    await user.click(screen.getByRole('button', { name: '新建合集' }))
    await user.keyboard('春季童鞋{Enter}')

    const draft = screen.getByRole('textbox', { name: '新合集名称' })
    await waitFor(() => expect(draft).toBeInvalid())
    expect(screen.getByRole('alert')).toHaveTextContent('合集服务暂不可用')
    expect(mockCollections).toHaveLength(0)

    await user.keyboard('{Enter}')
    expect(await screen.findByRole('button', { name: '春季童鞋 (0)' })).toBeVisible()
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
  })
})
