import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { stubIntersectionObserver } from '@/testing/intersection-observer'
import { executionFixture, executionsPageFixture, personFixture } from '@/testing/mocks/audit'
import { overviewFixture } from '@/testing/mocks/audit-overview'
import { server } from '@/testing/mocks/server'
import { renderWithProviders } from '@/testing/render'
import {
  DEFAULT_EXECUTION_SORT,
  type ExecutionsPage,
  type Overview,
  type Person,
} from '../audit.api'
import { DetailsPanel } from './details-panel'
import { OverviewPanel } from './overview-panel'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const renderOverview = async (overview: Overview) => {
  server.use(http.get('*/api/audit/overview', () => HttpResponse.json(overview)))
  const onRangeChange = vi.fn()
  const view = await renderWithProviders(
    <OverviewPanel
      nameOf={() => undefined}
      onRangeChange={onRangeChange}
      range={{ preset: '30d' }}
    />,
  )
  await screen.findByRole('group', { name: '图例' })
  return { ...view, onRangeChange }
}
const deltaOf = (name: string) =>
  within(screen.getByRole('article', { name })).queryByTitle(/^与 .+ 相比$/)
const sectionOf = (name: string) => screen.getByRole('region', { name })
const bodyRows = (t: HTMLElement) => within(t).getAllByRole('row').slice(1)
const btn = (name: string | RegExp, s?: HTMLElement) =>
  (s ? within(s) : screen).getByRole('button', { name })
const cyc = (avg: number, count: number) => ({ avg, count, median: 3000, p90: 7200 })

function DetailsHarness({ onUser }: { onUser: (u: string | null) => void }) {
  const [userName, setUserName] = useState<string | null>('missing.u')
  const [sort, setSort] = useState(DEFAULT_EXECUTION_SORT)
  return (
    <DetailsPanel
      getScrollElement={() => null}
      nameOf={() => undefined}
      onRangeChange={() => {}}
      onSortChange={setSort}
      onUserNameChange={(u) => {
        onUser(u)
        setUserName(u)
      }}
      range={{ preset: '30d' }}
      sort={sort}
      userName={userName}
    />
  )
}
const serveDetails = (
  executions: (q: URLSearchParams) => ExecutionsPage,
  people: Person[] = [],
) => {
  const reqs: URLSearchParams[] = []
  server.use(
    http.get('*/api/audit/people', () => HttpResponse.json({ bucket: 'day', items: people })),
    http.get('*/api/audit/executions', ({ request }) => {
      const q = new URL(request.url).searchParams
      reqs.push(q)
      return HttpResponse.json(executions(q))
    }),
  )
  return reqs
}

