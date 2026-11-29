import { useRouterState } from '@tanstack/react-router'
import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useCallback, useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ShellChromeContext } from '@/shared/shell'
import { mockConversations, mockVideoProgress } from '@/testing/mocks/conversations'
import {
  addMockCollection,
  addMockConversation,
  loginAs,
  mockAuthUser,
  mockGovernor,
} from '@/testing/mocks/handlers'
import { renderWithProviders } from '@/testing/render'
import { stubSidebarViewport } from '@/testing/scroll-viewport'
import { sessionEnvelope } from '@/testing/ws'
import { AppSidebar } from './-app-sidebar'
import { HomePage } from './-home-page'
import { LoginPromptProvider } from './-login-prompt'

beforeEach(stubSidebarViewport)
afterEach(() => {
  vi.unstubAllGlobals()
  window.localStorage.clear()
})

const btn = (name: string) => screen.getByRole('button', { name })
const govLabels = () =>
  within(screen.getByRole('group', { name: '治理' }))
    .getAllByRole('button')
    .map((b) => b.textContent)
function SidebarHarness({
  compact = false,
  open = false,
}: {
  compact?: boolean | undefined
  open?: boolean | undefined
}) {
  const [collapsed, setCollapsed] = useState(!open)
  return <AppSidebar collapsed={collapsed} compact={compact} onCollapsedChange={setCollapsed} />
}
function ShellHarness() {
  const [collapsed, setCollapsed] = useState(true)
  const [pending, setPending] = useState(false)
  const request = useCallback(() => setPending(true), [])
  const consume = useCallback(() => setPending(false), [])
  const pathname = useRouterState({ select: (s) => s.location.pathname })
  return (
    <ShellChromeContext
      value={{ composerFocus: { consume, pending, request }, sidebarOverlay: false }}
    >
      <AppSidebar collapsed={collapsed} compact={false} onCollapsedChange={setCollapsed} />
      {pathname === '/' ? <HomePage /> : null}
    </ShellChromeContext>
  )
}
const renderSidebar = async (
  opts: { compact?: boolean; initialPath?: string; open?: boolean; requireLogin?: () => void } = {},
) => ({
  ...(await renderWithProviders(
    <LoginPromptProvider value={opts.requireLogin ?? vi.fn()}>
      <SidebarHarness compact={opts.compact} open={opts.open} />
    </LoginPromptProvider>,
    { initialPath: opts.initialPath ?? '/' },
  )),
  user: userEvent.setup({ delay: null }),
})
const SEEN_KEY = 'cue.conversations.seen-run'

const workChanged = (
  id: string,
  busy: boolean,
  lastTurnReason?: 'completed' | 'failed',
  pendingInteraction: 'none' | 'approval' = 'none',
) => {
  const row = mockConversations.find((one) => one.id === id)
  if (row) {
    row.activity = {
      busy,
      lastTurnReason: lastTurnReason ?? row.activity.lastTurnReason,
      pendingInteraction,
    }
    if (busy) row.completedAt = null
  }
  return {
    ...sessionEnvelope(id),
    payload: { busy, last_turn_reason: lastTurnReason, pending_interaction: pendingInteraction },
    session_id: id,
    type: 'event.session.work_changed',
  }
}

