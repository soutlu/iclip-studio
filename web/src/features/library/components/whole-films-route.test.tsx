import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { stubIntersectionObserver } from '@/testing/intersection-observer'
import { addMockPublication } from '@/testing/mocks/publications'
import { server } from '@/testing/mocks/server'
import { renderWithProviders } from '@/testing/render'
import { stubScrollViewport } from '@/testing/scroll-viewport'
import {
  DEFAULT_WHOLE_FILM_SCOPE,
  type DeliveryFilmCard,
  type ExportFilmCard,
} from '../whole-films.api'
import { WholeFilmsRoute } from './whole-films-route'

const ver = (n: number) => ({
  finishedAt: `2026-10-14T10:00:0${n}Z`,
  jobId: `fa010001-0000-4000-8000-${String(n).padStart(12, '0')}`,
  outputUrl: `https://media.test/film-${n}.mp4`,
  userName: 'writer',
})
const film: ExportFilmCard = {
  canOpenConversation: true,
  conversationId: 'fa010002-0000-4000-8000-000000000001',
  face: ver(2),
  id: 'fa010002-0000-4000-8000-000000000001',
  source: 'export',
  title: '秋日成片',
  userName: 'tester',
  versions: [ver(1), ver(2)],
}
const second: ExportFilmCard = {
  ...film,
  conversationId: 'fa010002-0000-4000-8000-000000000002',
  id: 'fa010002-0000-4000-8000-000000000002',
  title: '第二条成片',
  userName: 'Paged.Owner',
}
const TASK_TITLE = '20261129_SBLS2407M_TikTok_10001_US'
type DeliveryVersion = DeliveryFilmCard['versions'][number]
/** 需求单的第 `n` 版；被撤回的版本不进卡，所以版本号可能不连续。 */
const take = (n: number, extra: Partial<DeliveryVersion> = {}): DeliveryVersion => ({
  deliveredAt: `2026-10-1${n}T09:00:00Z`,
  deliveryId: `fa010003-0000-4000-8000-00000000000${n}`,
  durationMs: 15_000,
  fileName: `${TASK_TITLE}_V${n}.mp4`,
  outcome: null,
  sizeBytes: Math.round(38.6 * 1024 * 1024),
  url: `https://media.test/delivery-v${n}.mp4`,
  userName: 'producer',
  version: n,
  ...extra,
})
const delivery: DeliveryFilmCard = {
  face: take(3),
  id: 'fa010004-0000-4000-8000-000000000001',
  source: 'delivery',
  taskId: 'fa010004-0000-4000-8000-000000000001',
  taskNumber: 10001,
  title: TASK_TITLE,
  userName: 'producer',
  versions: [
    take(1, { durationMs: null, outcome: 'changes_requested', sizeBytes: 2048, userName: 'early' }),
    take(3),
  ],
}
const btn = (name: string | RegExp, s?: HTMLElement) =>
  (s ? within(s) : screen).getByRole('button', { name })

function Harness({
  initialFilm = null,
  onFilm,
}: {
  initialFilm?: string | null
  onFilm?: (id: string | null) => void
}) {
  const [scope, setScope] = useState(DEFAULT_WHOLE_FILM_SCOPE)
  const [filmId, setFilmId] = useState(initialFilm)
  return (
    <WholeFilmsRoute
      filmId={filmId}
      myUserName="tester"
      onFilmChange={(id) => {
        onFilm?.(id)
        setFilmId(id)
      }}
      onScopeChange={(next) => {
        setScope(next)
        setFilmId(null)
      }}
      scope={scope}
      tabs={null}
    />
  )
}

