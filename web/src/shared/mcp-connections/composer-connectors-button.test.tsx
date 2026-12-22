import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Composer } from '@/shared/ui/composer'
import { Toaster, toast } from '@/shared/ui/toast'
import { setMockMcpConnections } from '@/testing/mocks/mcp-connections'
import { server } from '@/testing/mocks/server'
import { stubWindowOpen } from '@/testing/popup-window'
import { renderWithProviders } from '@/testing/render'
import { ComposerConnectorsButton } from './composer-connectors-button'
import type { McpConnectionsScope } from './mcp-connections.api'
import { announceSignInResult, recallSignIn } from './sign-in-handoff'

type User = ReturnType<typeof userEvent.setup>
const conn = (
  serverId: string,
  name: string,
  state: 'connected' | 'invalid' | 'none',
  account: string | null = null,
) => ({
  account,
  connectedAt: state === 'none' ? null : '2026-11-09T08:00:00Z',
  description: '',
  name,
  scopes: null,
  serverId,
  state,
})
const renderComp = async (opts: { attachments?: boolean; scope?: McpConnectionsScope } = {}) => ({
  ...(await renderWithProviders(
    <>
      <Toaster />
      <Composer
        attachmentsEnabled={opts.attachments ?? true}
        leading={<ComposerConnectorsButton scope={opts.scope ?? { agentId: 'replica' }} />}
        onSubmit={vi.fn()}
      />
    </>,
  )),
  user: userEvent.setup(),
})
const connBtn = () => screen.findByRole('button', { name: /^连接器/ })
const item = (name: string, menu: HTMLElement) => within(menu).getByRole('menuitem', { name })
const openMenu = async (user: User) => {
  await user.click(await connBtn())
  return screen.findByRole('menu')
}
const advance = (ms: number) =>
  act(() => {
    vi.advanceTimersByTime(ms)
  })

afterEach(() => {
  vi.useRealTimers()
  toast.dismiss()
})

