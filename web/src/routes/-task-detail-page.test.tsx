import { QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, createRouter, RouterProvider } from '@tanstack/react-router'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, describe, expect, it } from 'vitest'
import { routeTree } from '@/routeTree.gen'
import { queryClient } from '@/shared/api/query-client'
import { Toaster } from '@/shared/ui/toast'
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
import { mockDelivery, mockTaskProduct, mockTaskUser, type MockTask } from '@/testing/mocks/tasks'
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
      <TranscriptProvider createSocket={() => new FakeSocket() as unknown as WebSocket}>
        <WorkbenchRegistryProvider registry={new ArtifactRegistry()}>
          <WorkbenchOpenRequestProvider>
            <RouterProvider router={router} />
            <Toaster />
          </WorkbenchOpenRequestProvider>
        </WorkbenchRegistryProvider>
      </TranscriptProvider>
    </QueryClientProvider>,
  )
  return { router, user: userEvent.setup({ delay: null }) }
}

afterEach(() => queryClient.clear())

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

/** 小王提交的待认领单 A、测试用户在做的单 B、测试用户提交且已交付的单 C；按编号旧到新是 A、B、C。 */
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

const detail = () => screen.getByRole('region', { name: '需求详情' })
const heading = () => within(detail()).findByRole('heading', { level: 1 })
const listShown = () => screen.findByRole('list', { name: '需求单' })
const statusLine = (task: MockTask) => within(detail()).getByText(`#${task.number}`).parentElement

