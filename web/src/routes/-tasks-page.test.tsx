import { QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, createRouter, RouterProvider } from '@tanstack/react-router'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { routeTree } from '@/routeTree.gen'
import { queryClient } from '@/shared/api/query-client'
import { PERMISSION } from '@/shared/auth'
import { TranscriptProvider } from '@/shared/transcript/transcript-provider'
import {
  ArtifactRegistry,
  WorkbenchOpenRequestProvider,
  WorkbenchRegistryProvider,
} from '@/shared/workbench'
import { stubIntersectionObserver } from '@/testing/intersection-observer'
import {
  addMockTask,
  addMockUser,
  loginAs,
  mockAuthUser,
  mockGovernor,
  mockTasks,
} from '@/testing/mocks/handlers'
import { mockTaskUser, type MockTask } from '@/testing/mocks/tasks'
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
          </WorkbenchOpenRequestProvider>
        </WorkbenchRegistryProvider>
      </TranscriptProvider>
    </QueryClientProvider>,
  )
  return { router, user: userEvent.setup({ delay: null }) }
}

afterEach(() => {
  queryClient.clear()
  vi.unstubAllGlobals()
})

const BRUNO = { id: 1, name: 'BRUNO MARC' }
const DREAM = { id: 2, name: 'DREAM PAIRS' }
const CT_NAMES: Record<string, string> = { BMAS: 'Bruno Marc', BOOTS: 'Boots', DPC: 'Comfort' }
const product = (
  styleNo: string,
  brand: typeof BRUNO,
  ct: string,
): MockTask['products'][number] => ({
  brand,
  color: 'Black',
  coverUrl: null,
  ct: { code: ct, name: CT_NAMES[ct] ?? ct },
  imageUrls: [],
  styleNo,
})

/** 登录为测试用户；全部 5、我提交的 2、我认领的 1、待认领 1、草稿 1、交付物 1。 */
const seed = () => {
  loginAs(mockAuthUser)
  const me = mockTaskUser(mockAuthUser)
  const governor = mockTaskUser(mockGovernor)
  const wang = mockTaskUser(addMockUser('小王'))
  const claimed = addMockTask('认领的单', {
    deadline: '2099-03-01',
    products: [product('SBLS2407M', BRUNO, 'BMAS'), product('SBWS2510M', BRUNO, 'BMAS')],
  })
  const queued = addMockTask('小王的单', {
    creator: wang,
    deadline: '2099-01-15',
    producer: null,
    products: [product('SDKB2307W', DREAM, 'BOOTS')],
    status: 'submitted',
  })
  const mine = addMockTask('我提交的单', {
    creator: me,
    producer: null,
    products: [product('SDLS26012W', DREAM, 'DPC')],
    status: 'submitted',
  })
  const delivered = addMockTask('交付的单', {
    creator: me,
    deadline: '2099-02-01',
    producer: governor,
    products: [product('NMUMHB2505', DREAM, 'DPC')],
    status: 'delivered',
  })
  const draft: MockTask = addMockTask('', {
    creator: me,
    description: '还在整理参考',
    producer: null,
    products: [{ ...product('DWUMSB2520', DREAM, 'BOOTS'), brand: null, color: '', ct: null }],
    status: 'draft',
  })
  draft.title = null
  const withdrawn = addMockTask('撤回的单', {
    producer: null,
    products: [product('SDPU26016W', DREAM, 'DPC')],
    status: 'withdrawn',
  })
  return { claimed, delivered, draft, mine, queued, wang, withdrawn }
}

const rowNames = () =>
  within(screen.getByRole('list', { name: '需求单' }))
    .getAllByRole('button')
    .map((row) => row.getAttribute('title'))
const nameOf = (task: MockTask) => `#${task.number} ${task.title}`
const expectRows = (tasks: readonly MockTask[]) =>
  waitFor(() => expect(rowNames()).toEqual(tasks.map(nameOf)))
const pick = async (
  user: ReturnType<typeof userEvent.setup>,
  trigger: string,
  option: string | RegExp,
) => {
  await user.click(screen.getByRole('button', { name: trigger }))
  const noun = trigger.split('：')[0] ?? ''
  const popup = await screen.findByRole('dialog', { name: `选择${noun}` })
  await user.click(await within(popup).findByRole('radio', { name: option }))
}

