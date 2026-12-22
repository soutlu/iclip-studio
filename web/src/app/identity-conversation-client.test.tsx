import { QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, createRouter, RouterProvider } from '@tanstack/react-router'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { routeTree } from '@/routeTree.gen'
import { queryClient } from '@/shared/api/query-client'
import { PERMISSION, refreshSessionUser } from '@/shared/auth'
import { TooltipProvider } from '@/shared/ui/tooltip'
import { WorkbenchOpenRequestProvider, WorkbenchRegistryProvider } from '@/shared/workbench'
import { ChatServer } from '@/testing/chat-server'
import { say, turnOf } from '@/testing/chat-turns'
import { pasteTextIntoComposer } from '@/testing/editor'
import { addMockConversation, mockAuthUser } from '@/testing/mocks/handlers'
import { server } from '@/testing/mocks/server'
import { FakeSocket } from '@/testing/ws'
import { IdentityConversationClientProvider } from './identity-conversation-client'
import { workbenchRegistry } from './workbench-registry'

type Account = typeof mockAuthUser
const accA: Account = { ...mockAuthUser, displayName: '账号甲', username: 'account-a' }
const accB: Account = {
  ...mockAuthUser,
  displayName: '账号乙',
  id: '22222222-2222-4222-8222-222222222222',
  username: 'account-b',
}
const CID_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const CID_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const OWNERS: Record<string, string> = { [CID_A]: accA.id, [CID_B]: accB.id }

const replyOf = (text: string) => ({
  turns: [turnOf({ prompt: '问', steps: [[say('f1', text)]] })],
})

const viewerOf = ({ permissions, ...account }: Account): Account => ({
  ...account,
  permissions: permissions.filter((permission) => permission !== PERMISSION.agentRun),
  roles: ['viewer'],
})

const serveAccounts = (initial: Account | null) => {
  let current = initial
  const chats = new ChatServer({
    canView: (viewer, conversationId) => viewer !== null && OWNERS[conversationId] === viewer,
    viewer: () => current?.id ?? null,
  })
  chats.set(CID_A, replyOf('甲的私密内容'))
  chats.set(CID_B, replyOf('乙自己的内容'))
  addMockConversation('甲的对话', undefined, accA.id, CID_A)
  addMockConversation('乙的对话', undefined, accB.id, CID_B)
  server.use(
    ...chats.handlers(),
    http.get('*/api/users/me', () =>
      current
        ? HttpResponse.json({ user: current })
        : HttpResponse.json({ detail: '未登录' }, { status: 401 }),
    ),
    http.post('*/api/auth/login', async ({ request }) => {
      current =
        new URLSearchParams(await request.text()).get('username') === accA.username ? accA : accB
      return new HttpResponse(null, { status: 204 })
    }),
    http.post(
      '*/api/auth/logout',
      () => ((current = null), new HttpResponse(null, { status: 204 })),
    ),
  )
  return { chats, switchTo: (acc: Account) => void (current = acc) }
}
const renderApp = async (chats: ChatServer, initialPath: string) => {
  const createSocket = () => new FakeSocket(chats) as unknown as WebSocket
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: [initialPath] }),
    routeTree,
  })
  await router.load()
  render(
    <QueryClientProvider client={queryClient}>
      <IdentityConversationClientProvider createSocket={createSocket}>
        <WorkbenchRegistryProvider registry={workbenchRegistry}>
          <WorkbenchOpenRequestProvider>
            <TooltipProvider>
              <RouterProvider router={router} />
            </TooltipProvider>
          </WorkbenchOpenRequestProvider>
        </WorkbenchRegistryProvider>
      </IdentityConversationClientProvider>
    </QueryClientProvider>,
  )
  return {
    nav: (conversationId: string) =>
      act(() => router.navigate({ params: { conversationId }, to: '/c/$conversationId' })),
    user: userEvent.setup(),
  }
}
const loginAsB = async (user: ReturnType<typeof userEvent.setup>) => {
  const dlg = await screen.findByRole('dialog', { name: /登录 iClip/ })
  await user.type(within(dlg).getByRole('textbox', { name: '用户名' }), accB.username)
  await user.type(within(dlg).getByLabelText('密码'), 'test-password')
  await user.click(within(dlg).getByRole('button', { name: '登录' }))
  await waitFor(() =>
    expect(screen.queryByRole('dialog', { name: /登录 iClip/ })).not.toBeInTheDocument(),
  )
}

