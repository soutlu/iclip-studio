import { QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, createRouter, RouterProvider } from '@tanstack/react-router'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, describe, expect, it } from 'vitest'
import { routeTree } from '@/routeTree.gen'
import { queryClient } from '@/shared/api/query-client'
import { PERMISSION } from '@/shared/auth'
import { TranscriptProvider } from '@/shared/transcript/transcript-provider'
import {
  ArtifactRegistry,
  WorkbenchOpenRequestProvider,
  WorkbenchRegistryProvider,
} from '@/shared/workbench'
import {
  addMockConversation,
  addMockTask,
  addMockUser,
  loginAs,
  mockAuthUser,
  mockGovernor,
} from '@/testing/mocks/handlers'
import { server } from '@/testing/mocks/server'
import { mockTaskOutput } from '@/testing/mocks/tasks'
import { renderWithTooltip } from '@/testing/render'
import { FakeSocket } from '@/testing/ws'
import { conversationsReturnSearch } from './-conversations-return'

const renderAt = async (initialPath: string) => {
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: [initialPath] }),
    routeTree,
  })
  await router.load()
  const view = renderWithTooltip(
    <QueryClientProvider client={queryClient}>
      <TranscriptProvider createSocket={() => new FakeSocket() as unknown as WebSocket}>
        <WorkbenchRegistryProvider registry={new ArtifactRegistry()}>
          <WorkbenchOpenRequestProvider>
            <RouterProvider router={router} />
          </WorkbenchOpenRequestProvider>
        </WorkbenchRegistryProvider>
      </TranscriptProvider>
    </QueryClientProvider>,
  )
  return { ...view, router }
}

const expectRedirectHome = async (paths: string[]) => {
  for (const path of paths) {
    const v = await renderAt(path)
    expect(v.router.state.location.pathname).toBe('/')
    v.unmount()
    queryClient.clear()
  }
}

afterEach(() => {
  queryClient.clear()
  window.sessionStorage.clear()
})

