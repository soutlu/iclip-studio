import { QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, createRouter, RouterProvider } from '@tanstack/react-router'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, describe, expect, it } from 'vitest'
import { routeTree } from '@/routeTree.gen'
import { queryClient } from '@/shared/api/query-client'
import { toast, Toaster } from '@/shared/ui/toast'
import { ConversationClientProvider } from '@/shared/conversation/conversation-client-provider'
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
import { mockDelivery, mockTaskProduct, mockTaskUser } from '@/testing/mocks/tasks'
import { renderWithTooltip } from '@/testing/render'
import { FakeSocket } from '@/testing/ws'

const renderAt = async (initialPath: string) => {
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: [initialPath] }),
    routeTree,
  })
  await router.load()
  renderWithTooltip(
    <QueryClientProvider client={queryClient}>
      <ConversationClientProvider createSocket={() => new FakeSocket() as unknown as WebSocket}>
        <WorkbenchRegistryProvider registry={new ArtifactRegistry()}>
          <WorkbenchOpenRequestProvider>
            <RouterProvider router={router} />
            <Toaster />
          </WorkbenchOpenRequestProvider>
        </WorkbenchRegistryProvider>
      </ConversationClientProvider>
    </QueryClientProvider>,
  )
  return { router, user: userEvent.setup({ delay: null }) }
}

afterEach(() => {
  queryClient.clear()
  // 提示条是全局的，上一个用例的不带到下一个
  toast.dismiss()
})

type Department = (typeof mockAuthUser)['departments'][number]
const contentCenter: Department = {
  id: 1,
  leaderUserId: null,
  leaderUserUid: '',
  name: '内容中心',
  order: null,
  parentId: null,
  parentUid: '',
  source: 'feishu',
  type: 'department',
  uid: 'od-1',
}

const at = (day: number) => `2026-12-0${day}T12:00:00Z`

/** 小王提交的待认领单 A、测试用户在做的单 B、测试用户提交且待验收的单 C；按编号旧到新是 A、B、C。 */
const seed = () => {
  loginAs(mockAuthUser)
  const wang = mockTaskUser(addMockUser('小王', undefined, { departments: [contentCenter] }))
  const a = addMockTask('单 A', {
    createdAt: at(3),
    creator: wang,
    producer: null,
    products: [mockTaskProduct('SDKB2307W', 'Black')],
    status: 'submitted',
    submittedAt: at(4),
  })
  const b = addMockTask('单 B', { products: [mockTaskProduct('SBLS2407M', 'Tan')] })
  const c = addMockTask('单 C', {
    creator: mockTaskUser(mockAuthUser),
    deliveries: [
      mockDelivery({
        deliveredAt: at(6),
        producer: mockTaskUser(mockGovernor),
        url: 'https://drive.example.com/c',
      }),
    ],
    producer: mockTaskUser(mockGovernor),
    status: 'delivered',
  })
  return { a, b, c }
}

const PANEL = { name: '需求详情' }
const panel = () => screen.getByRole('region', PANEL)
const findPanel = () => screen.findByRole('region', PANEL)
const listShown = () => screen.findByRole('list', { name: '需求单' })
/** 列表里的一行（展开 / 收起的按钮），按标题找。 */
const row = (list: HTMLElement, title: string) =>
  within(list).getByRole('button', { name: new RegExp(`^#\\d+ ${title} `) })

