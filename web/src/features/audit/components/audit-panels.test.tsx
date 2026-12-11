import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { useState } from 'react'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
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

beforeAll(() => vi.stubEnv('TZ', 'America/New_York'))
afterAll(() => vi.unstubAllEnvs())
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
    const finalKey = screen.getByText('最终出片长度')
    expect(finalKey).toHaveTextContent('1 分钟')
    expect(screen.getByText('废片长度')).toHaveTextContent('30 秒')
    const lengthBar = finalKey.parentElement?.previousElementSibling
    const widths = Array.from(lengthBar?.children ?? [], (part) =>
      Number.parseFloat((part as HTMLElement).style.width),
    )
    expect(widths).toHaveLength(2)
    expect(widths[0]).toBeCloseTo((60 / 90) * 100)
    expect(widths[1]).toBeCloseTo((30 / 90) * 100)
    full.unmount()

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

  it('做同款一节对照做同款与全部的出片条数、占比、每镜头重试次数及差值', async () => {
    await renderOverview(
      overviewFixture({
        current: { attemptsPerShot: 1.6, completedVideos: 40, shots: 25 },
        sameStyle: {
          current: { attemptsPerShot: 1.2, completedVideos: 10, shots: 8 },
          previous: { completedVideos: 8 },
        },
      }),
    )
    const section = screen.getByRole('region', { name: '做同款' })
    const cellsOf = (name: string) =>
      within(within(section).getByRole('row', { name: new RegExp(`^${name}`) })).getAllByRole(
        'cell',
      )
    expect(
      within(section).getByText('所选时间范围内做同款出片 10 条，占全部出片 25%'),
    ).toBeVisible()
    const [, videos, allVideos, videosVersus, videosDelta] = cellsOf('出片条数')
    expect(videos).toHaveTextContent('10 条')
    expect(allVideos).toHaveTextContent('40 条')
    expect(videosVersus).toHaveTextContent('占 25%')
    expect(videosDelta).toHaveTextContent('升25%')
    const [, attempts, allAttempts, attemptsVersus] = cellsOf('每镜头重试次数')
    expect(attempts).toHaveTextContent('1.2 次')
    expect(allAttempts).toHaveTextContent('1.6 次')
    expect(attemptsVersus).toHaveTextContent('少 0.4 次')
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
    await user.click(btn('每镜头重试次数', pTable))
    expect(order()).toEqual(['lin.xia', 'zhou.ye', 'he.huan'])
    await user.click(btn('每镜头重试次数', pTable))
    expect(order()).toEqual(['zhou.ye', 'lin.xia', 'he.huan'])

    const table = await screen.findByRole('table', { name: '按任务执行次数' })
    expect(screen.getByText('共 3 次 · 3 次有异常')).toBeVisible()
    await viewport.scroll(true)
    await waitFor(() => expect(bodyRows(table)).toHaveLength(3))
    expect(reqs.at(-1)?.get('cursor')).toBe('start:p2')
    await viewport.scroll(false)

    const row = screen.getByRole('row', { name: /秋季新品短片/ })
    for (const pat of [/2 小时/, /5 倍/, /6 段/])
      expect(within(row).getByRole('img', { name: pat })).toBeVisible()
    await user.hover(within(row).getByRole('img', { name: /4 次及以上/ }))
    expect(await screen.findByRole('tooltip')).toHaveTextContent('单镜成功生成 4 次及以上')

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
