import { QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, createRouter, RouterProvider } from '@tanstack/react-router'
import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { workbenchRegistry } from '@/app/workbench-registry'
import { routeTree } from '@/routeTree.gen'
import { queryClient } from '@/shared/api/query-client'
import { TranscriptProvider } from '@/shared/transcript/transcript-provider'
import { WorkbenchOpenRequestProvider, WorkbenchRegistryProvider } from '@/shared/workbench'
import { addMockCollection, addMockConversation, mockAuthUser } from '@/testing/mocks/handlers'
import { server } from '@/testing/mocks/server'
import { renderWithTooltip } from '@/testing/render'
import { stubSidebarViewport } from '@/testing/scroll-viewport'
import { FakeSocket, SERVER_HELLO } from '@/testing/ws'
import { probeSsoLoginEnabled, refreshSessionUser } from './session'

const accA = { ...mockAuthUser, displayName: '账号甲', username: 'account-a' }
const accB = {
  ...mockAuthUser,
  displayName: '账号乙',
  id: '22222222-2222-4222-8222-222222222222',
  username: 'account-b',
}
const err401 = () => HttpResponse.json({ detail: '未登录' }, { status: 401 })
const ok204 = () => new HttpResponse(null, { status: 204 })

const serveAccounts = () => {
  let current: typeof accA | null = accA
  let failLogout = false
  let releaseA = () => {}
  let holdA: Promise<void> | undefined = new Promise<void>((r) => void (releaseA = r))
  const reqs: Request[] = []
  const page = (a: typeof accA) => {
    const col = Object.assign(addMockCollection(`${a.displayName}的合集`), { ownerUserId: a.id })
    const conv = Object.assign(addMockConversation(`${a.displayName}的对话`), { ownerUserId: a.id })
    return {
      collections: [{ ...col, conversationCount: 0, page: { items: [], nextCursor: null } }],
      ungrouped: { items: [conv], nextCursor: null },
      ungroupedCount: 1,
    }
  }
  const pages = new Map([accA, accB].map((a) => [a.id, page(a)]))
  server.use(
    http.get('*/api/users/me', () => (current ? HttpResponse.json({ user: current }) : err401())),
    http.post('*/api/auth/login', async ({ request }) => {
      current =
        new URLSearchParams(await request.text()).get('username') === accA.username ? accA : accB
      return ok204()
    }),
    http.post('*/api/auth/logout', () =>
      failLogout
        ? HttpResponse.json({ detail: '失败' }, { status: 503 })
        : ((current = null), ok204()),
    ),
    http.get('*/api/conversations', async ({ request }) => {
      if (!current) return err401()
      reqs.push(request)
      const id = current.id
      if (id === accA.id) await holdA
      return HttpResponse.json(pages.get(id))
    }),
  )
  return {
    releaseA: () => {
      holdA = undefined
      releaseA()
    },
    reqs,
    setCurrent: (a: typeof accA | null) => void (current = a),
    setFailLogout: (v: boolean) => void (failLogout = v),
  }
}

afterEach(() => queryClient.clear())

describe('session 身份切换缓存隔离与 SSO 探测', () => {
  beforeEach(stubSidebarViewport)

  it('退出失败保留原态；切号中止在途请求且迟到不覆盖，被动复核清缓存并重置合集', async () => {
    const accounts = serveAccounts()
    const socket = new FakeSocket()
    const router = createRouter({
      history: createMemoryHistory({ initialEntries: ['/'] }),
      routeTree,
    })
    await router.load()
    renderWithTooltip(
      <QueryClientProvider client={queryClient}>
        <TranscriptProvider createSocket={() => socket as unknown as WebSocket}>
          <WorkbenchRegistryProvider registry={workbenchRegistry}>
            <WorkbenchOpenRequestProvider>
              <RouterProvider router={router} />
            </WorkbenchOpenRequestProvider>
          </WorkbenchRegistryProvider>
        </TranscriptProvider>
      </QueryClientProvider>,
    )
    await act(async () => {})
    act(() => socket.deliver(SERVER_HELLO))
    await screen.findByRole('button', { name: '用户菜单' })
    const user = userEvent.setup()
    await screen.findByText('正在加载任务…')

    const logout = async () => {
      await user.click(screen.getByRole('button', { name: '用户菜单' }))
      await user.click(await screen.findByRole('menuitem', { name: '退出登录' }))
    }
    accounts.setFailLogout(true)
    await logout()
    await user.keyboard('{Escape}')
    expect(screen.getByRole('button', { name: '用户菜单' })).toHaveAttribute('title', '账号甲')

    accounts.setFailLogout(false)
    await logout()
    await waitFor(() => expect(accounts.reqs[0]?.signal.aborted).toBe(true))

    await user.click(await screen.findByRole('button', { name: '登录' }))
    const dlg = await screen.findByRole('dialog', { name: /登录 iClip/ })
    await user.type(within(dlg).getByRole('textbox', { name: '用户名' }), accB.username)
    await user.type(within(dlg).getByLabelText('密码'), 'test-password')
    await user.click(within(dlg).getByRole('button', { name: '登录' }))
    expect(await screen.findByRole('link', { name: '账号乙的对话' })).toBeVisible()
    await act(async () => accounts.releaseA())
    expect(screen.queryByRole('link', { name: '账号甲的对话' })).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '关联合集：未关联合集' }))
    await user.click(await screen.findByRole('option', { name: '账号乙的合集' }))
    accounts.setCurrent(accA)
    await act(async () => {
      await refreshSessionUser()
    })
    expect(await screen.findByRole('link', { name: '账号甲的对话' })).toBeVisible()
    expect(screen.queryByRole('link', { name: '账号乙的对话' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '关联合集：未关联合集' })).toBeVisible()

    server.use(http.get('*/api/auth/sso/authorize', () => new HttpResponse(null, { status: 404 })))
    await expect(probeSsoLoginEnabled()).resolves.toBe(false)
    for (const [resp, status] of [
      [() => new HttpResponse(null, { status: 500 }), 500],
      [() => HttpResponse.error(), 0],
    ] as const) {
      server.use(http.get('*/api/auth/sso/authorize', resp))
      await expect(probeSsoLoginEnabled()).rejects.toMatchObject({ name: 'ApiError', status })
    }
  })
})