beforeEach(() => stubScrollViewport({ role: 'main', name: '资料库' }, { width: 1200, height: 900 }))
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('WholeFilmsRoute', () => {
  it('V1 下载打点、无画幅/脚本/做同款、作者与标题筛选、深链 503 重试及非法响应报错', async () => {
    stubIntersectionObserver()
    const [events, queries] = [[] as unknown[], [] as URLSearchParams[]]
    let failNext = true
    server.use(
      http.get('*/api/library/whole-films/authors', () =>
        HttpResponse.json({ items: [{ count: 1, userName: 'OnlyFilm.Owner' }] }),
      ),
      http.get('*/api/library/whole-films', ({ request }) => {
        const q = new URL(request.url).searchParams
        queries.push(q)
        if (q.get('userName') === 'OnlyFilm.Owner') {
          return HttpResponse.json({
            items: [{ ...film, title: '未加载作者成片', userName: 'OnlyFilm.Owner' }],
            nextCursor: null,
            total: 1,
          })
        }
        if (!q.has('cursor'))
          return HttpResponse.json({ items: [film], nextCursor: 'next', total: 2 })
        return failNext
          ? HttpResponse.json({ detail: '下一页暂不可用' }, { status: 503 })
          : HttpResponse.json({ items: [second], nextCursor: null, total: null })
      }),
      http.post('*/api/tracking/events', async ({ request }) => {
        events.push(await request.json())
        return new HttpResponse(null, { status: 204 })
      }),
      http.get(
        'https://media.test/film-1.mp4',
        () => new HttpResponse(new Uint8Array([1]), { headers: { 'Content-Type': 'video/mp4' } }),
      ),
    )
    const user = userEvent.setup()
    const v1 = await renderWithProviders(<Harness initialFilm={second.id} />)
    const err = await screen.findByRole('dialog', { name: '成片详情' })
    expect(await within(err).findByRole('alert')).toHaveTextContent('下一页暂不可用')
    failNext = false
    await user.click(btn('重新加载', err))
    expect(await screen.findByRole('dialog', { name: '第二条成片' })).toBeVisible()
    await user.keyboard('{Escape}')

    const card = await screen.findByRole('article', { name: '秋日成片' })
    expect(within(card).getByText('V2')).toBeVisible()
    expect(screen.queryByRole('radiogroup', { name: '画幅' })).toBeNull()
    await user.click(btn('查看成片：秋日成片', card))
    const dlg = screen.getByRole('dialog', { name: '秋日成片' })
    expect(within(dlg).queryByText('脚本')).toBeNull()
    expect(within(dlg).queryByRole('button', { name: '做同款' })).toBeNull()
    await user.click(btn('V1', dlg))
    await user.click(btn('下载视频', dlg))
    await waitFor(() => expect(events).toEqual([{ jobId: ver(1).jobId, name: 'video.downloaded' }]))
    await user.keyboard('{Escape}')

    await user.click(btn('人：人'))
    await user.click(
      within(await screen.findByRole('dialog', { name: '选择人' })).getByRole('option', {
        name: /OnlyFilm\.Owner/,
      }),
    )
    expect(await screen.findByRole('article', { name: '未加载作者成片' })).toBeVisible()
    fireEvent.change(screen.getByRole('textbox', { name: '搜索成片' }), {
      target: { value: '秋日' },
    })
    await waitFor(() => expect(queries.at(-1)?.get('q')).toBe('秋日'))
    v1.unmount()

    server.use(
      http.get('*/api/library/whole-films', () =>
        HttpResponse.json({ items: [{ title: '缺版' }], nextCursor: null, total: 1 }),
      ),
    )
    await renderWithProviders(<Harness />)
    expect(await screen.findByRole('alert')).toBeVisible()
  })

  it('交付卡：#编号与最新版本、最新文件名；查看层默认最新一版，切到较早一版后视频、文件名、状态、作者与下载跟着换；来源需求单，与导出卡互相翻看', async () => {
    stubIntersectionObserver()
    const [v1, v3] = delivery.versions
    if (v1 === undefined || v3 === undefined) throw new Error('缺版本')
    const media = () =>
      new HttpResponse(new Uint8Array([1]), { headers: { 'Content-Type': 'video/mp4' } })
    server.use(
      http.get('*/api/library/whole-films', () =>
        HttpResponse.json({ items: [film, delivery], nextCursor: null, total: 2 }),
      ),
      http.get(v1.url, media),
      http.get(v3.url, media),
    )
    vi.stubGlobal(
      'URL',
      class extends URL {
        static override createObjectURL = () => 'blob:http://localhost/delivery'
        static override revokeObjectURL() {}
      },
    )
    const saved: string[] = []
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      saved.push(this.download)
    })
    const opened: (string | null)[] = []
    const user = userEvent.setup()
    await renderWithProviders(<Harness onFilm={(id) => opened.push(id)} />)

    const card = await screen.findByRole('article', { name: TASK_TITLE })
    expect(within(card).getByText('#10001 · V3')).toBeVisible()
    expect(within(card).getByText(v3.fileName)).toHaveAttribute('title', v3.fileName)
    await user.click(btn(`查看成片：${TASK_TITLE}`, card))
    expect(opened).toEqual([delivery.id])

    const dlg = screen.getByRole('dialog', { name: TASK_TITLE })
    const player = () => within(dlg).getByLabelText(TASK_TITLE, { selector: 'video' })
    const versions = within(dlg).getByRole('group', { name: '成片版本' })
    // 版本按钮写真实版本号，被撤回的 V2 不在其中
    expect(
      within(versions)
        .getAllByRole('button')
        .map((one) => one.textContent),
    ).toEqual(['V1', 'V3'])
    expect(btn('V3', versions)).toHaveAttribute('aria-pressed', 'true')
    expect(player()).toHaveAttribute('src', v3.url)
    expect(within(dlg).getByText(`${v3.fileName} · 0:15 · 38.6 MB`)).toBeVisible()
    expect(within(dlg).getByText('待验收')).toBeVisible()
    expect(within(dlg).getByRole('link', { name: '需求单 #10001' })).toHaveAttribute(
      'href',
      `/tasks?task=${delivery.taskId}`,
    )
    expect(within(dlg).queryByRole('button', { name: '打开来源任务' })).toBeNull()
    expect(btn('下一条', dlg)).toBeDisabled()

    await user.click(btn('V1', versions))
    expect(btn('V1', versions)).toHaveAttribute('aria-pressed', 'true')
    expect(player()).toHaveAttribute('src', v1.url)
    expect(within(dlg).getByText(`${v1.fileName} · 2 KB`)).toBeVisible()
    expect(within(dlg).getByText('有修改意见')).toBeVisible()
    expect(within(dlg).queryByText('待验收')).toBeNull()
    expect(within(dlg).getByText('early')).toBeVisible()
    await user.click(btn('下载视频', dlg))
    await waitFor(() => expect(saved).toEqual([v1.fileName]))

    await user.click(btn('上一条', dlg))
    expect(opened).toEqual([delivery.id, film.id])
    const exported = screen.getByRole('dialog', { name: '秋日成片' })
    expect(within(exported).getByRole('group', { name: '成片版本' })).toBeVisible()
    expect(btn('打开来源任务', exported)).toBeVisible()
    expect(within(exported).queryByRole('link', { name: /需求单/ })).toBeNull()
    await user.click(btn('下一条', exported))
    expect(screen.getByRole('dialog', { name: TASK_TITLE })).toBeVisible()
  })

  it('已发布的交付卡：一页的交付卡一次取发布记录，卡上写播放数，查看层显示账号、文案、八项数据与打开链接', async () => {
    stubIntersectionObserver()
    // 验收通过的一定是最新一版，只有它能发布
    const face = take(3, { outcome: 'accepted' })
    const accepted: DeliveryFilmCard = {
      ...delivery,
      face,
      versions: [...delivery.versions.slice(0, 1), face],
    }
    const unpublished: DeliveryFilmCard = {
      ...delivery,
      face: take(5),
      id: 'fa010004-0000-4000-8000-000000000002',
      taskId: 'fa010004-0000-4000-8000-000000000002',
      versions: [take(5)],
    }
    const publication = addMockPublication(
      {
        caption: 'Easy on, sharp all day. #loafers',
        deliveryId: face.deliveryId,
        externalUrl: 'https://social.example.test/p/1',
        publishedAt: '2026-12-16T09:27:32Z',
        status: 'published',
        taskId: accepted.taskId,
      },
      [
        {
          capturedAt: '2026-12-17T06:31:32Z',
          day: '2026-12-17',
          values: {
            averageTimeWatched: 8.8,
            comments: 86,
            engagementRate: 10.1,
            reactions: 1032,
            totalTimeWatched: 1830,
            views: 12_480,
          },
        },
      ],
    )
    const asked: string[][] = []
    server.events.on('request:start', ({ request }) => {
      const url = new URL(request.url)
      if (url.pathname.endsWith('/publications')) {
        asked.push(url.searchParams.getAll('deliveryId'))
      }
    })
    server.use(
      http.get('*/api/library/whole-films', () =>
        HttpResponse.json({ items: [film, accepted, unpublished], nextCursor: null, total: 3 }),
      ),
    )
    const opened = vi.spyOn(window, 'open').mockReturnValue(null)
    const user = userEvent.setup()
    await renderWithProviders(<Harness />)

    const cards = await screen.findAllByRole('article', { name: TASK_TITLE })
    const [published, other] = cards
    if (published === undefined || other === undefined) throw new Error('缺交付卡')
    expect(await within(published).findByLabelText('TikTok 播放 12,480')).toHaveTextContent('1.2万')
    expect(within(other).queryByLabelText(/播放/)).toBeNull()
    expect(asked).toEqual([[face.deliveryId, unpublished.face.deliveryId]])

    await user.click(btn(`查看成片：${TASK_TITLE}`, published))
    const dlg = screen.getByRole('dialog', { name: TASK_TITLE })
    expect(within(dlg).getByText('已验收')).toBeVisible()
    const panel = within(dlg).getByRole('group', { name: '发布情况' })
    expect(within(panel).getByText(publication.account)).toBeVisible()
    expect(within(panel).getByText(/^已发布 · /)).toBeVisible()
    expect(within(panel).getByText(publication.caption)).toBeVisible()
    const data = within(panel).getByRole('group', { name: '发布数据' })
    expect(Array.from(data.children, (cell) => cell.textContent)).toEqual([
      '播放12,480',
      '点赞1,032',
      '评论86',
      '分享暂无',
      '触达暂无',
      '互动率10.1%',
      '总观看时长30.5 小时',
      '平均观看时长8.8 秒',
    ])
    expect(within(panel).getByText('播放趋势')).toBeVisible()
    expect(within(panel).getByRole('radio', { name: '14 天' })).toBeChecked()
    expect(within(panel).getByText(/^更新于 /)).toBeVisible()

    await user.click(btn('在 TikTok 打开', dlg))
    expect(opened).toHaveBeenCalledWith(
      'https://social.example.test/p/1',
      '_blank',
      'noopener,noreferrer',
    )

    // 发布情况跟着版本走：较早一版没有发布
    await user.click(btn('V1', within(dlg).getByRole('group', { name: '成片版本' })))
    expect(within(dlg).queryByRole('group', { name: '发布情况' })).toBeNull()
    expect(within(dlg).queryByRole('button', { name: '在 TikTok 打开' })).toBeNull()

    // 翻到相邻的交付卡，回到它自己的最新一版
    await user.click(btn('下一条', dlg))
    const next = screen.getByRole('dialog', { name: TASK_TITLE })
    const nextVersions = within(next).getByRole('group', { name: '成片版本' })
    expect(btn('V5', nextVersions)).toHaveAttribute('aria-pressed', 'true')
    expect(within(next).getByText(`${unpublished.face.fileName} · 0:15 · 38.6 MB`)).toBeVisible()
  })
})