describe('需求单在列表里展开', () => {
  it('地址带 ?task= 直接展开那一行；收起后列表参数还在', async () => {
    const { a } = seed()
    const { router, user } = await renderAt(`/tasks?sort=old&scope=queue&task=${a.id}`)
    await findPanel()
    const list = await listShown()
    expect(row(list, '单 A')).toHaveAttribute('aria-expanded', 'true')

    await user.click(row(list, '单 A'))
    await waitFor(() =>
      expect(router.state.location.search).toEqual({ scope: 'queue', sort: 'old' }),
    )
    expect(screen.queryByRole('region', PANEL)).toBeNull()
    expect(row(list, '单 A')).toHaveAttribute('aria-expanded', 'false')
  })

  it('点行展开并写进地址，同时只展开一张；后退回到上一张', async () => {
    const { a, b } = seed()
    const { router, user } = await renderAt('/tasks?sort=old')
    const list = await listShown()
    await user.click(row(list, '单 A'))
    await waitFor(() => expect(router.state.location.search).toEqual({ sort: 'old', task: a.id }))
    await findPanel()

    // 鼠标移到另一行再点：原地再点一下是收起
    await user.pointer({
      coords: { x: 40, y: 200 },
      keys: '[MouseLeft]',
      target: row(list, '单 B'),
    })
    await waitFor(() => expect(router.state.location.search).toEqual({ sort: 'old', task: b.id }))
    await waitFor(() => expect(row(list, '单 B')).toHaveAttribute('aria-expanded', 'true'))
    expect(row(list, '单 A')).toHaveAttribute('aria-expanded', 'false')
    expect(screen.getAllByRole('region', PANEL)).toHaveLength(1)

    router.history.back()
    await waitFor(() => expect(router.state.location.search).toEqual({ sort: 'old', task: a.id }))
    await waitFor(() => expect(row(list, '单 A')).toHaveAttribute('aria-expanded', 'true'))
    expect(row(list, '单 B')).toHaveAttribute('aria-expanded', 'false')
  })

  it.each([
    ['不存在的单', () => crypto.randomUUID()],
    [
      '别人的草稿',
      () =>
        addMockTask('', { creator: mockTaskUser(mockGovernor), producer: null, status: 'draft' })
          .id,
    ],
  ])('%s：提示后收起，地址里不再带着它', async (_, idOf) => {
    seed()
    const { router } = await renderAt(`/tasks?sort=old&task=${idOf()}`)
    expect(await screen.findByText('需求单不存在或无权查看')).toBeVisible()
    await waitFor(() => expect(router.state.location.search).toEqual({ sort: 'old' }))
    expect(screen.queryByRole('region', PANEL)).toBeNull()
    expect(row(await listShown(), '单 A')).toHaveAttribute('aria-expanded', 'false')
  })

  it.each([
    ['草稿', '删除这张草稿？', { producer: null, status: 'draft' as const }, { view: 'drafts' }],
    ['需求', '删除这条需求？', { producer: mockTaskUser(mockGovernor) }, {}],
  ])('删除%s后收起，不再读这张单，也不提示不存在', async (kind, title, overrides, search) => {
    seed()
    const task = addMockTask('', { creator: mockTaskUser(mockAuthUser), ...overrides })
    const sent: string[] = []
    server.events.on('request:start', ({ request }) => {
      sent.push(`${request.method} ${new URL(request.url).pathname}`)
    })
    const { router, user } = await renderAt(
      `/tasks?${new URLSearchParams({ ...search, task: task.id }).toString()}`,
    )
    await user.click(within(await findPanel()).getByRole('button', { name: '删除' }))
    const ask = await screen.findByRole('alertdialog', { name: title })
    await user.click(within(ask).getByRole('button', { name: '删除' }))
    await waitFor(() => expect(router.state.location.search).toEqual(search))
    expect(await screen.findByText(`已删除${kind}`)).toBeVisible()
    expect(screen.queryByRole('region', PANEL)).toBeNull()
    expect(screen.queryByText('需求单不存在或无权查看')).toBeNull()
    const path = `/api/tasks/${task.id}`
    const deleted = sent.indexOf('POST /api/tasks/delete')
    expect(deleted).toBeGreaterThan(-1)
    expect(sent.slice(deleted + 1)).not.toContain(`GET ${path}`)
  })

  it('Esc 先关弹窗与菜单，都没开着时收起这一行，焦点回到行上', async () => {
    const { b } = seed()
    b.products = [mockTaskProduct('SBLS2407M', 'Tan', ['https://example.com/a.jpg'])]
    // 待修改且有本人的对话时，「开始创作」先开菜单
    b.startedAt = at(5)
    b.deliveries = [
      mockDelivery({
        feedback: '换背景',
        outcome: 'changes_requested',
        resolvedAt: at(6),
        resolvedBy: mockTaskUser(mockGovernor),
      }),
    ]
    addMockConversation('乐福鞋创作', undefined, mockAuthUser.id).taskId = b.id
    const { router, user } = await renderAt(`/tasks?task=${b.id}`)
    const opened = await findPanel()
    await user.click(within(opened).getByRole('button', { name: '查看第 1 款商品的产品图 1' }))
    await screen.findByRole('dialog', { name: 'SBLS2407M' })
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(router.state.location.search).toEqual({ task: b.id })

    await user.click(within(opened).getByRole('button', { name: '放弃认领' }))
    await screen.findByRole('dialog', { name: '放弃认领？' })
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(router.state.location.search).toEqual({ task: b.id })

    await user.click(within(opened).getByRole('button', { name: '开始创作' }))
    await screen.findByRole('menu')
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
    expect(router.state.location.search).toEqual({ task: b.id })

    await user.keyboard('{Escape}')
    await waitFor(() => expect(router.state.location.search).toEqual({}))
    expect(screen.queryByRole('region', PANEL)).toBeNull()
    expect(row(await listShown(), '单 B')).toHaveFocus()
  })

  it('「关联对话」弹窗显示挂在这张单上的对话；没有制作人的单没有这个入口', async () => {
    const { a, b } = seed()
    server.use(http.get('*/api/generations', () => HttpResponse.json({ items: [] })))
    addMockConversation('乐福鞋创作', undefined, mockAuthUser.id).taskId = b.id
    const { router, user } = await renderAt(`/tasks?task=${b.id}`)
    await user.click(within(await findPanel()).getByRole('button', { name: '关联对话' }))
    const dialog = await screen.findByRole('dialog', { name: '关联对话' })
    expect(await within(dialog).findByRole('heading', { name: '乐福鞋创作' })).toBeVisible()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    await router.navigate({ search: { task: a.id }, to: '/tasks' })
    await waitFor(() => expect(panel()).toHaveTextContent(/提交.*小王/))
    expect(within(panel()).queryByRole('button', { name: '关联对话' })).toBeNull()
  })
})