describe('OverviewPanel', () => {
  it('环比按活跃日均/百分点/样本门槛/持平展示、片长趋势及日历校验与 503 报错', async () => {
    const prev = {
      activeCycleSeconds: cyc(7200, 10),
      attemptsPerShot: 3,
      completedVideos: 44,
      deliveries: 10,
      downloadedVideos: 22,
      effectiveRate: 0.55,
      ratedVideos: 40,
      // 镜数不到 30：有效率的环比只看参与有效率的条数够不够。
      shots: 20,
      tokensPerDelivery: 1_800_000,
    }
    const cur = {
      ...prev,
      activeCycleSeconds: cyc(3600, 10),
      attemptsPerShot: 1.5,
      completedVideos: 55,
      deliveries: 12,
      discardedLengthSeconds: 30,
      downloadedVideos: 31,
      effectiveRate: 0.62,
      // 最终出片与废片之和小于总时长：没有对话或镜号的出片只进总时长。
      finalLengthSeconds: 60,
      lengthSeconds: 120,
      lengthVideos: 12,
      ratedVideos: 50,
      tokensPerDelivery: 900_000,
    }
    const full = await renderOverview(
      overviewFixture({
        current: cur,
        currentActiveDays: 4,
        previous: prev,
        previousActiveDays: 5,
      }),
    )
    expect(deltaOf('出片件数')).toHaveTextContent('升50%')
    expect(deltaOf('素材有效率')).toHaveTextContent('升7 个百分点')
    expect(
      within(screen.getByRole('article', { name: '素材有效率' })).getByTitle(/31 \/ 50/),
    ).toBeInTheDocument()
    expect(screen.getByRole('img', { name: '总视频生成秒数趋势' })).toBeInTheDocument()
    expect(screen.getByText('最终出片长度')).toHaveTextContent('1 分钟')
    expect(screen.getByText('废片长度')).toHaveTextContent('30 秒')
    expect(within(sectionOf('模型消耗')).getByText('其他')).toHaveTextContent('30 秒')
    full.unmount()

    const later = overviewFixture({
      current: { ...cur, effectiveRate: 0.556 },
      previous: { ...prev, effectiveRate: 0.55 },
    })
    const slight = await renderOverview({
      ...later,
      window: { ...later.window, previousUntil: '2026-08-31T02:30:00Z' },
    })
    expect(deltaOf('素材有效率')).toHaveTextContent('升1 个百分点')
    expect(screen.getByText(/^环比对比 .+（截至 10:30）$/)).toBeVisible()
    slight.unmount()

    const fromZero = await renderOverview(
      overviewFixture({ current: cur, previous: { ...prev, effectiveRate: 0 } }),
    )
    expect(deltaOf('素材有效率')).toHaveTextContent('升62 个百分点')
    fromZero.unmount()

    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-09-22T16:30:00Z'))
    const user = userEvent.setup()
    const { onRangeChange, unmount } = await renderOverview(
      overviewFixture({
        current: {
          ...cur,
          activeCycleSeconds: cyc(3600, 9),
          deliveries: 4,
          effectiveRate: 0.55,
          shots: 30,
        },
        previous: { ...prev, deliveries: 3 },
      }),
    )
    expect(['出片件数', '单任务平均时长', '每件出片 · token'].map(deltaOf)).toEqual([
      null,
      null,
      null,
    ])
    expect(deltaOf('素材有效率')).toHaveTextContent('持平')
    await user.click(btn(/^自定义时间范围/))
    const d = screen.getByRole('dialog', { name: '选择时间范围' })
    expect(btn('9月24日', d)).toBeDisabled()
    await user.click(btn('9月1日', d))
    expect(btn('应用', d)).toBeDisabled()
    await user.click(btn('上月', d))
    await user.click(btn('应用', d))
    expect(onRangeChange).toHaveBeenLastCalledWith({ preset: 'lastMonth' })
    unmount()

    server.use(
      http.get('*/api/audit/overview', () =>
        HttpResponse.json({ detail: '报表暂不可用' }, { status: 503 }),
      ),
    )
    await renderWithProviders(
      <OverviewPanel nameOf={() => undefined} onRangeChange={() => {}} range={{ preset: '30d' }} />,
    )
    expect(await screen.findByRole('alert')).toHaveTextContent('报表暂不可用')
  })

  it('做同款一节用指标卡对照做同款与其他出片的出片条数、占比、每镜出片次数及差值', async () => {
    await renderOverview(
      overviewFixture({
        current: { attemptsPerShot: 1.6, completedVideos: 40, shots: 25 },
        sameStyle: {
          current: { attemptsPerShot: 1.2, completedVideos: 10, shots: 8 },
          others: { attemptsPerShot: 1.8, completedVideos: 30, shots: 17 },
          previous: { completedVideos: 8 },
        },
      }),
    )
    const section = within(screen.getByRole('region', { name: '做同款' }))
    expect(
      section.getByText(
        '所选时间范围内做同款出片 10 条，占全部出片 25%；各项与其他出片（30 条）对比',
      ),
    ).toBeVisible()
    expect(section.getByText('占全部出片 25%')).toBeVisible()
    expect(section.getByText('其他出片')).toHaveTextContent('30 条')
    // 样本不足门槛的指标不显示环比，只剩出片条数一处。
    expect(section.getByTitle(/^与 .+ 相比$/)).toHaveTextContent('升25%')
    expect(section.getByText('比其他出片少 0.6 次')).toBeVisible()
    expect(section.getByText('1.2 次')).toBeVisible()
    expect(section.getByText('其他').parentElement).toHaveTextContent('1.8 次')
  })

  it('视频模型占比分全部、做同款、其他出片三行，同一模型的多个 id 合并，前四名之外的并成「其余模型」', async () => {
    await renderOverview(
      overviewFixture({
        current: { completedVideos: 100 },
        videoModels: [
          { model: 'happywan', sameStyleVideos: 0, videos: 6 },
          { model: 'vendor-a-seedance-2-5', sameStyleVideos: 12, videos: 25 },
          { model: 'vendor-b-seedance-2-5', sameStyleVideos: 8, videos: 15 },
          { model: 'happywan-prime', sameStyleVideos: 5, videos: 10 },
          { model: null, sameStyleVideos: 0, videos: 15 },
          { model: 'kling-3', sameStyleVideos: 5, videos: 25 },
          { model: 'vendor-a-seedance-2-5-flash', sameStyleVideos: 0, videos: 4 },
        ],
      }),
    )
    const section = within(screen.getByRole('region', { name: '模型消耗' }))
    expect(section.getByText('视频模型占比')).toBeVisible()
    expect(section.getByText('全部 100 条 · 做同款 30 条 · 其他 70 条')).toBeVisible()
    const rows = ['全部出片', '做同款', '其他出片'].map((label) => section.getByText(label))
    // SD2.5 在三行各占 40 / 100、20 / 30、20 / 70。
    expect(rows.map((row) => row.parentElement?.textContent?.split('%')[0])).toEqual([
      '全部出片40',
      '做同款67',
      '其他出片29',
    ])
    for (const name of ['SD2.5', 'kling-3', '未记录', 'HappyWan Prime', '其余模型'])
      expect(section.getByText(name)).toBeVisible()
    expect(section.queryByText(/^(HappyWan|SD2\.5 Flash)$/)).toBeNull()
  })

  it('页面开着走过 UTC+8 零点，工具栏日期与请求的时间窗一起换到新的一天', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-17T15:59:59Z'))
    const sinces: string[] = []
    server.use(
      http.get('*/api/audit/overview', ({ request }) => {
        sinces.push(new URL(request.url).searchParams.get('since') ?? '')
        return HttpResponse.json(overviewFixture())
      }),
    )
    await renderWithProviders(
      <OverviewPanel
        nameOf={() => undefined}
        onRangeChange={() => {}}
        range={{ preset: 'today' }}
      />,
    )
    expect(await screen.findByRole('button', { name: '自定义时间范围：12月17日' })).toBeVisible()
    await waitFor(() => expect(sinces).toEqual(['2026-12-16T16:00:00.000Z']))

    // 只假 Date：组件里真实的定时器按假时钟排到零点，改时间后下一次触发就翻到新的一天
    vi.setSystemTime(new Date('2026-12-17T16:00:01Z'))
    expect(
      await screen.findByRole('button', { name: '自定义时间范围：12月18日' }, { timeout: 3000 }),
    ).toBeVisible()
    await waitFor(() => expect(sinces.at(-1)).toBe('2026-12-17T16:00:00.000Z'))
  })
})