afterEach(() => {
  queryClient.clear()
  vi.unstubAllGlobals()
})

describe('IdentityConversationClientProvider', () => {
  it('主动切号与被动复核按新身份重建连接、隔离数据且不重挂 main', async () => {
    const { chats, switchTo } = serveAccounts(accA)
    const { nav, user } = await renderApp(chats, `/c/${CID_A}`)
    await waitFor(() => expect(screen.getByText('甲的私密内容')).toBeVisible())

    await user.click(await screen.findByRole('button', { name: '用户菜单' }))
    await user.click(await screen.findByRole('menuitem', { name: '退出登录' }))
    await user.click(await screen.findByRole('button', { name: '登录' }))
    await loginAsB(user)

    await nav(CID_B)
    expect(await screen.findByText('乙自己的内容')).toBeVisible()
    expect(chats.connections()).toEqual([
      { open: false, viewer: accA.id },
      { open: true, viewer: accB.id },
    ])

    const main = screen.getByRole('main')
    switchTo(accA)
    await act(async () => {
      await refreshSessionUser()
    })
    expect(await screen.findByText('该对话不存在或不属于当前账号，无法查看')).toBeVisible()
    expect(screen.queryByText('乙自己的内容')).not.toBeInTheDocument()
    expect(screen.getByRole('main')).toBe(main)
    expect(chats.connections().at(-1)).toEqual({ open: true, viewer: accA.id })
  })

  it('游客窄屏登录切连接不丢首页草稿且侧栏保持展开不重挂', async () => {
    vi.stubGlobal('innerWidth', 390)
    const { chats } = serveAccounts(null)
    const { user } = await renderApp(chats, '/')
    pasteTextIntoComposer(await screen.findByLabelText('输入消息'), '春季新款脚本')
    await user.click(await screen.findByRole('button', { name: '展开侧边栏' }))
    const sidebar = screen.getByRole('complementary', { name: '侧边栏' })
    await user.click(within(sidebar).getByRole('button', { name: '登录' }))
    expect(chats.connections()).toEqual([])
    await loginAsB(user)

    expect(await within(sidebar).findByRole('button', { name: '用户菜单' })).toBeVisible()
    expect(screen.getByRole('complementary', { name: '侧边栏' })).toBe(sidebar)
    expect(screen.getByLabelText('输入消息')).toHaveTextContent('春季新款脚本')
    await waitFor(() => expect(chats.connections()).toEqual([{ open: true, viewer: accB.id }]))
  })

  it('没有 agent:run 的账号打开自己的对话只读查看，不出现输入框', async () => {
    const { chats } = serveAccounts(viewerOf(accA))
    await renderApp(chats, `/c/${CID_A}`)
    expect(await screen.findByText('甲的私密内容')).toBeVisible()
    expect(screen.queryByLabelText('输入消息')).toBeNull()
    expect(screen.queryByRole('link', { name: '回到全部任务' })).toBeNull()
    expect(screen.queryByRole('button', { name: '从此处另开任务' })).toBeNull()
  })

  it('没有 agent:read 的账号不建立连接，获得该权限后建立', async () => {
    const { chats, switchTo } = serveAccounts({
      ...accA,
      permissions: accA.permissions.filter((permission) => !permission.startsWith('agent:')),
      roles: [],
    })
    await renderApp(chats, '/')
    expect(await screen.findByRole('button', { name: '用户菜单' })).toBeVisible()
    expect(chats.connections()).toEqual([])

    switchTo(accA)
    await act(async () => {
      await refreshSessionUser()
    })
    await waitFor(() => expect(chats.connections()).toEqual([{ open: true, viewer: accA.id }]))
  })
})
