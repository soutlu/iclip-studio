import { QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, createRouter, RouterProvider } from '@tanstack/react-router'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { routeTree } from '@/routeTree.gen'
import { queryClient } from '@/shared/api/query-client'
import { PERMISSION } from '@/shared/auth'
import { ConversationClientProvider } from '@/shared/conversation/conversation-client-provider'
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
      <ConversationClientProvider createSocket={() => new FakeSocket() as unknown as WebSocket}>
        <WorkbenchRegistryProvider registry={new ArtifactRegistry()}>
          <WorkbenchOpenRequestProvider>
            <RouterProvider router={router} />
          </WorkbenchOpenRequestProvider>
        </WorkbenchRegistryProvider>
      </ConversationClientProvider>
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
 * 登录为测试用户；全部 5、待处理 2（认领的、交付的）、我提交的 2、我认领的 1、待认领 2、已验收 0、
 * 已发布 0、草稿 1、收到的交付 1。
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
  const making = addMockTask('制作中的单', {
    producer: governor,
    products: [product('SDPU26016W', DREAM, 'DPC')],
    startedAt: new Date().toISOString(),
  })
  return { claimed, delivered, draft, making, mine, queued, wang }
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

/** 点开品牌或 CT 的下拉；按钮上写着已选的项。 */
const openFilter = async (user: ReturnType<typeof userEvent.setup>, name: string) => {
  await user.click(screen.getByRole('button', { name: new RegExp(`^${name}`) }))
  return screen.findByRole('dialog', { name: `按${name}筛选` })
}
const optionTexts = (panel: HTMLElement) =>
  within(panel)
    .getAllByRole('option')
    .map((one) => one.textContent)

