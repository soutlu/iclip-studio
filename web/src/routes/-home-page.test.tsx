import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { delay, http, HttpResponse } from 'msw'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Toaster, toast } from '@/shared/ui/toast'
import { pasteFilesIntoComposer, pasteTextIntoComposer } from '@/testing/editor'
import {
  addMockCollection,
  addMockTask,
  liveMockConversation,
  loginAs,
  mockAuthUser,
  mockConversations,
  mockGovernor,
} from '@/testing/mocks/handlers'
import { mockLibraryVideos } from '@/testing/mocks/library'
import { mockMcpConnectionQueries, setMockMcpConnections } from '@/testing/mocks/mcp-connections'
import { addMockReference } from '@/testing/mocks/references'
import { server } from '@/testing/mocks/server'
import { mockTaskProduct } from '@/testing/mocks/tasks'
import { renderWithProviders } from '@/testing/render'
import { HomePage } from './-home-page'
import { LoginPromptProvider } from './-login-prompt'

const DRAFT_KEY = 'cue:home-draft-v1'
const ed = () => screen.getByLabelText('输入消息')
const send = () => screen.getByRole('button', { name: '发送' })
const btn = (name: string) => screen.getByRole('button', { name })
const fbtn = (name: string) => screen.findByRole('button', { name })
const mitem = (name: string) => screen.findByRole('menuitem', { name })
const failJson = (detail: string, status = 503) => HttpResponse.json({ detail }, { status })
const receipt = (promptId: string) =>
  HttpResponse.json({ createdAt: new Date().toISOString(), promptId, status: 'queued' })

const renderHome = async (initialPath = '/') => ({
  ...(await renderWithProviders(
    <LoginPromptProvider value={() => undefined}>
      <Toaster />
      <HomePage />
    </LoginPromptProvider>,
    { initialPath },
  )),
  user: userEvent.setup({ delay: null }),
})

beforeEach(() => sessionStorage.clear())
afterEach(() => {
  toast.dismiss()
  vi.unstubAllGlobals()
  sessionStorage.clear()
})