describe('AppSidebar 外壳、快捷键与权限', () => {
  it.each([false, true])(
    '折叠保留节点、搜索不折叠、导航仅收窄屏抽屉，compact=%s',
    async (compact) => {
      loginAs(mockAuthUser)
      addMockConversation('未归类')
      const { router, user } = await renderSidebar({ compact })
      await user.click(btn('展开侧边栏'))
      const link = await screen.findByRole('link', { name: '未归类' })

      await user.click(btn('折叠侧边栏'))
      expect(link.closest('[inert]')).not.toBeNull()
      await user.click(btn('展开侧边栏'))
      expect(screen.getByRole('link', { name: '未归类' })).toBe(link)

      await user.click(btn('搜索'))
      expect(await screen.findByRole('dialog', { name: '搜索任务' })).toBeVisible()
      await user.keyboard('{Escape}')
      expect(btn('折叠侧边栏')).toBeVisible()

      await user.click(btn('需求单'))
      await waitFor(() => expect(router.state.location.pathname).toBe('/tasks'))
      expect(btn(compact ? '展开侧边栏' : '折叠侧边栏')).toBeVisible()
    },
  )

  it('游客态触发登录；收起态 Ctrl+K 搜索跳转与 Ctrl+Alt+N 回首页一次性聚焦', async () => {
    const requireLogin = vi.fn()
    const guest = await renderSidebar({ open: true, requireLogin })
    await guest.user.click(await screen.findByRole('button', { name: '登录' }))
    await guest.user.click(btn('新建任务'))
    expect(requireLogin).toHaveBeenCalledTimes(2)
    guest.unmount()

    loginAs(mockAuthUser)
    const conv = addMockConversation('待找回的广告')
    const { router } = await renderWithProviders(
      <LoginPromptProvider value={vi.fn()}>
        <ShellHarness />
      </LoginPromptProvider>,
      { initialPath: '/tasks' },
    )
    const user = userEvent.setup({ delay: null })
    await screen.findByRole('button', { name: '用户菜单' })

    await user.keyboard('{Control>}{Alt>}n{/Alt}{/Control}')
    await waitFor(() => expect(router.state.location.pathname).toBe('/'))
    await waitFor(() => expect(screen.getByLabelText('输入消息')).toHaveFocus())
    expect(btn('展开侧边栏')).toBeVisible()

    await user.click(btn('需求单'))
    await waitFor(() => expect(router.state.location.pathname).toBe('/tasks'))
    await router.navigate({ to: '/' })
    expect(await screen.findByLabelText('输入消息')).not.toHaveFocus()

    await user.keyboard('{Control>}k{/Control}')
    const dlg = await screen.findByRole('dialog', { name: '搜索任务' })
    await user.type(within(dlg).getByRole('textbox', { name: '搜索任务' }), '广告')
    const result = await within(dlg).findByRole('link', { name: conv.title })
    await user.tab()
    expect(result).toHaveFocus()
    await user.keyboard('{Enter}')
    await waitFor(() => expect(router.state.location.pathname).toBe(`/c/${conv.id}`))
  })

  it('权限边界：缺权限置灰阻断快捷键与 Tab+Enter 并提示原因；治理组与设置弹窗按权限显隐', async () => {
    loginAs(mockAuthUser, { permissions: ['tasks:read'] })
    const lim = await renderSidebar({ initialPath: '/tasks', open: true })
    await screen.findByRole('button', { name: '用户菜单' })
    expect(btn('搜索')).toHaveAttribute('aria-disabled', 'true')
    await lim.user.keyboard('{Control>}k{/Control}')
    expect(screen.queryByRole('dialog')).toBeNull()
    btn('需求单').focus()
    await lim.user.tab()
    expect(btn('资料库')).toHaveFocus()
    expect(await screen.findByRole('tooltip')).toHaveTextContent('当前账号没有查看资料库权限')
    await lim.user.keyboard('{Enter}')
    expect(lim.router.state.location.pathname).toBe('/tasks')
    expect(screen.queryByRole('group', { name: '治理' })).toBeNull()
    lim.unmount()

    loginAs(mockAuthUser, { permissions: [...mockAuthUser.permissions, 'agent:manage'] })
    const agentOnly = await renderSidebar({ open: true })
    await screen.findByRole('button', { name: '用户菜单' })
    expect(govLabels()).toEqual(['Agent 配置'])
    await agentOnly.user.click(btn('Agent 配置'))
    expect(agentOnly.router.state.location.pathname).toBe('/agents')
    agentOnly.unmount()

    loginAs(mockGovernor)
    const gov = await renderSidebar({ open: true })
    await screen.findByRole('button', { name: '用户菜单' })
    expect(govLabels()).toEqual(['全部任务', '审计', 'Agent 配置'])
    await gov.user.click(btn('全部任务'))
    expect(gov.router.state.location.pathname).toBe('/conversations')
    await gov.user.click(btn('审计'))
    expect(gov.router.state.location.pathname).toBe('/audit')
    await gov.user.click(btn('用户菜单'))
    await gov.user.click(await screen.findByRole('menuitem', { name: '设置' }))
    const setDlg = await screen.findByRole('dialog', { name: '设置' })
    expect(await within(setDlg).findByRole('list', { name: '用户列表' })).toBeVisible()
  })
})