describe('需求单列表页', () => {
  it('七个页签带单数，默认全部；切页签换范围，搜索与筛选回到默认', async () => {
    const t = seed()
    const { router, user } = await renderAt('/tasks')
    await expectRows([t.making, t.delivered, t.mine, t.queued, t.claimed])
    expect(router.state.location.href).toBe('/tasks')
    const tabs = screen.getByRole('tablist', { name: '需求单范围' })
    await waitFor(() =>
      expect(tabTexts()).toEqual([
        '全部5',
        '待处理2',
        '我提交的2',
        '我认领的1',
        '待认领2',
        '已验收0',
        '已发布0',
      ]),
    )
    expect(within(tabs).getByRole('tab', { selected: true })).toHaveTextContent('全部5')

    await user.click(within(tabs).getByRole('tab', { name: /待处理/ }))
    await waitFor(() => expect(router.state.location.search).toEqual({ scope: 'todo' }))
    await expectRows([t.delivered, t.claimed])

    await user.type(screen.getByRole('combobox', { name: '搜索需求单' }), 'sbws')
    await expectRows([t.claimed])
    await user.click(within(tabs).getByRole('tab', { name: /我提交的/ }))
    await waitFor(() => expect(router.state.location.search).toEqual({ scope: 'mine' }))
    await expectRows([t.delivered, t.mine])
    expect(screen.getByRole('combobox', { name: '搜索需求单' })).toHaveValue('')

    await user.click(within(tabs).getByRole('tab', { name: /已发布/ }))
    expect(await screen.findByText('暂无已发布的需求单')).toBeVisible()
    expect(screen.queryByRole('button', { name: '清除筛选' })).toBeNull()
  })

  it('品牌、CT、业务线多选写进地址并带到请求，已选的项条数为 0 也留着可取消，清空还原', async () => {
    const t = seed()
    t.queued.businessLine = 'amz'
    const requests = recordListRequests()
    const { router, user } = await renderAt('/tasks')
    await expectRows([t.making, t.delivered, t.mine, t.queued, t.claimed])
    expect(screen.queryByRole('button', { name: '清空' })).toBeNull()

    const brands = await openFilter(user, '品牌')
    await user.click(await within(brands).findByRole('option', { name: /^DREAM PAIRS/ }))
    await expectRows([t.making, t.delivered, t.mine, t.queued])
    expect(router.state.location.search).toEqual({ brand: [2] })
    expect(requests.at(-1)?.searchParams.getAll('brandId')).toEqual(['2'])
    await user.keyboard('{Escape}')
    expect(screen.getByRole('button', { name: '品牌 · DREAM PAIRS' })).toBeVisible()

    const cts = await openFilter(user, 'CT')
    await user.click(await within(cts).findByRole('option', { name: /^BOOTS/ }))
    await user.click(within(cts).getByRole('option', { name: /^DPC/ }))
    await expectRows([t.making, t.delivered, t.mine, t.queued])
    expect(router.state.location.search).toEqual({ brand: [2], ct: ['BOOTS', 'DPC'] })
    expect(requests.at(-1)?.searchParams.getAll('ctCode')).toEqual(['BOOTS', 'DPC'])
    await user.keyboard('{Escape}')
    expect(screen.getByRole('button', { name: 'CT · 2' })).toBeVisible()

    await user.click(screen.getByRole('button', { name: 'AMZ' }))
    await expectRows([t.queued])
    expect(router.state.location.search).toEqual({
      brand: [2],
      ct: ['BOOTS', 'DPC'],
      line: ['amz'],
    })
    expect(requests.at(-1)?.searchParams.getAll('businessLine')).toEqual(['amz'])

    // AMZ 下没有 DPC 的单，按 0 照样列着，可以取消
    const again = await openFilter(user, 'CT')
    await user.click(await within(again).findByRole('option', { name: /^DPC0/ }))
    await waitFor(() =>
      expect(router.state.location.search).toEqual({ brand: [2], ct: ['BOOTS'], line: ['amz'] }),
    )
    await user.keyboard('{Escape}')

    await user.click(screen.getByRole('button', { name: '清空' }))
    await waitFor(() => expect(router.state.location.href).toBe('/tasks'))
    await expectRows([t.making, t.delivered, t.mine, t.queued, t.claimed])
  })

  it('搜索框里选用户：只看这几位提交、制作或交付过的单，选中的留在框里，可以去掉', async () => {
    const t = seed()
    const requests = recordListRequests()
    const { router, user } = await renderAt('/tasks')
    await expectRows([t.making, t.delivered, t.mine, t.queued, t.claimed])
    const search = screen.getByRole('combobox', { name: '搜索需求单' })

    await user.type(search, '小王')
    await user.click(await screen.findByRole('option', { name: /小王/ }))
    await expectRows([t.queued])
    expect(router.state.location.search).toEqual({ user: [t.wang.id] })
    expect(requests.at(-1)?.searchParams.getAll('userId')).toEqual([t.wang.id])
    expect(search).toHaveValue('')

    // 再选一位是并集
    await user.click(screen.getByRole('option', { name: new RegExp(t.mine.creator.name) }))
    await expectRows([t.delivered, t.mine, t.queued, t.claimed])
    await user.click(screen.getByRole('button', { name: '移除 小王' }))
    await expectRows([t.delivered, t.mine, t.claimed])

    // 空框里退格去掉最后一位
    await user.type(search, '{Backspace}')
    await waitFor(() => expect(router.state.location.href).toBe('/tasks'))
  })

  it('CT 可按代码搜', async () => {
    const t = seed()
    const { router, user } = await renderAt('/tasks')
    await expectRows([t.making, t.delivered, t.mine, t.queued, t.claimed])

    const panel = await openFilter(user, 'CT')
    await waitFor(() =>
      expect(optionTexts(panel)).toEqual([
        'BMAS · Bruno Marc1',
        'BOOTS · Boots1',
        'DPC · Comfort3',
      ]),
    )
    await user.type(within(panel).getByRole('combobox', { name: '搜索CT' }), 'dpc')
    expect(optionTexts(panel)).toEqual(['DPC · Comfort3'])
    await user.click(within(panel).getByRole('option', { name: /^DPC/ }))
    await expectRows([t.making, t.delivered, t.mine])
    expect(router.state.location.search).toEqual({ ct: ['DPC'] })
  })

  it('草稿箱不按验收时间筛，也不选用户', async () => {
    const t = seed()
    const { user } = await renderAt('/tasks')
    await expectRows([t.making, t.delivered, t.mine, t.queued, t.claimed])
    await user.click(screen.getByRole('button', { name: /^草稿箱/ }))
    await expectRows([t.draft])
    expect(screen.getByRole('button', { name: '品牌' })).toBeVisible()
    expect(screen.getByRole('button', { name: 'CT' })).toBeVisible()
    expect(screen.queryByRole('button', { name: '验收时间' })).toBeNull()
    await user.click(screen.getByRole('combobox', { name: '搜索需求单' }))
    expect(screen.queryByRole('listbox', { name: '用户' })).toBeNull()
  })

  it('已选的品牌不在返回里、本页也没见过时写「已选品牌」，条数为 0，点它取消', async () => {
    const t = seed()
    t.queued.businessLine = 'amz'
    const { router, user } = await renderAt(
      `/tasks?brand=${encodeURIComponent('[1]')}&line=${encodeURIComponent('["amz"]')}`,
    )
    expect(await screen.findByRole('button', { name: '清除筛选' })).toBeVisible()
    expect(screen.getByText('暂无匹配的需求单')).toBeVisible()
    const panel = await openFilter(user, '品牌')
    await waitFor(() => expect(optionTexts(panel)).toEqual(['已选品牌0', 'DREAM PAIRS1']))
    await user.click(within(panel).getByRole('option', { name: /^已选品牌/ }))
    await waitFor(() => expect(router.state.location.search).toEqual({ line: ['amz'] }))
    await expectRows([t.queued])
  })

  it('筛选或搜索后为空时给「清除筛选」，清掉筛选与搜索、留着范围和排序', async () => {
    const t = seed()
    const { router, user } = await renderAt(
      `/tasks?scope=mine&sort=old&brand=${encodeURIComponent('[1]')}&q=sdls`,
    )
    expect(await screen.findByText('暂无匹配的需求单')).toBeVisible()
    await user.click(screen.getByRole('button', { name: '清除筛选' }))
    await waitFor(() =>
      expect(router.state.location.search).toEqual({ scope: 'mine', sort: 'old' }),
    )
    await expectRows([t.mine, t.delivered])
    expect(screen.getByRole('combobox', { name: '搜索需求单' })).toHaveValue('')
  })

  it('按款号或 #编号搜索，清空搜索，排序写进地址', async () => {
    const t = seed()
    const { router, user } = await renderAt('/tasks')
    await expectRows([t.making, t.delivered, t.mine, t.queued, t.claimed])
    const search = screen.getByRole('combobox', { name: '搜索需求单' })

    await user.type(search, 'sbws')
    await expectRows([t.claimed])
    expect(router.state.location.search).toEqual({ q: 'sbws' })
    await user.clear(search)
    await user.type(search, `#${t.queued.number}`)
    await expectRows([t.queued])
    await user.click(screen.getByRole('button', { name: '清空搜索' }))
    await expectRows([t.making, t.delivered, t.mine, t.queued, t.claimed])
    expect(router.state.location.href).toBe('/tasks')

    const head = within(screen.getByRole('region', { name: '需求单列表' }))
    await user.click(head.getByRole('button', { name: '编号从新到旧' }))
    await expectRows([t.claimed, t.queued, t.mine, t.delivered, t.making])
    expect(router.state.location.search).toEqual({ sort: 'old' })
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
    expect(rowNames().at(-1)).toBe(`#${oldest.number} ${oldest.title} 已认领`)
  })

  it('草稿箱在页头：进入后页签不选中，点页签离开', async () => {
    const t = seed()
    const { router, user } = await renderAt('/tasks')
    await expectRows([t.making, t.delivered, t.mine, t.queued, t.claimed])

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
    expect(screen.getByText('DWUMSB2520')).toBeVisible()

    await user.click(screen.getByRole('tab', { name: /^待认领/ }))
    await waitFor(() => expect(router.state.location.search).toEqual({ scope: 'queue' }))
    await expectRows([t.mine, t.queued])
  })

  it('只能查看的用户没有「新建需求」、草稿箱与收到的交付，页签照常', async () => {
    const t = seed()
    loginAs(mockAuthUser, {
      permissions: [PERMISSION.agentRead, PERMISSION.tasksRead],
      roles: ['viewer'],
    })
    await renderAt('/tasks')
    await expectRows([t.making, t.delivered, t.mine, t.queued, t.claimed])
    expect(screen.getByRole('tablist', { name: '需求单范围' })).toBeVisible()
    expect(screen.queryByRole('button', { name: '新建需求' })).toBeNull()
    expect(screen.queryByRole('button', { name: /^草稿箱/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /^收到的交付/ })).toBeNull()
  })

  it('地址里的范围与筛选直接生效，认不出的参数忽略', async () => {
    const t = seed()
    t.delivered.businessLine = 'amz'
    await renderAt(
      `/tasks?scope=mine&line=${encodeURIComponent('["amz"]')}&accepted=${encodeURIComponent('{"days":5}')}&sort=bogus&task=nope`,
    )
    await expectRows([t.delivered])
    expect(screen.getByRole('tab', { selected: true })).toHaveTextContent('我提交的')
    expect(screen.getByRole('button', { name: 'AMZ' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: '验收时间' })).toBeVisible()
  })

  it('地址里手写的纯数字编号照样搜', async () => {
    const t = seed()
    await renderAt(`/tasks?q=${t.queued.number}`)
    await expectRows([t.queued])
    expect(screen.getByRole('combobox', { name: '搜索需求单' })).toHaveValue(
      String(t.queued.number),
    )
  })
})

