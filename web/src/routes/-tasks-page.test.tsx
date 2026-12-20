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
import { server } from '@/testing/mocks/server'
import { mockDelivery, mockTaskUser, type MockTask } from '@/testing/mocks/tasks'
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

/**
 * 登录为测试用户；全部 5、待处理 2（认领的、交付的）、我提交的 2、我认领的 1、待认领 2、已发布 0、
 * 草稿 1、收到的交付 1。
 */
const seed = () => {
  loginAs(mockAuthUser)
  const me = mockTaskUser(mockAuthUser)
  const governor = mockTaskUser(mockGovernor)
  const wang = mockTaskUser(addMockUser('小王'))
  const claimed = addMockTask('认领的单', {
    deadline: '2099-03-01',
    durationSeconds: 25,
    platform: 'TikTok',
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

const rowsOf = () =>
  within(screen.getByRole('list', { name: '需求单' })).getAllByRole('button', { name: /^#/ })
const rowNames = () => rowsOf().map((row) => row.getAttribute('aria-label') ?? '')
const rowOf = (task: MockTask) =>
  screen.getByRole('button', { name: new RegExp(`^#${task.number} `) })
const expectRows = (tasks: readonly MockTask[]) =>
  waitFor(() =>
    expect(rowNames().map((name) => name.split(' ')[0])).toEqual(
      tasks.map((task) => `#${task.number}`),
    ),
  )
const tabTexts = () =>
  within(screen.getByRole('tablist', { name: '需求单范围' }))
    .getAllByRole('tab')
    .map((tab) => tab.textContent)

/** 记下列表请求的地址，看筛选条件有没有带上。 */
const recordListRequests = () => {
  const urls: URL[] = []
  server.events.on('request:start', ({ request }) => {
    const url = new URL(request.url)
    if (request.method === 'GET' && url.pathname === '/api/tasks') urls.push(url)
  })
  return urls
}

const openFilters = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(screen.getByRole('button', { name: /^筛选/ }))
  return screen.findByRole('dialog', { name: '筛选需求单' })
}
const choiceTexts = (panel: HTMLElement, role: 'checkbox' | 'option') =>
  within(panel)
    .getAllByRole(role)
    .map((one) => one.textContent)

describe('需求单列表页', () => {
  it('六个页签带单数，默认全部；切页签换范围，搜索与筛选回到默认', async () => {
    const t = seed()
    const { router, user } = await renderAt('/tasks')
    await expectRows([t.withdrawn, t.delivered, t.mine, t.queued, t.claimed])
    expect(router.state.location.href).toBe('/tasks')
    const tabs = screen.getByRole('tablist', { name: '需求单范围' })
    await waitFor(() =>
      expect(tabTexts()).toEqual([
        '全部5',
        '待处理2',
        '我提交的2',
        '我认领的1',
        '待认领2',
        '已发布0',
      ]),
    )
    expect(within(tabs).getByRole('tab', { selected: true })).toHaveTextContent('全部5')

    await user.click(within(tabs).getByRole('tab', { name: /待处理/ }))
    await waitFor(() => expect(router.state.location.search).toEqual({ scope: 'todo' }))
    await expectRows([t.delivered, t.claimed])

    await user.type(screen.getByRole('textbox', { name: '搜索需求单' }), 'sbws')
    await expectRows([t.claimed])
    await user.click(within(tabs).getByRole('tab', { name: /我提交的/ }))
    await waitFor(() => expect(router.state.location.search).toEqual({ scope: 'mine' }))
    await expectRows([t.delivered, t.mine])
    expect(screen.getByRole('textbox', { name: '搜索需求单' })).toHaveValue('')

    await user.click(within(tabs).getByRole('tab', { name: /已发布/ }))
    expect(await screen.findByText('暂无已发布的需求单')).toBeVisible()
    expect(screen.queryByRole('button', { name: '清除筛选' })).toBeNull()
  })

  it('一行：标题、款号与编号、CT、平台与地区、交付内容、细分状态、当前处理人', async () => {
    const t = seed()
    const revising = addMockTask('改稿的单', {
      deliveries: [mockDelivery({ feedback: '换个背景', outcome: 'changes_requested' })],
      products: [product('SDFA24014W', DREAM, 'DPC'), product('SDKB2307W', DREAM, 'BOOTS')],
    })
    await renderAt('/tasks')
    await expectRows([revising, t.withdrawn, t.delivered, t.mine, t.queued, t.claimed])

    // 行的名字是编号、标题和状态；状态按后端给的细分状态
    expect(rowOf(revising)).toHaveAccessibleName(`#${revising.number} 改稿的单 待修改`)
    expect(within(rowOf(revising)).getByText('待修改')).toBeVisible()
    expect(within(rowOf(revising)).getByText('SDFA24014W 等 2 款')).toBeVisible()
    expect(within(rowOf(revising)).getByText(`#${revising.number}`)).toBeVisible()
    // CT 去重后一行一个
    expect(within(rowOf(revising)).getByText('DPC')).toBeVisible()
    expect(within(rowOf(revising)).getByText('BOOTS')).toBeVisible()

    const claimed = within(rowOf(t.claimed))
    expect(claimed.getByText('认领的单')).toBeVisible()
    // 两款同一个 CT 只写一次：CT 列一个、窄时并进副行的一个
    expect(claimed.getAllByText('BMAS')).toHaveLength(2)
    expect(claimed.queryByText(/BMAS、BMAS/)).toBeNull()
    expect(claimed.getByText('TikTok')).toBeVisible()
    expect(claimed.getByText('美国')).toBeVisible()
    expect(claimed.getByText('成片')).toBeVisible()
    expect(claimed.getByText('AI · 25 秒')).toBeVisible()
    // 进行中的单由制作人处理，制作人是自己时写「我」；待认领的单没有处理人
    expect(claimed.getByText('我')).toBeVisible()
    expect(within(rowOf(t.queued)).getAllByText('—').length).toBeGreaterThan(0)
    expect(within(rowOf(t.queued)).queryByText('我')).toBeNull()
  })

  it('筛选面板：多选写进地址并带到请求，各项条数与总数跟着变，已选的项留着可取消，重置清空', async () => {
    const t = seed()
    const requests = recordListRequests()
    const { router, user } = await renderAt('/tasks')
    await expectRows([t.withdrawn, t.delivered, t.mine, t.queued, t.claimed])

    const panel = await openFilters(user)
    expect(
      within(within(panel).getByRole('tablist', { name: '筛选类别' }))
        .getAllByRole('tab')
        .map((tab) => tab.textContent),
    ).toEqual(['状态', '品牌', 'CT', '下单人'])
    // 状态按固定顺序，条数为 0 的不列
    await waitFor(() =>
      expect(choiceTexts(panel, 'checkbox')).toEqual(['待认领2', '进行中1', '已交付1', '已撤回1']),
    )
    expect(within(panel).getByRole('status')).toHaveTextContent('5 条需求')
    expect(within(panel).getByRole('button', { name: '重置' })).toBeDisabled()

    await user.click(within(panel).getByRole('checkbox', { name: /^待认领/ }))
    await user.click(within(panel).getByRole('checkbox', { name: /^进行中/ }))
    await expectRows([t.mine, t.queued, t.claimed])
    expect(router.state.location.search).toEqual({ stage: ['submitted', 'producing'] })
    expect(requests.at(-1)?.searchParams.getAll('stage')).toEqual(['submitted', 'producing'])
    expect(within(panel).getByRole('checkbox', { name: /^进行中/ })).toBeChecked()
    await waitFor(() => expect(within(panel).getByRole('status')).toHaveTextContent('3 条需求'))
    expect(screen.getByRole('button', { name: '筛选：已选 2 项' })).toBeVisible()
    expect(within(panel).getByRole('tab', { name: /^状态/ })).toHaveAccessibleName('状态有已选')

    // 品牌的条数受状态的已选影响
    await user.click(within(panel).getByRole('tab', { name: '品牌' }))
    await waitFor(() =>
      expect(choiceTexts(panel, 'option')).toEqual(['BRUNO MARC1', 'DREAM PAIRS2']),
    )
    await user.click(within(panel).getByRole('option', { name: /^DREAM PAIRS/ }))
    await expectRows([t.mine, t.queued])
    expect(router.state.location.search).toEqual({
      brand: [2],
      stage: ['submitted', 'producing'],
    })
    expect(requests.at(-1)?.searchParams.getAll('brandId')).toEqual(['2'])

    // 进行中的那张是另一个品牌，按 0 照样列着，可以取消
    await user.click(within(panel).getByRole('tab', { name: /^状态/ }))
    await waitFor(() =>
      expect(choiceTexts(panel, 'checkbox')).toEqual(['待认领2', '进行中0', '已交付1', '已撤回1']),
    )
    await user.click(within(panel).getByRole('checkbox', { name: /^进行中/ }))
    await waitFor(() =>
      expect(router.state.location.search).toEqual({ brand: [2], stage: ['submitted'] }),
    )

    await user.click(within(panel).getByRole('button', { name: '重置' }))
    await waitFor(() => expect(router.state.location.href).toBe('/tasks'))
    await expectRows([t.withdrawn, t.delivered, t.mine, t.queued, t.claimed])
    expect(screen.getByRole('button', { name: '筛选' })).toBeVisible()

    await user.click(within(panel).getByRole('tab', { name: '下单人' }))
    await user.click(await within(panel).findByRole('checkbox', { name: /^小王/ }))
    await expectRows([t.queued])
    expect(router.state.location.search).toEqual({ requester: [t.wang.id] })
    expect(requests.at(-1)?.searchParams.getAll('requester')).toEqual([t.wang.id])
  })

  it('CT 在面板里可按代码搜；搜索框也按 CT 代码搜', async () => {
    const t = seed()
    const { router, user } = await renderAt('/tasks')
    await expectRows([t.withdrawn, t.delivered, t.mine, t.queued, t.claimed])

    const panel = await openFilters(user)
    await user.click(within(panel).getByRole('tab', { name: 'CT' }))
    await waitFor(() =>
      expect(choiceTexts(panel, 'option')).toEqual([
        'BMAS · Bruno Marc1',
        'BOOTS · Boots1',
        'DPC · Comfort3',
      ]),
    )
    await user.type(within(panel).getByRole('combobox', { name: '搜索CT' }), 'dpc')
    expect(choiceTexts(panel, 'option')).toEqual(['DPC · Comfort3'])
    await user.click(within(panel).getByRole('option', { name: /^DPC/ }))
    await expectRows([t.withdrawn, t.delivered, t.mine])
    expect(router.state.location.search).toEqual({ ct: ['DPC'] })
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '筛选需求单' })).toBeNull())

    await user.click(screen.getByRole('button', { name: '筛选：已选 1 项' }))
    await user.click(await screen.findByRole('button', { name: '重置' }))
    await user.keyboard('{Escape}')
    await user.type(screen.getByRole('textbox', { name: '搜索需求单' }), 'boots')
    await expectRows([t.queued])
    expect(router.state.location.search).toEqual({ q: 'boots' })
  })

  it('草稿箱只按品牌和 CT 筛，我提交的不按下单人；地址里写了本范围没有的类别当没写', async () => {
    const t = seed()
    const { user } = await renderAt(
      `/tasks?scope=mine&requester=${encodeURIComponent(JSON.stringify([t.wang.id]))}`,
    )
    await expectRows([t.delivered, t.mine])
    const panel = await openFilters(user)
    expect(
      within(panel)
        .getAllByRole('tab')
        .map((tab) => tab.textContent),
    ).toEqual(['状态', '品牌', 'CT'])
    await user.keyboard('{Escape}')

    await user.click(screen.getByRole('button', { name: /^草稿箱/ }))
    await expectRows([t.draft])
    const drafts = await openFilters(user)
    expect(
      within(drafts)
        .getAllByRole('tab')
        .map((tab) => tab.textContent),
    ).toEqual(['品牌', 'CT'])
  })

  it('已选的品牌不在返回里、本页也没见过时写「已选品牌」，条数为 0，点它取消', async () => {
    const t = seed()
    const { router, user } = await renderAt(
      `/tasks?brand=${encodeURIComponent('[1]')}&stage=${encodeURIComponent('["submitted"]')}`,
    )
    expect(await screen.findByRole('button', { name: '清除筛选' })).toBeVisible()
    expect(screen.getByText('暂无匹配的需求单')).toBeVisible()
    const panel = await openFilters(user)
    await user.click(within(panel).getByRole('tab', { name: /^品牌/ }))
    await waitFor(() => expect(choiceTexts(panel, 'option')).toEqual(['已选品牌0', 'DREAM PAIRS2']))
    await user.click(within(panel).getByRole('option', { name: /^已选品牌/ }))
    await waitFor(() => expect(router.state.location.search).toEqual({ stage: ['submitted'] }))
    await expectRows([t.mine, t.queued])
  })

  it('筛选或搜索后为空时给「清除筛选」，清掉筛选与搜索、留着范围和排序', async () => {
    const t = seed()
    const { router, user } = await renderAt(
      `/tasks?scope=mine&sort=old&stage=${encodeURIComponent('["withdrawn"]')}&q=sdls`,
    )
    expect(await screen.findByText('暂无匹配的需求单')).toBeVisible()
    await user.click(screen.getByRole('button', { name: '清除筛选' }))
    await waitFor(() =>
      expect(router.state.location.search).toEqual({ scope: 'mine', sort: 'old' }),
    )
    await expectRows([t.mine, t.delivered])
    expect(screen.getByRole('textbox', { name: '搜索需求单' })).toHaveValue('')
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
    expect(await screen.findByText('暂无匹配的需求单')).toBeVisible()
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
    const [oldest] = mockTasks as [MockTask]
    expect(rowNames().at(-1)).toBe(`#${oldest.number} ${oldest.title} 进行中`)
  })

  it('草稿箱与收到的交付在页头：进入后页签不选中，再点一次回到全部；点行把单写进地址', async () => {
    const t = seed()
    const { router, user } = await renderAt('/tasks')
    await expectRows([t.withdrawn, t.delivered, t.mine, t.queued, t.claimed])

    const drafts = screen.getByRole('button', { name: /^草稿箱/ })
    await waitFor(() => expect(drafts).toHaveTextContent('草稿箱1'))
    await user.click(drafts)
    await waitFor(() => expect(router.state.location.search).toEqual({ view: 'drafts' }))
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('草稿箱')
    expect(drafts).toHaveAttribute('aria-current', 'page')
    expect(screen.getByRole('tablist', { name: '需求单范围' })).toBeVisible()
    expect(screen.queryByRole('tab', { selected: true })).toBeNull()
    await expectRows([t.draft])
    expect(rowOf(t.draft)).toHaveAccessibleName(`#${t.draft.number} 草稿`)
    expect(rowOf(t.draft)).toHaveTextContent('DWUMSB2520')

    const deliveries = screen.getByRole('button', { name: /^收到的交付/ })
    await user.click(deliveries)
    await waitFor(() => expect(router.state.location.search).toEqual({ view: 'deliveries' }))
    await expectRows([t.delivered])
    expect(drafts).not.toHaveAttribute('aria-current')
    await user.click(deliveries)
    await waitFor(() => expect(router.state.location.href).toBe('/tasks'))
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('需求单')
    await expectRows([t.withdrawn, t.delivered, t.mine, t.queued, t.claimed])

    await user.click(screen.getByRole('button', { name: /^草稿箱/ }))
    await expectRows([t.draft])
    await user.click(screen.getByRole('tab', { name: /^待认领/ }))
    await waitFor(() => expect(router.state.location.search).toEqual({ scope: 'queue' }))
    await expectRows([t.mine, t.queued])

    await user.click(rowOf(t.queued))
    await waitFor(() =>
      expect(router.state.location.search).toEqual({ scope: 'queue', task: t.queued.id }),
    )
  })

  it('编辑者有「新建需求」，点开新建弹窗；也有草稿箱与收到的交付', async () => {
    const t = seed()
    const { user } = await renderAt('/tasks')
    await expectRows([t.withdrawn, t.delivered, t.mine, t.queued, t.claimed])
    expect(screen.getByRole('button', { name: /^草稿箱/ })).toBeVisible()
    expect(screen.getByRole('button', { name: /^收到的交付/ })).toBeVisible()

    await user.click(screen.getByRole('button', { name: '新建需求' }))
    const editor = await screen.findByRole('dialog', { name: '新建需求单' })
    expect(within(editor).getByRole('textbox', { name: '第 1 款商品的款号' })).toBeVisible()
  })

  it('只能查看的用户没有「新建需求」、草稿箱与收到的交付，页签照常', async () => {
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
    expect(screen.queryByRole('button', { name: /^收到的交付/ })).toBeNull()
  })

  it('地址里的范围与筛选直接生效，认不出的参数忽略', async () => {
    const t = seed()
    await renderAt(
      `/tasks?scope=mine&stage=${encodeURIComponent('["delivered"]')}&sort=bogus&task=nope`,
    )
    await expectRows([t.delivered])
    expect(screen.getByRole('tab', { selected: true })).toHaveTextContent('我提交的')
    expect(screen.getByRole('button', { name: '筛选：已选 1 项' })).toBeVisible()
  })

  it('地址里手写的纯数字编号照样搜', async () => {
    const t = seed()
    await renderAt(`/tasks?q=${t.queued.number}`)
    await expectRows([t.queued])
    expect(screen.getByRole('textbox', { name: '搜索需求单' })).toHaveValue(String(t.queued.number))
  })
})