describe('AppSidebar 实时状态角标与未读点', () => {
  it('状态与视频进度角标独立更新、标完成再开跑清角标', async () => {
    loginAs(mockAuthUser)
    const conv = addMockConversation('主任务')
    conv.activity = { busy: true, lastTurnReason: null, pendingInteraction: 'none' }
    mockVideoProgress.set(conv.id, 'queued')
    const { socket, user } = await renderSidebar({ open: true })

    expect(await screen.findByLabelText('视频排队中')).toBeVisible()
    expect(screen.getByLabelText('进行中')).toBeVisible()

    socket.deliver(workChanged(conv.id, true, undefined, 'approval'))
    expect(await screen.findByText('等待审批')).toBeVisible()
    socket.deliver(workChanged(conv.id, false, 'failed'))
    expect(await screen.findByText('上次失败')).toBeVisible()
    socket.deliver(workChanged(conv.id, false, 'completed'))
    await waitFor(() => expect(screen.queryByText('上次失败')).toBeNull())
    expect(screen.getByLabelText('视频排队中')).toBeVisible()

    const gen = (status: string) => ({
      ...sessionEnvelope(conv.id),
      payload: { id: crypto.randomUUID(), kind: 'video', operation: 'generate', status },
      session_id: conv.id,
      type: 'event.generation.changed',
    })
    mockVideoProgress.set(conv.id, 'running')
    socket.deliver(gen('submitted'))
    expect(await screen.findByLabelText('视频生成中', undefined, { timeout: 3000 })).toBeVisible()
    mockVideoProgress.delete(conv.id)
    socket.deliver(gen('completed'))
    await waitFor(() => expect(screen.queryByLabelText('视频生成中')).toBeNull(), { timeout: 3000 })

    await user.click(btn('主任务 的更多操作'))
    await user.click(await screen.findByRole('menuitem', { name: '标记完成' }))
    expect(await screen.findByLabelText('已完成')).toBeVisible()
    socket.deliver(workChanged(conv.id, true))
    expect(await screen.findByLabelText('进行中')).toBeVisible()
    await waitFor(() => expect(screen.queryByLabelText('已完成')).toBeNull())
  })

  it('未读点：从未打开不画点；离开已读对话跑完画点，跨标签 storage 与重开清除，折叠合集同样记住', async () => {
    loginAs(mockAuthUser)
    const untouched = addMockConversation('未打开过')
    untouched.lastRunId = 'run-1'
    untouched.activity = { busy: false, lastTurnReason: 'completed', pendingInteraction: 'none' }
    const col = addMockCollection('夏季亚麻系列')
    const grouped = addMockConversation('合集对话')
    grouped.collectionId = col.id
    const active = addMockConversation('正在看的')

    const { router, socket, user } = await renderSidebar({
      initialPath: `/c/${active.id}`,
      open: true,
    })
    const nav = (conversationId?: string) =>
      act(() =>
        router.navigate(
          conversationId ? { params: { conversationId }, to: '/c/$conversationId' } : { to: '/' },
        ),
      )
    await screen.findByText('未打开过')
    socket.deliver(workChanged(untouched.id, false, 'completed'))
    expect(screen.queryByLabelText('有新回复')).toBeNull()

    await nav(grouped.id)
    await nav()
    for (const row of [active, grouped]) {
      row.lastRunId = 'run-2'
      row.completedAt = null
      socket.deliver(workChanged(row.id, true))
      socket.deliver({
        ...sessionEnvelope(row.id),
        payload: { ...row },
        session_id: row.id,
        type: 'event.session.updated',
      })
      socket.deliver(workChanged(row.id, false, 'completed'))
    }
    expect(await screen.findByLabelText('有新回复')).toBeVisible()

    const seen = JSON.parse(window.localStorage.getItem(SEEN_KEY) ?? '{}') as Record<string, string>
    window.localStorage.setItem(SEEN_KEY, JSON.stringify({ ...seen, [active.id]: 'run-2' }))
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: SEEN_KEY }))
    })
    await waitFor(() => expect(screen.queryByLabelText('有新回复')).toBeNull())

    await user.click(btn('夏季亚麻系列 (1)'))
    expect(await screen.findByLabelText('有新回复')).toBeVisible()
    await nav(grouped.id)
    await waitFor(() => expect(screen.queryByLabelText('有新回复')).toBeNull())
  })
})