describe('多选', () => {
  const bar = () => screen.getByRole('region', { name: '批量操作' })

  it('整批被拒时列表不变，说明哪一张刚开始制作；去掉它可以接着撤回其余的', async () => {
    const t = seed()
    const late = addMockTask('刚认领的单', {
      creator: mockTaskUser(mockAuthUser),
      producer: mockTaskUser(mockGovernor),
      products: [product('SBLS2408M', BRUNO, 'BMAS')],
    })
    const { user } = await renderAt('/tasks?scope=mine')
    await expectRows([late, t.delivered, t.mine])

    expect(screen.queryByRole('checkbox', { name: `选择 #${t.delivered.number}` })).toBeNull()
    await user.click(screen.getByRole('checkbox', { name: '全选' }))
    expect(bar()).toHaveTextContent('已选 2 条治理者已认领')

    // 选好之后、确认之前，制作人关联了对话
    late.startedAt = new Date().toISOString()
    await user.click(within(bar()).getByRole('button', { name: '撤回' }))
    expect(bar()).toHaveTextContent('撤回 2 条到草稿箱？')
    await user.click(within(bar()).getByRole('button', { name: '撤回' }))
    const rest = await within(bar()).findByRole('button', { name: '撤回其余 1 条' })
    expect(bar()).toHaveTextContent('SBLS2408M 刚开始制作已关联对话，不能再撤回')
    expect(t.mine.status).toBe('submitted')
    await expectRows([late, t.delivered, t.mine])

    await user.click(rest)
    expect(await within(bar()).findByRole('status')).toHaveTextContent('已撤回 1 条')
    await expectRows([late, t.delivered])
    expect(t.mine.status).toBe('draft')
    expect(rowOf(late)).toHaveAccessibleName(/ 制作中$/)
  })

  it('只选了一张又被拒时没有可以接着处理的，点「知道了」退出', async () => {
    const t = seed()
    const { user } = await renderAt('/tasks?scope=mine')
    await expectRows([t.delivered, t.mine])
    await user.click(screen.getByRole('checkbox', { name: `选择 #${t.mine.number}` }))
    Object.assign(t.mine, {
      producer: mockTaskUser(mockGovernor),
      startedAt: new Date().toISOString(),
      status: 'producing',
    })
    await user.click(within(bar()).getByRole('button', { name: '删除' }))
    await user.click(within(bar()).getByRole('button', { name: '删除' }))
    await user.click(await within(bar()).findByRole('button', { name: '知道了' }))
    await waitFor(() => expect(screen.queryByRole('region', { name: '批量操作' })).toBeNull())
    expect(mockTasks).toContain(t.mine)
  })

  it('Esc 先取消确认，再退出多选', async () => {
    const t = seed()
    const { user } = await renderAt('/tasks?scope=mine')
    await expectRows([t.delivered, t.mine])
    await user.click(screen.getByRole('checkbox', { name: `选择 #${t.mine.number}` }))
    await user.click(within(bar()).getByRole('button', { name: '删除' }))
    expect(bar()).toHaveTextContent('删除 1 条需求？')
    await user.keyboard('{Escape}')
    expect(bar()).toHaveTextContent('已选 1 条')
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('region', { name: '批量操作' })).toBeNull()
  })

  it('批量下载的全选把列表后面几页的视频也选上，没有视频的不选', async () => {
    loginAs(mockAuthUser)
    addMockTask('还没交付的单')
    for (let index = 0; index < 35; index += 1) {
      addMockTask(`单 ${index + 1}`, {
        deliveries: [
          mockDelivery({
            outcome: 'accepted',
            video: {
              durationMs: 15_000,
              fileName: `单 ${index + 1}_V1.mp4`,
              sizeBytes: 1_000,
              url: `https://mock-oss/${index + 1}.mp4`,
            },
          }),
        ],
        status: 'accepted',
      })
    }
    stubIntersectionObserver()
    const { user } = await renderAt('/tasks')
    await waitFor(() => expect(rowNames()).toHaveLength(30))
    await user.click(screen.getByRole('button', { name: '批量下载' }))
    expect(bar()).toHaveTextContent('选择要下载的视频')
    await user.click(within(bar()).getByRole('button', { name: '全选' }))
    await waitFor(() => expect(bar()).toHaveTextContent('已选 35 个视频'))
    expect(rowNames()).toHaveLength(36)
  })
})