describe('首页入口、权限、发送重试与做同款', () => {
  it('连接器/上传权限、查询串合集预选清参、单助手与空目录重试边界', async () => {
    loginAs(mockAuthUser, {
      permissions: mockAuthUser.permissions.filter((p) => p !== 'uploads:write'),
    })
    setMockMcpConnections({ agents: { storyboard: ['pickfu'] } })
    const col = addMockCollection('夏季亚麻系列')
    const first = await renderHome(`/?collection=${col.id}`)
    expect(screen.queryByRole('button', { name: '添加附件' })).toBeNull()
    expect(await fbtn('关联合集：夏季亚麻系列')).toBeInTheDocument()
    await waitFor(() => expect(first.router.state.location.search).toEqual({}))
    await first.user.click(await fbtn('连接器'))
    expect(
      within(await screen.findByRole('menu')).getByRole('menuitem', { name: '连接 PickFu' }),
    ).toBeInTheDocument()
    expect(mockMcpConnectionQueries()).toEqual(['?agentId=storyboard'])
    first.unmount()

    loginAs(mockAuthUser)
    server.use(
      http.get(
        '*/api/conversations/agents',
        () => HttpResponse.json({ default: 'only', items: [{ id: 'only', name: '分镜策划' }] }),
        { once: true },
      ),
      http.get('*/api/conversations/agents', () => failJson('失败'), { once: true }),
      http.get('*/api/conversations/agents', () => HttpResponse.json({ default: null, items: [] })),
    )
    const single = await renderHome(`/?collection=${crypto.randomUUID()}`)
    expect(await fbtn('关联合集：未关联合集')).toBeInTheDocument()
    expect(await screen.findByText('分镜策划')).toBeVisible()
    expect(screen.queryByRole('button', { name: '分镜策划' })).toBeNull()
    single.unmount()

    const empty = await renderHome()
    await empty.user.click(await fbtn('创作助手加载失败'))
    await empty.user.click(await mitem('重新加载'))
    await fbtn('暂无可用的创作助手')
    pasteTextIntoComposer(ed(), '暂存')
    await empty.user.click(send())
    expect(mockConversations).toHaveLength(0)
  })

  it('创建/首条消息 503 失败幂等复用编号，对话被删收到 404 后换新编号', async () => {
    loginAs(mockAuthUser)
    const createIds: string[] = []
    const calls: { id: string; body: { prompt_id: string } }[] = []
    server.events.on('request:start', async ({ request }) => {
      if (request.method === 'POST' && new URL(request.url).pathname === '/api/conversations')
        createIds.push(((await request.clone().json()) as { id: string }).id)
    })
    server.use(
      http.post('*/api/conversations', () => failJson('中断'), { once: true }),
      http.post('*/api/conversations/:id/prompts', async ({ params, request }) => {
        const id = String(params['id'])
        const body = (await request.json()) as { prompt_id: string }
        calls.push({ body, id })
        if (!liveMockConversation(id)) return failJson('已删', 404)
        return calls.length === 1 ? failJson('中断') : receipt(body.prompt_id)
      }),
    )
    const { router, user } = await renderHome()
    await fbtn('分镜 Agent')
    pasteTextIntoComposer(ed(), '保留原稿')
    const retrySend = async (waitCheck: () => void) => {
      await user.click(send())
      await waitFor(waitCheck)
      await waitFor(() => expect(send()).toBeEnabled())
    }

    await retrySend(() => expect(createIds).toHaveLength(1))
    expect(calls).toHaveLength(0)
    await retrySend(() => expect(calls).toHaveLength(1))
    expect(createIds[1]).toBe(createIds[0])
    expect(sessionStorage.getItem(DRAFT_KEY)).toContain('保留原稿')

    const removed = mockConversations[0]
    if (!removed) throw new Error('missing conversation')
    await fetch(`/api/conversations/${removed.id}`, { method: 'DELETE' })
    await retrySend(() => expect(calls).toHaveLength(2))
    expect(calls[1]?.body).toEqual(calls[0]?.body)

    await user.click(send())
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/c\//))
    expect(calls[2]?.id).not.toBe(removed.id)
  })

  it('资料库与灵感库做同款：快捷词、sameAs 422 留态取消、不可用回退、参考视频去重/取消与 404', async () => {
    loginAs(mockAuthUser)
    const card = mockLibraryVideos().find((v) => v.title === '跑鞋手持展示')
    const unusable = mockLibraryVideos().find((v) => v.conversationId === null)
    if (!card || !unusable) throw new Error('missing mock video')

    const writes: { path: string; body: Record<string, unknown> }[] = []
    server.events.on('request:start', async ({ request }) => {
      if (request.method === 'POST')
        writes.push({
          body: (await request.clone().json()) as Record<string, unknown>,
          path: new URL(request.url).pathname,
        })
    })
    server.use(
      http.post('*/api/conversations', () => failJson('缺工程文件', 422), { once: true }),
      http.post('*/api/conversations/:id/prompts', async ({ request }) =>
        receipt(((await request.json()) as { prompt_id: string }).prompt_id),
      ),
    )
    const same = await renderHome(`/?same=${card.id}`)
    await same.user.click(await fbtn('换产品'))
    await same.user.keyboard('黑色跑鞋')
    await same.user.click(btn('换场景'))
    expect(ed()).toHaveTextContent('把产品换成黑色跑鞋把场景换成')

    await same.user.click(send())
    expect(await screen.findByText(/缺工程文件/)).toBeVisible()
    expect(writes[0]?.body).toMatchObject({ sameAs: card.id })

    await same.user.click(btn('不做同款'))
    await same.user.click(send())
    await waitFor(() => expect(same.router.state.location.pathname).toMatch(/^\/c\//))
    expect(writes.filter((w) => w.path === '/api/conversations')[1]?.body).not.toHaveProperty(
      'sameAs',
    )
    same.unmount()

    const bad = await renderHome(`/?same=${unusable.id}`)
    expect(await screen.findByText(/无法做同款/)).toBeVisible()
    bad.unmount()

    const ref = addMockReference({ videoUrl: 'https://example.com/ref.mp4' })
    writes.length = 0
    const img = {
      kind: 'media',
      mediaKind: 'image',
      name: '图.png',
      url: 'https://example.com/p.png',
    }
    sessionStorage.setItem(
      DRAFT_KEY,
      JSON.stringify({
        agent: null,
        collection: null,
        parts: [{ kind: 'text', text: '留文字' }, img],
      }),
    )
    const refView = await renderHome(`/?reference=${ref.id}`)
    await within(ed()).findByText('参考视频')
    await waitFor(() => expect(ed()).toHaveFocus())
    expect(ed()).not.toHaveTextContent(ref.videoUrl)
    await refView.queryClient.invalidateQueries()
    expect(within(ed()).getAllByText('参考视频')).toHaveLength(1)
    await refView.user.click(btn('不做同款'))
    await waitFor(() => expect(within(ed()).queryByText('参考视频')).toBeNull())
    expect(within(ed()).getByText('图.png')).toBeInTheDocument()

    await refView.router.navigate({ search: { reference: ref.id }, to: '/' })
    await within(ed()).findByText('参考视频')
    await refView.user.click(send())
    await waitFor(() => expect(refView.router.state.location.pathname).toMatch(/^\/c\//))
    expect(writes.find((w) => w.path === '/api/conversations')?.body).not.toHaveProperty('sameAs')
    expect(writes.find((w) => w.path.endsWith('/prompts'))?.body['content']).toEqual(
      expect.arrayContaining([{ source: { kind: 'url', url: ref.videoUrl }, type: 'video' }]),
    )
    refView.unmount()

    server.use(http.get('*/api/references/videos/:id', () => failJson('已移除', 404)))
    await renderHome(`/?reference=${ref.id}`)
    await screen.findByText(/已移除/)
    expect(screen.queryByRole('button', { name: '不做同款' })).toBeNull()
  })

  it('草稿持久化（正文/附件不重传/跳过上传中/换人清空选择）、失效助手阻断、发送清草稿与存储异常', async () => {
    vi.stubGlobal('createImageBitmap', async () => ({ close: () => {}, height: 800, width: 600 }))
    loginAs(mockAuthUser)
    const signs: string[] = []
    server.events.on('request:start', ({ request }) => {
      if (new URL(request.url).pathname === '/api/uploads/sign') signs.push(request.url)
    })
    const first = await renderHome()
    await first.user.click(await fbtn('分镜 Agent'))
    await first.user.click(await mitem('完全复刻'))
    pasteTextIntoComposer(ed(), '秋季上新')
    pasteFilesIntoComposer(ed(), [new File(['x'], '参考图.png', { type: 'image/png' })])
    await waitFor(() => expect(send()).toBeEnabled())
    const doneCount = signs.length
    server.use(
      http.post('*/api/uploads/sign', async () => {
        await delay('infinite')
        return HttpResponse.json({})
      }),
    )
    pasteFilesIntoComposer(ed(), [new File(['x'], '上传中.png', { type: 'image/png' })])
    await within(ed()).findByText('上传中.png')
    first.unmount()

    const back = await renderHome()
    expect(await fbtn('完全复刻')).toBeVisible()
    expect(within(ed()).getByText('参考图.png')).toBeInTheDocument()
    expect(within(ed()).queryByText('上传中.png')).toBeNull()
    expect(signs).toHaveLength(doneCount + 1)
    back.unmount()

    loginAs(mockGovernor)
    const other = await renderHome()
    expect(await fbtn('分镜 Agent')).toBeVisible()
    expect(ed()).toHaveTextContent('秋季上新')
    other.unmount()

    loginAs(mockAuthUser)
    server.use(
      http.get('*/api/conversations/agents', () =>
        HttpResponse.json({
          default: 'storyboard',
          items: [{ id: 'storyboard', name: '分镜 Agent' }],
        }),
      ),
      http.post('*/api/conversations/:id/prompts', async ({ request }) =>
        receipt(((await request.json()) as { prompt_id: string }).prompt_id),
      ),
    )
    const missing = await renderHome()
    const trigger = await fbtn('所选创作助手已不可用')
    await missing.user.click(send())
    expect(await screen.findByText('请先选择可用的创作助手')).toBeVisible()
    await missing.user.click(trigger)
    await missing.user.click(await mitem('分镜 Agent'))
    await missing.user.click(send())
    await waitFor(() => expect(sessionStorage.getItem(DRAFT_KEY)).toBeNull())
    missing.unmount()

    sessionStorage.setItem(DRAFT_KEY, '{"parts":')
    const corrupt = await renderHome()
    expect(await screen.findByText('首页草稿读取失败，请重新输入创作要求')).toBeVisible()
    corrupt.unmount()

    const failSet = () => {
      throw new DOMException('quota', 'QuotaExceededError')
    }
    vi.stubGlobal('sessionStorage', { getItem: () => null, removeItem: () => {}, setItem: failSet })
    await renderHome()
    pasteTextIntoComposer(ed(), '一')
    pasteTextIntoComposer(ed(), '二')
    const notice = '输入内容暂存失败，离开首页或登录前请先复制输入内容'
    expect(await screen.findByText(notice)).toBeVisible()
    expect(screen.getAllByText(notice)).toHaveLength(1)
  })

  it('?task= 读到需求单后整体替换已有草稿并清参，不发送；离开再回来发送仍挂到这张单；读不到时提示', async () => {
    loginAs(mockAuthUser)
    const task = addMockTask('首页需求单', {
      description: '展示鞋面质感',
      products: [mockTaskProduct('SBLS2407M', 'Black', ['https://example.com/a.jpg'])],
    })
    sessionStorage.setItem(
      DRAFT_KEY,
      JSON.stringify({ agent: null, collection: null, parts: [{ kind: 'text', text: '旧草稿' }] }),
    )
    const writes: string[] = []
    server.events.on('request:start', ({ request }) => {
      if (request.method === 'POST') writes.push(new URL(request.url).pathname)
    })
    const home = await renderHome(`/?task=${task.id}`)
    await waitFor(() => expect(ed()).toHaveTextContent('创作要求展示鞋面质感'))
    expect(within(ed()).getByText('a.jpg')).toBeVisible()
    expect(ed()).not.toHaveTextContent('旧草稿')
    await waitFor(() => expect(home.router.state.location.search).toEqual({}))
    await waitFor(() => expect(sessionStorage.getItem(DRAFT_KEY)).toContain('展示鞋面质感'))
    expect(writes).toEqual([])
    home.unmount()

    const created: Promise<unknown>[] = []
    server.events.on('request:start', ({ request }) => {
      if (request.method === 'POST' && new URL(request.url).pathname === '/api/conversations')
        created.push(request.clone().json())
    })
    const back = await renderHome()
    await waitFor(() => expect(ed()).toHaveTextContent('创作要求展示鞋面质感'))
    await fbtn('分镜 Agent')
    await back.user.click(send())
    await waitFor(() => expect(created).toHaveLength(1))
    expect(await created[0]).toMatchObject({ taskId: task.id, title: '首页需求单' })
    await waitFor(() => expect(sessionStorage.getItem(DRAFT_KEY) ?? '').not.toContain(task.id))
    back.unmount()

    await renderHome(`/?task=${crypto.randomUUID()}`)
    expect(await screen.findByText('读取需求单失败，无法开始创作')).toBeVisible()
  })
})