describe('需求单列表页', () => {
  it('默认全部页签，页签带单数，切页签换范围、人员列与筛选项并清空筛选', async () => {
    const t = seed()
    const { router, user } = await renderAt('/tasks')
    await expectRows([t.withdrawn, t.delivered, t.mine, t.queued, t.claimed])
    expect(router.state.location.href).toBe('/tasks')
    const tabs = screen.getByRole('tablist', { name: '需求单范围' })
    expect(within(tabs).getByRole('tab', { selected: true })).toHaveTextContent('全部5')
    await waitFor(() =>
      expect(
        within(tabs)
          .getAllByRole('tab')
          .map((tab) => tab.textContent),
      ).toEqual(['全部5', '我提交的2', '我认领的1', '待认领1']),
    )
    expect(screen.queryByText('制作人')).toBeNull()

    await pick(user, '品牌：品牌', 'BRUNO MARC')
    await expectRows([t.claimed])
    await user.click(within(tabs).getByRole('tab', { name: /我提交的/ }))
    await waitFor(() => expect(router.state.location.search).toEqual({ scope: 'mine' }))
    await expectRows([t.delivered, t.mine])
    expect(screen.getByText('制作人')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^下单人：/ })).toBeNull()
    expect(screen.getByRole('button', { name: '状态：状态' })).toBeVisible()

    await user.click(within(tabs).getByRole('tab', { name: /待认领/ }))
    await expectRows([t.queued])
    expect(screen.queryByRole('button', { name: /^状态：/ })).toBeNull()
    await user.click(screen.getByRole('button', { name: '品牌：品牌' }))
    const brands = await screen.findByRole('dialog', { name: '选择品牌' })
    expect(
      within(brands)
        .getAllByRole('radio')
        .map((one) => one.textContent),
    ).toEqual(['DREAM PAIRS'])
    await user.keyboard('{Escape}')

    await user.click(within(tabs).getByRole('tab', { name: /我认领的/ }))
    await expectRows([t.claimed])
    await user.click(screen.getByRole('button', { name: '状态：状态' }))
    const statuses = await screen.findByRole('dialog', { name: '选择状态' })
    expect(
      within(statuses)
        .getAllByRole('radio')
        .map((one) => one.textContent),
    ).toEqual(['进行中', '已交付', '已验收'])
  })

  it('按品牌、CT、下单人、状态筛选并写进地址，筛空时提示', async () => {
    const t = seed()
    const { router, user } = await renderAt('/tasks')
    await expectRows([t.withdrawn, t.delivered, t.mine, t.queued, t.claimed])

    await pick(user, '品牌：品牌', 'DREAM PAIRS')
    await expectRows([t.withdrawn, t.delivered, t.mine, t.queued])
    await pick(user, 'CT：CT', /^Boots/)
    await expectRows([t.queued])
    expect(router.state.location.search).toEqual({ brand: 2, ct: 'BOOTS' })
    await pick(user, 'CT：Boots', /^Boots/)
    await pick(user, '品牌：DREAM PAIRS', 'DREAM PAIRS')
    await expectRows([t.withdrawn, t.delivered, t.mine, t.queued, t.claimed])

    await user.click(screen.getByRole('button', { name: '下单人：下单人' }))
    const people = await screen.findByRole('dialog', { name: '选择下单人' })
    await user.click(await within(people).findByRole('option', { name: /小王/ }))
    await expectRows([t.queued])
    expect(router.state.location.search).toEqual({ requester: t.wang.id })
    expect(screen.getByRole('button', { name: '下单人：小王' })).toBeVisible()

    await pick(user, '状态：状态', '已撤回')
    expect(await screen.findByText('暂无匹配的需求单，请更换关键词或清除筛选')).toBeVisible()
    expect(router.state.location.search).toEqual({ requester: t.wang.id, status: 'withdrawn' })
  })

  it('款号下的小字依次是编号、第一款的 CT、多款时的款数；没有 CT 就没有这一项', async () => {
    const t = seed()
    const bare = addMockTask('没有 CT 的单', {
      products: [{ ...product('SDFA24014W', DREAM, 'DPC'), brand: null, ct: null }],
    })
    await renderAt('/tasks')
    await expectRows([bare, t.withdrawn, t.delivered, t.mine, t.queued, t.claimed])
    const minorOf = (task: MockTask) =>
      [...(screen.getByText(`#${task.number}`).parentElement?.children ?? [])].map(
        (part) => part.textContent,
      )
    expect(minorOf(t.claimed)).toEqual([`#${t.claimed.number}`, 'Bruno Marc', '共 2 款'])
    expect(minorOf(t.queued)).toEqual([`#${t.queued.number}`, 'Boots'])
    expect(minorOf(bare)).toEqual([`#${bare.number}`])
  })

  it('按编号或款号搜索，三种排序', async () => {
    const t = seed()
    const { router, user } = await renderAt('/tasks')
    await expectRows([t.withdrawn, t.delivered, t.mine, t.queued, t.claimed])
    const search = screen.getByRole('textbox', { name: '搜索需求单' })

    await user.type(search, 'sbws')
    await expectRows([t.claimed])
    expect(router.state.location.search).toEqual({ q: 'sbws' })
    await user.clear(search)
    await user.type(search, String(t.mine.number))
    await expectRows([t.mine])
    await user.clear(search)
    await user.type(search, `#${t.queued.number}`)
    await expectRows([t.queued])
    await user.type(search, '9')
    expect(await screen.findByText('暂无匹配的需求单，请更换关键词或清除筛选')).toBeVisible()
    await user.click(screen.getByRole('button', { name: '清空搜索' }))
    await expectRows([t.withdrawn, t.delivered, t.mine, t.queued, t.claimed])
    expect(router.state.location.href).toBe('/tasks')

    const sortBy = async (label: string) => {
      await user.click(screen.getByRole('button', { name: /^排序：/ }))
      await user.click(await screen.findByRole('menuitemradio', { name: label }))
    }
    await sortBy('编号从旧到新')
    await expectRows([t.claimed, t.queued, t.mine, t.delivered, t.withdrawn])
    expect(router.state.location.search).toEqual({ sort: 'old' })
    await sortBy('期望交付从近到远')
    await expectRows([t.queued, t.delivered, t.claimed, t.withdrawn, t.mine])
    await sortBy('编号从新到旧')
    await expectRows([t.withdrawn, t.delivered, t.mine, t.queued, t.claimed])
    expect(router.state.location.href).toBe('/tasks')
  })

  it('滚到底接着读下一页', async () => {
    loginAs(mockAuthUser)
    for (let index = 0; index < 35; index += 1) addMockTask(`单 ${index + 1}`)
    const viewport = stubIntersectionObserver()
    await renderAt('/tasks')
    await waitFor(() => expect(rowNames()).toHaveLength(30))
    await viewport.scroll(true)
    await waitFor(() => expect(rowNames()).toHaveLength(35))
    expect(rowNames().at(-1)).toBe(nameOf(mockTasks[0] as MockTask))
  })

  it('草稿箱与我的交付物：底部进入、返回列表；点行把单写进地址', async () => {
    const t = seed()
    const { router, user } = await renderAt('/tasks')
    await expectRows([t.withdrawn, t.delivered, t.mine, t.queued, t.claimed])

    await user.click(screen.getByRole('button', { name: /^草稿箱/ }))
    await waitFor(() => expect(router.state.location.search).toEqual({ view: 'drafts' }))
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('草稿箱')
    expect(screen.queryByRole('tablist')).toBeNull()
    const draftRow = await screen.findByRole('button', {
      name: new RegExp(`^#${t.draft.number} 草稿`),
    })
    expect(draftRow).toHaveTextContent('DWUMSB2520')
    expect(draftRow).toHaveTextContent(`#${t.draft.number}`)

    await user.click(screen.getByRole('button', { name: /^我的交付物/ }))
    await waitFor(() => expect(router.state.location.search).toEqual({ view: 'deliveries' }))
    await expectRows([t.delivered])
    await user.click(screen.getByRole('button', { name: '返回需求单' }))
    await waitFor(() => expect(router.state.location.href).toBe('/tasks'))
    await expectRows([t.withdrawn, t.delivered, t.mine, t.queued, t.claimed])

    await user.click(screen.getByRole('button', { name: new RegExp(`^#${t.queued.number} `) }))
    await waitFor(() => expect(router.state.location.search).toEqual({ task: t.queued.id }))
  })

  it('编辑者有「新建需求」，点开新建弹窗；也有草稿箱与我的交付物', async () => {
    const t = seed()
    const { user } = await renderAt('/tasks')
    await expectRows([t.withdrawn, t.delivered, t.mine, t.queued, t.claimed])
    expect(screen.getByRole('button', { name: /^草稿箱/ })).toBeVisible()
    expect(screen.getByRole('button', { name: /^我的交付物/ })).toBeVisible()

    await user.click(screen.getByRole('button', { name: '新建需求' }))
    const editor = await screen.findByRole('dialog', { name: '新建需求单' })
    expect(within(editor).getByRole('textbox', { name: '第 1 款商品的款号' })).toBeVisible()
  })

  it('只能查看的用户没有「新建需求」、草稿箱与我的交付物，页签照常', async () => {
    const t = seed()
    loginAs(mockAuthUser, {
      permissions: [PERMISSION.agentRead, PERMISSION.tasksRead],
      roles: ['viewer'],
    })
    await renderAt('/tasks')
    await expectRows([t.withdrawn, t.delivered, t.mine, t.queued, t.claimed])
    expect(screen.getByRole('tablist', { name: '需求单范围' })).toBeVisible()
    expect(screen.queryByRole('button', { name: '新建需求' })).toBeNull()
    expect(screen.queryByRole('button', { name: /^草稿箱/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /^我的交付物/ })).toBeNull()
  })

  it('地址里的范围与筛选直接生效，认不出的参数忽略', async () => {
    const t = seed()
    await renderAt(`/tasks?scope=mine&status=delivered&sort=bogus&task=nope`)
    await expectRows([t.delivered])
    expect(screen.getByRole('tab', { selected: true })).toHaveTextContent('我提交的')
  })

  it('地址里手写的纯数字编号照样搜', async () => {
    const t = seed()
    await renderAt(`/tasks?q=${t.queued.number}`)
    await expectRows([t.queued])
    expect(screen.getByRole('textbox', { name: '搜索需求单' })).toHaveValue(String(t.queued.number))
  })
})