describe('路由守卫、路径规范化与全部对话筛选', () => {
  it('登录与权限守卫：未登录与缺权限挡回首页，已登录进 /tasks，治理者进 /audit', async () => {
    await expectRedirectHome([
      '/tasks',
      '/c/11111111-1111-4111-8111-111111111111',
      '/audit',
      '/conversations',
    ])
    loginAs(mockAuthUser)
    await expectRedirectHome(['/audit', '/conversations'])
    const tasks = await renderAt('/tasks')
    expect(await screen.findByRole('heading', { name: '需求单' })).toBeVisible()
    tasks.unmount()
    queryClient.clear()

    loginAs(mockGovernor)
    const audit = await renderAt('/audit')
    expect(await screen.findByRole('article', { name: '出片件数' })).toBeVisible()
    audit.unmount()
  })

  it('首页分流：提需账号进首页或缺权限的页面都停在 /tasks 且只请求需求单接口，其它角色留在首页', async () => {
    loginAs(mockAuthUser, {
      permissions: [PERMISSION.tasksRead, PERMISSION.tasksWrite, PERMISSION.uploadsWrite],
      roles: ['requester'],
    })
    const paths: string[] = []
    server.events.on('request:start', ({ request }) => {
      paths.push(new URL(request.url).pathname)
    })
    for (const path of ['/', '/library', '/c/3f0e8c1a-5b7d-4e2a-9c61-0a1b2c3d4e5f']) {
      const v = await renderAt(path)
      expect(await screen.findByRole('heading', { name: '需求单' })).toBeVisible()
      expect(v.router.state.location.pathname).toBe('/tasks')
      v.unmount()
      queryClient.clear()
    }
    expect(paths.filter((p) => !/^\/api\/(users\/me|tasks|publications)(\/|$)/.test(p))).toEqual([])

    const viewer = {
      ...mockAuthUser,
      permissions: [
        PERMISSION.agentRead,
        PERMISSION.collectionsRead,
        PERMISSION.generationRead,
        PERMISSION.inspirationsRead,
        PERMISSION.tasksRead,
      ],
      roles: ['viewer'],
    }
    for (const user of [viewer, mockAuthUser, mockGovernor]) {
      loginAs(user)
      const v = await renderAt('/')
      await waitFor(() => expect(screen.queryByText('正在确认登录状态…')).toBeNull())
      expect(screen.getByLabelText('输入消息')).toBeVisible()
      expect(v.router.state.location.pathname).toBe('/')
      v.unmount()
      queryClient.clear()
    }
  })

  it('会话路径规范化：无横线 UUID 重定向保参数，旧 sheet 丢弃，规范 UUID 与非 UUID 原地不动', async () => {
    loginAs(mockAuthUser)
    const conv = addMockConversation('秋季片')
    const compact = await renderAt(`/c/${conv.id.replaceAll('-', '')}?shot=2`)
    expect(compact.router.state.location.pathname).toBe(`/c/${conv.id}`)
    expect(compact.router.state.location.search).toEqual({ shot: 2 })
    compact.unmount()

    for (const sheet of ['all', 'prompt', 'records']) {
      const legacy = await renderAt(`/c/${conv.id}?shot=2&sheet=${sheet}`)
      expect(legacy.router.state.location.search).toEqual({ shot: 2 })
      expect(legacy.router.state.matches.at(-1)?.status).toBe('success')
      legacy.unmount()
    }
    expect((await renderAt(`/c/${conv.id}`)).router.state.location.pathname).toBe(`/c/${conv.id}`)
    expect((await renderAt('/c/not-a-uuid')).router.state.location.pathname).toBe('/c/not-a-uuid')
  })

  it('全部对话：需求单批量去重重试、无 tasks:read 跳过请求、属主返回参数与替换历史', async () => {
    loginAs(mockGovernor)
    const shirt = 'https://example.com/shirt.jpg'
    const recent = addMockTask('夏季上新', {
      products: [
        {
          brand: null,
          color: 'White',
          coverUrl: shirt,
          ct: null,
          imageUrls: [shirt],
          styleNo: 'SS01',
        },
      ],
    })
    const hist = addMockTask('冬季上新')
    const other = addMockUser('小王')
    addMockConversation('衬衫尝试').taskId = recent.id
    addMockConversation('外套一').taskId = hist.id
    addMockConversation('外套二').taskId = hist.id
    addMockConversation('自由创作')
    const theirs = addMockConversation('小王的秋季片', '2026-09-02T00:00:00Z', other.id)

    const batches: string[][] = []
    let fail = true
    server.use(
      http.get('*/api/tasks', ({ request }) => {
        if (fail) return HttpResponse.json({ message: '失败' }, { status: 500 })
        const ids = new URL(request.url).searchParams.getAll('ids')
        if (ids.length > 0) batches.push(ids)
        return HttpResponse.json({ items: [hist, recent].map(mockTaskOutput), nextCursor: null })
      }),
    )
    const user = userEvent.setup({ delay: null })
    const first = await renderAt('/conversations')
    const shirtRow = await screen.findByRole('link', { name: /衬衫尝试/ })
    expect(
      await within(shirtRow).findByText('需求单信息暂不可用', {}, { timeout: 3000 }),
    ).toBeVisible()
    expect(await screen.findByRole('link', { name: /自由创作/ })).toHaveTextContent('未关联需求单')
    fail = false
    await user.click(screen.getByRole('button', { name: '重新读取需求单' }))
    expect(await within(shirtRow).findByRole('img', { name: '衬衫尝试的封面' })).toHaveAttribute(
      'src',
      'https://example.com/shirt.jpg',
    )
    expect(
      within(await screen.findByRole('link', { name: /外套一/ })).queryByRole('img'),
    ).toBeNull()
    expect(batches).toEqual([[hist.id, recent.id].sort()])
    first.unmount()
    queryClient.clear()

    const filtered = await renderAt(`/conversations?ownerUserId=${other.id}`)
    const main = screen.getByRole('main', { name: '全部任务' })
    const beforeLen = filtered.router.history.length
    await user.click(within(main).getByRole('radio', { name: '进行中' }))
    await waitFor(() =>
      expect(filtered.router.state.location.search).toEqual({
        ownerUserId: other.id,
        state: 'running',
      }),
    )
    expect(filtered.router.history.length).toBe(beforeLen)
    await user.click(within(main).getByRole('radio', { name: '全部' }))
    await user.click(await within(main).findByRole('link', { name: /小王的秋季片/ }))
    await waitFor(() => expect(filtered.router.state.location.pathname).toBe(`/c/${theirs.id}`))
    expect(conversationsReturnSearch(theirs.id)).toEqual({ ownerUserId: other.id })
    expect(conversationsReturnSearch('别的')).toEqual({})
    filtered.unmount()
    queryClient.clear()

    loginAs(mockGovernor, {
      permissions: mockGovernor.permissions.filter((p) => p !== 'tasks:read'),
    })
    const reqs: string[] = []
    server.use(
      http.get('*/api/tasks', ({ request }) => {
        reqs.push(request.url)
        return HttpResponse.json({ items: [], nextCursor: null })
      }),
    )
    await renderAt('/conversations')
    const deniedRow = await screen.findByRole('link', { name: /衬衫尝试/ })
    expect(await within(deniedRow).findAllByText('当前账号没有查看需求单权限')).not.toHaveLength(0)
    expect(reqs).toEqual([])
  })
})