describe('DetailsPanel', () => {
  it('按人前端排序空值置底、不在名单自动清空；执行列表分页、排序清游标、键盘展开与异常提示', async () => {
    const people = [
      personFixture('he.huan', { attemptsPerShot: null, deliveries: 9 }),
      personFixture('lin.xia', { attemptsPerShot: 2, deliveries: 5 }),
      personFixture('zhou.ye', { attemptsPerShot: 1.2, deliveries: 8 }),
    ]
    const exec = executionFixture({
      anomalies: ['retry', 'stuck', 'spend', 'task_stuck'],
      shots: [
        { attempts: 1, oneTake: true, shot: 1 },
        { attempts: 8, oneTake: false, shot: 4 },
      ],
      taskTitle: '儿童雨靴',
      title: '秋季新品短片',
    })
    const thresholds = {
      retryAtLeast: 4,
      spendTimes: 5,
      spendTokens: 2_500_000,
      stuckHours: 2,
      taskConversations: 6,
    }
    const reqs = serveDetails(
      (q) =>
        q.get('cursor') === null
          ? executionsPageFixture([exec, executionFixture()], {
              flagged: 3,
              nextCursor: `${q.get('sort')}:p2`,
              thresholds,
              total: 3,
            })
          : executionsPageFixture([executionFixture()], { flagged: 3, thresholds, total: 3 }),
      people,
    )
    const viewport = stubIntersectionObserver()
    const user = userEvent.setup()
    const onUser = vi.fn()
    const { router } = await renderWithProviders(<DetailsHarness onUser={onUser} />)
    await waitFor(() => expect(onUser).toHaveBeenCalledWith(null))

    const pTable = await screen.findByRole('table', { name: '按人' })
    const order = () =>
      bodyRows(pTable).map((r) => people.find((p) => within(r).queryByText(p.userName))?.userName)
    expect(order()).toEqual(['he.huan', 'zhou.ye', 'lin.xia'])
    await user.click(btn('每镜出片次数', pTable))
    expect(order()).toEqual(['lin.xia', 'zhou.ye', 'he.huan'])
    await user.click(btn('每镜出片次数', pTable))
    expect(order()).toEqual(['zhou.ye', 'lin.xia', 'he.huan'])

    const table = await screen.findByRole('table', { name: '按任务执行次数' })
    expect(screen.getByText('共 3 次 · 3 次有异常')).toBeVisible()
    await viewport.scroll(true)
    await waitFor(() => expect(bodyRows(table)).toHaveLength(3))
    expect(reqs.at(-1)?.get('cursor')).toBe('start:p2')
    await viewport.scroll(false)

    const row = screen.getByRole('row', { name: /秋季新品短片/ })
    for (const pat of [/2 小时/, /5 倍/, /6 段/, /4 次及以上/])
      expect(within(row).getByRole('img', { name: pat })).toBeVisible()

    row.focus()
    await user.keyboard('{Enter}')
    expect(
      within(screen.getByRole('list', { name: '镜头带' })).getByRole('listitem', {
        name: /一次通过/,
      }),
    ).toBeVisible()
    await user.keyboard(' ')
    expect(row).toHaveAttribute('aria-expanded', 'false')

    await user.click(btn('运行时长', table))
    await waitFor(() => expect(reqs.at(-1)?.get('sort')).toBe('cycle'))
    expect(reqs.at(-1)?.has('cursor')).toBe(false)
    await user.click(within(screen.getByRole('row', { name: /秋季新品短片/ })).getByRole('link'))
    await waitFor(() => expect(router.state.location.pathname).toBe(`/c/${exec.conversationId}`))
  })
})