describe('需求单详情页', () => {
  it('地址带 ?task= 打开详情；返回后列表参数还在', async () => {
    const { a } = seed()
    const { router, user } = await renderAt(`/tasks?sort=old&scope=queue&task=${a.id}`)
    expect(await heading()).toHaveTextContent('单 A')
    expect(statusLine(a)).toHaveTextContent(/待认领$/)
    expect(detail()).toHaveTextContent('小王 · 内容中心')
    expect(detail()).toHaveTextContent('12 月 4 日 提交')
    const steps = within(within(detail()).getByRole('list', { name: '进度' })).getAllByRole(
      'listitem',
    )
    expect(steps.map((step) => step.textContent)).toEqual([
      '已提交12/04',
      '进行中',
      '已交付',
      '已验收',
    ])
    expect(
      steps.map((step) => within(step).queryByRole('img', { name: '已完成' }) !== null),
    ).toEqual([true, false, false, false])
    const events = within(within(detail()).getByRole('list', { name: '处理记录' })).getAllByRole(
      'listitem',
    )
    expect(events.map((event) => event.textContent)).toEqual(['小小王提交需求12 月 4 日'])
    // 列表还在下面，只是看不到
    expect(screen.queryByRole('list', { name: '需求单' })).toBeNull()

    await user.click(within(detail()).getByRole('button', { name: '返回需求单' }))
    await waitFor(() =>
      expect(router.state.location.search).toEqual({ scope: 'queue', sort: 'old' }),
    )
    expect(screen.queryByRole('region', { name: '需求详情' })).toBeNull()
    expect(within(await listShown()).getByRole('button', { name: /^#\d+ 单 A/ })).toBeVisible()
  })

  it('从列表打开；上一条 / 下一条按已加载的顺序走，到头不可用', async () => {
    const { a, b, c } = seed()
    const { router, user } = await renderAt('/tasks?sort=old')
    await user.click(within(await listShown()).getByRole('button', { name: /^#\d+ 单 A/ }))
    expect(await heading()).toHaveTextContent('单 A')
    expect(router.state.location.search).toEqual({ sort: 'old', task: a.id })
    const previous = () => within(detail()).getByRole('button', { name: '上一条' })
    const next = () => within(detail()).getByRole('button', { name: '下一条' })
    expect(previous()).toHaveAttribute('aria-disabled', 'true')

    await user.click(next())
    await waitFor(() => expect(router.state.location.search).toEqual({ sort: 'old', task: b.id }))
    expect(await heading()).toHaveTextContent('单 B')
    await user.click(next())
    expect(await heading()).toHaveTextContent('单 C')
    expect(router.state.location.search).toEqual({ sort: 'old', task: c.id })
    expect(next()).toHaveAttribute('aria-disabled', 'true')
    await user.click(previous())
    expect(await heading()).toHaveTextContent('单 B')
    expect(router.state.location.search).toEqual({ sort: 'old', task: b.id })
  })

  it('直接打开不在已加载列表里的单，上一条 / 下一条都不可用', async () => {
    const { b } = seed()
    await renderAt(`/tasks?stage=${encodeURIComponent('["withdrawn"]')}&task=${b.id}`)
    expect(await heading()).toHaveTextContent('单 B')
    for (const name of ['上一条', '下一条']) {
      expect(within(detail()).getByRole('button', { name })).toHaveAttribute(
        'aria-disabled',
        'true',
      )
    }
  })

  it.each([
    ['不存在的单', () => crypto.randomUUID()],
    [
      '别人的草稿',
      () =>
        addMockTask('', { creator: mockTaskUser(mockGovernor), producer: null, status: 'draft' })
          .id,
    ],
  ])('%s显示空状态，可以回到列表', async (_, idOf) => {
    seed()
    const { router, user } = await renderAt(`/tasks?task=${idOf()}`)
    expect(await within(detail()).findByText('需求单不存在或无权查看')).toBeVisible()
    expect(within(detail()).queryByRole('alert')).toBeNull()
    await user.click(within(detail()).getByRole('button', { name: '返回需求单列表' }))
    await waitFor(() => expect(router.state.location.search).toEqual({}))
    await listShown()
  })

  it('删除草稿后回到列表，不再读这张单，也不闪空状态', async () => {
    seed()
    const draft = addMockTask('', {
      creator: mockTaskUser(mockAuthUser),
      producer: null,
      status: 'draft',
    })
    const sent: string[] = []
    server.events.on('request:start', ({ request }) => {
      sent.push(`${request.method} ${new URL(request.url).pathname}`)
    })
    const { router, user } = await renderAt(`/tasks?sort=old&task=${draft.id}`)
    await heading()
    await user.click(within(detail()).getByRole('button', { name: '删除草稿' }))
    const dialog = await screen.findByRole('dialog', { name: '删除草稿？' })
    await user.click(within(dialog).getByRole('button', { name: '删除' }))
    await waitFor(() => expect(router.state.location.search).toEqual({ sort: 'old' }))
    expect(await screen.findByText('已删除草稿')).toBeVisible()
    expect(screen.queryByText('需求单不存在或无权查看')).toBeNull()
    const path = `/api/tasks/${draft.id}`
    const deleted = sent.indexOf(`DELETE ${path}`)
    expect(deleted).toBeGreaterThan(-1)
    expect(sent.slice(deleted + 1)).not.toContain(`GET ${path}`)
    await listShown()
  })

  it('Esc 先关弹窗，没有弹窗时返回列表', async () => {
    const { b } = seed()
    b.products = [mockTaskProduct('SBLS2407M', 'Tan', ['https://example.com/a.jpg'])]
    const { router, user } = await renderAt(`/tasks?task=${b.id}&tab=info`)
    await heading()
    await user.click(within(detail()).getByRole('button', { name: '查看第 1 款商品的产品图 1' }))
    await screen.findByRole('dialog', { name: '第 1 款商品的产品图 1' })
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(router.state.location.search).toEqual({ tab: 'info', task: b.id })

    await user.click(within(detail()).getByRole('button', { name: '放弃认领' }))
    await screen.findByRole('dialog', { name: `放弃认领 #${b.number}？` })
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(router.state.location.search).toEqual({ tab: 'info', task: b.id })

    await user.click(within(detail()).getByRole('button', { name: '开始创作' }))
    await screen.findByRole('menu')
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
    expect(router.state.location.search).toEqual({ tab: 'info', task: b.id })

    await user.keyboard('{Escape}')
    await waitFor(() => expect(router.state.location.search).toEqual({}))
    await listShown()
  })

  it('页签写进地址；「关联对话」显示挂在这张单上的对话，没有制作人时没有这一页', async () => {
    const { a, b } = seed()
    server.use(http.get('*/api/generations', () => HttpResponse.json({ items: [] })))
    addMockConversation('乐福鞋创作', undefined, mockAuthUser.id).taskId = b.id
    const { router, user } = await renderAt(`/tasks?task=${b.id}&tab=info`)
    await heading()
    expect(within(detail()).getByRole('tab', { selected: true })).toHaveTextContent('需求信息')
    expect(within(detail()).getByRole('region', { name: '需求商品' })).toHaveTextContent(
      'SBLS2407M',
    )

    await user.click(within(detail()).getByRole('tab', { name: '关联对话' }))
    await waitFor(() =>
      expect(router.state.location.search).toEqual({ tab: 'conversations', task: b.id }),
    )
    expect(await within(detail()).findByRole('heading', { name: '乐福鞋创作' })).toBeVisible()
    await user.click(within(detail()).getByRole('tab', { name: '处理进度' }))
    await waitFor(() => expect(router.state.location.search).toEqual({ task: b.id }))

    await router.navigate({ search: { tab: 'conversations', task: a.id }, to: '/tasks' })
    expect(await heading()).toHaveTextContent('单 A')
    expect(
      within(detail())
        .getAllByRole('tab')
        .map((tab) => tab.textContent),
    ).toEqual(['处理进度', '需求信息'])
    expect(within(detail()).getByRole('tab', { selected: true })).toHaveTextContent('处理进度')
  })
})