describe('ComposerConnectorsButton', () => {
  it('空列表/404 隐藏；有服务展示各状态并仅失效态标名，开菜单抑悬停提示且支持键盘断开', async () => {
    const reads: URL[] = []
    const deleted: string[] = []
    server.events.on('response:mocked', ({ request }) => {
      const u = new URL(request.url)
      if (request.method === 'GET' && u.pathname === '/api/mcp-connections') reads.push(u)
      if (request.method === 'DELETE') deleted.push(u.pathname)
    })
    setMockMcpConnections({ agents: { replica: [] } })
    for (const scope of [
      { agentId: 'replica' },
      { conversationId: crypto.randomUUID() },
    ] as McpConnectionsScope[]) {
      const before = reads.length
      const v = await renderComp({ scope })
      await waitFor(() => expect(reads.length).toBeGreaterThan(before))
      expect(screen.queryByRole('button', { name: /^连接器/ })).not.toBeInTheDocument()
      v.unmount()
    }

    const items = [
      conn('pickfu', 'PickFu', 'none'),
      conn('brand', '品牌资产库', 'connected', 'a@b'),
      conn('notion', 'Notion', 'invalid'),
    ]
    server.use(http.get('*/api/mcp-connections', () => HttpResponse.json({ items })))
    const { user } = await renderComp({ attachments: false })
    const button = await connBtn()
    expect(button).toHaveAccessibleName('连接器，有连接已失效')
    const menu = await openMenu(user)
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map((i) => i.getAttribute('aria-label')),
    ).toEqual(['连接 PickFu', '断开 品牌资产库', '重新连接 Notion'])

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    fireEvent.pointerLeave(button)
    fireEvent.pointerMove(button)
    advance(400)
    expect(screen.queryByRole('tooltip', { hidden: true })).not.toBeInTheDocument()
    vi.useRealTimers()

    await user.keyboard('{Escape}')
    await user.click(screen.getByLabelText('输入消息'))
    await user.tab()
    expect(button).toHaveFocus()
    await user.keyboard('{Enter}{ArrowDown}{Enter}')
    await waitFor(() => expect(deleted).toEqual(['/api/mcp-connections/brand']))
    expect(screen.getByRole('menu')).toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(button).toHaveFocus()
  })

  it('连接开窗/取消/回调刷新/断开、授权错误重试与弹窗拦截 4.5s 常驻', async () => {
    setMockMcpConnections({ agents: { replica: ['pickfu'] } })
    let release: (() => void) | undefined
    server.use(
      http.post('*/api/mcp-connections/:serverId/authorize', async () => {
        if (release) return undefined
        await new Promise<void>((r) => void (release = r))
        return HttpResponse.json({
          authorizationUrl: 'https://auth.example/authorize?state=s-pickfu',
        })
      }),
    )
    const { open, windows } = stubWindowOpen()
    const v1 = await renderComp()
    await v1.user.click(item('连接 PickFu', await openMenu(v1.user)))
    expect(windows[0]?.location.href).toBe('about:blank')
    release?.()
    await waitFor(() =>
      expect(windows[0]?.location.href).toBe('https://auth.example/authorize?state=s-pickfu'),
    )

    const menu = await openMenu(v1.user)
    await v1.user.click(item('取消连接 PickFu', menu))
    expect(windows[0]?.close).toHaveBeenCalledTimes(1)

    await v1.user.click(item('连接 PickFu', menu))
    await waitFor(() => expect(windows[1]?.location.href).toContain('/mcp/callback?state='))
    const pending = recallSignIn(
      new URL(windows[1]?.location.href ?? '').searchParams.get('state') ?? '',
    )
    setMockMcpConnections({
      agents: { replica: ['pickfu'] },
      users: { tester: { pickfu: { account: 'a@b', state: 'connected' } } },
    })
    announceSignInResult({
      name: 'PickFu',
      ok: true,
      serverId: 'pickfu',
      tabId: pending?.tabId ?? null,
    })
    expect(await screen.findByText('PickFu 已连接')).toBeVisible()

    const doneMenu = await openMenu(v1.user)
    expect(within(doneMenu).getByText('a@b')).toBeVisible()
    await v1.user.click(item('断开 PickFu', doneMenu))
    expect(await screen.findByText('PickFu 已断开')).toBeVisible()
    await within(doneMenu).findByRole('menuitem', { name: '连接 PickFu' })
    await v1.user.keyboard('{Escape}')

    server.use(
      http.post('*/api/mcp-connections/:serverId/authorize', () =>
        HttpResponse.json({ code: 'mcp_oauth_unavailable', detail: '内部' }, { status: 409 }),
      ),
    )
    await v1.user.click(item('连接 PickFu', await openMenu(v1.user)))
    expect(await screen.findByText('PickFu 连接失败，请重试')).toBeVisible()
    expect(screen.queryByText('内部')).not.toBeInTheDocument()
    const before = open.mock.calls.length
    await v1.user.click(screen.getByRole('button', { name: '重试' }))
    expect(open).toHaveBeenCalledTimes(before + 1)
    await waitFor(() => expect(windows.at(-1)?.close).toHaveBeenCalledTimes(1))
    toast.dismiss()
    // sonner 退场的 200ms 定时器卸载时不清，留到环境拆掉后才触发会报 window is not defined
    await waitFor(() => expect(screen.queryAllByText(/^PickFu /)).toEqual([]))
    v1.unmount()

    let authCalls = 0
    server.events.on('request:start', ({ request }) => {
      if (request.url.includes('/authorize')) authCalls += 1
    })
    const blockedOpen = vi.spyOn(window, 'open').mockReturnValue(null)
    blockedOpen.mockClear()
    const v2 = await renderComp()
    const connectItem = item('连接 PickFu', await openMenu(v2.user))
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    act(() => connectItem.focus())
    fireEvent.keyDown(connectItem, { key: 'Enter' })
    advance(50)
    const blockedMsg = '浏览器拦截了新窗口，无法连接 PickFu；请允许弹出窗口后重试'
    expect(screen.getByText(blockedMsg)).toBeVisible()
    advance(4500)
    expect([screen.getByText(blockedMsg), authCalls]).toEqual([expect.any(HTMLElement), 0])
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    expect(blockedOpen).toHaveBeenCalledTimes(2)
    advance(400)
    expect(screen.getByText(blockedMsg)).toBeVisible()
  })
})
