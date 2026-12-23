import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TabsRoot } from '@/shared/ui/tabs'
import { stubIntersectionObserver } from '@/testing/intersection-observer'
import { addMockPublication } from '@/testing/mocks/publications'
import { server } from '@/testing/mocks/server'
import { renderWithProviders } from '@/testing/render'
import { stubScrollViewport } from '@/testing/scroll-viewport'
import { DEFAULT_WHOLE_FILM_SCOPE, type WholeFilm } from '../whole-films.api'
import { WholeFilmsRoute } from './whole-films-route'

const TITLE = '20261129_SBLS2407M_TikTok_10001_US'
const film: WholeFilm = {
  deliveredAt: '2026-10-13T09:00:00Z',
  deliveryId: 'fa010003-0000-4000-8000-000000000001',
  durationMs: 15_000,
  fileName: `${TITLE}_V3.mp4`,
  performance: { multiple: 12.4, views: 12_480 },
  sizeBytes: Math.round(38.6 * 1024 * 1024),
  taskId: 'fa010004-0000-4000-8000-000000000001',
  taskNumber: 10001,
  title: TITLE,
  url: 'https://media.test/delivery-1.mp4',
  userName: 'producer',
  version: 3,
}
const second: WholeFilm = {
  ...film,
  deliveryId: 'fa010003-0000-4000-8000-000000000002',
  durationMs: null,
  fileName: '第二条_V1.mov',
  performance: null,
  sizeBytes: 2048,
  taskId: 'fa010004-0000-4000-8000-000000000002',
  taskNumber: 10002,
  title: '第二条成片',
  url: 'https://media.test/delivery-2.mp4',
  version: 1,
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
    <TabsRoot value="whole-films">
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
      />
    </TabsRoot>
  )
}

beforeEach(() => stubScrollViewport({ role: 'main', name: '资料库' }, { width: 1200, height: 900 }))
afterEach(() => {
  vi.unstubAllGlobals()
})

describe('WholeFilmsRoute', () => {
  it('深链的成片在后面的页里：接着取页，503 后可重试；按作者与关键词筛选；响应不合约时报错', async () => {
    stubIntersectionObserver()
    const queries: URLSearchParams[] = []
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
    )
    const user = userEvent.setup()
    const v1 = await renderWithProviders(<Harness initialFilm={second.taskId} />)
    const err = await screen.findByRole('dialog', { name: '成片详情' })
    expect(await within(err).findByRole('alert')).toHaveTextContent('下一页暂不可用')
    failNext = false
    await user.click(btn('重新加载', err))
    expect(await screen.findByRole('dialog', { name: '第二条成片' })).toBeVisible()
    await user.keyboard('{Escape}')

    await user.click(screen.getByRole('combobox', { name: '搜索成片' }))
    await user.click(await screen.findByRole('option', { name: 'OnlyFilm.Owner' }))
    expect(await screen.findByRole('article', { name: '未加载作者成片' })).toBeVisible()
    expect(screen.getByText('找到 1 条')).toBeVisible()
    fireEvent.change(screen.getByRole('combobox', { name: '搜索成片' }), {
      target: { value: '秋日' },
    })
    await waitFor(() => expect(queries.at(-1)?.get('q')).toBe('秋日'))
    v1.unmount()

    server.use(
      http.get('*/api/library/whole-films', () =>
        HttpResponse.json({ items: [{ title: '缺字段' }], nextCursor: null, total: 1 }),
      ),
    )
    await renderWithProviders(<Harness />)
    expect(await screen.findByRole('alert')).toBeVisible()
  })

  it('卡片写编号、版本、文件名与播放；查看层给出文件、来源需求单与发布情况，可翻到相邻一条并下载', async () => {
    stubIntersectionObserver()
    const publication = addMockPublication(
      {
        caption: 'Easy on, sharp all day. #loafers',
        deliveryId: film.deliveryId,
        externalUrl: 'https://social.example.test/p/1',
        publishedAt: '2026-12-16T09:27:32Z',
        status: 'published',
        taskId: film.taskId,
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
    server.use(
      http.get('*/api/library/whole-films', () =>
        HttpResponse.json({ items: [film, second], nextCursor: null, total: 2 }),
      ),
    )
    const windowOpen = vi.spyOn(window, 'open').mockReturnValue(null)
    const opened: (string | null)[] = []
    const user = userEvent.setup()
    await renderWithProviders(<Harness onFilm={(id) => opened.push(id)} />)

    const card = await screen.findByRole('article', { name: TITLE })
    expect(within(card).getByText('#10001 · V3')).toBeVisible()
    expect(within(card).getByText(film.fileName)).toBeVisible()
    expect(within(card).getByLabelText('播放 12,480')).toHaveTextContent('1.2万')
    const other = screen.getByRole('article', { name: '第二条成片' })
    expect(within(other).queryByLabelText(/^播放/)).toBeNull()

    await user.click(btn(`查看成片：${TITLE}`, card))
    const dlg = screen.getByRole('dialog', { name: TITLE })
    expect(within(dlg).getByLabelText(TITLE, { selector: 'video' })).toHaveAttribute(
      'src',
      film.url,
    )
    expect(within(dlg).getByText(/^0:15 · 38\.6 MB · V3/)).toBeVisible()
    expect(within(dlg).getByText(film.fileName)).toBeVisible()
    expect(within(dlg).getByText('producer')).toBeVisible()
    expect(within(dlg).getByRole('link', { name: '需求单 #10001' })).toHaveAttribute(
      'href',
      `/tasks?task=${film.taskId}`,
    )
    const panel = await within(dlg).findByRole('group', { name: '发布情况' })
    expect(within(panel).getByText(publication.account)).toBeVisible()
    expect(within(panel).getByText(/^已发布 · /)).toBeVisible()
    expect(within(panel).getByText('播放是账号平时的 12 倍')).toBeVisible()
    expect(within(panel).getByText(publication.caption)).toBeVisible()
    const data = within(panel).getByRole('group', { name: '发布数据' })
    expect(Array.from(data.children, (cell) => cell.textContent)).toEqual([
      '播放1.2万',
      '点赞1,032',
      '评论86',
      '分享暂无',
      '触达暂无',
      '总观看时长30.5小时',
    ])
    expect(panel).toHaveTextContent('互动率10.1%平均观看时长8.8 秒')
    await user.click(btn('在 TikTok 打开', dlg))
    expect(windowOpen).toHaveBeenCalledWith(
      'https://social.example.test/p/1',
      '_blank',
      'noopener,noreferrer',
    )

    expect(within(dlg).queryByRole('button', { name: '上一条' })).toBeNull()
    await user.click(btn('下一条', dlg))
    const next = screen.getByRole('dialog', { name: '第二条成片' })
    expect(within(next).getByText(/^2 KB · V1/)).toBeVisible()
    expect(within(next).getByText('第二条_V1.mov')).toBeVisible()
    expect(within(next).queryByRole('group', { name: '发布情况' })).toBeNull()
    expect(within(next).queryByRole('button', { name: '在 TikTok 打开' })).toBeNull()
    expect(opened).toEqual([film.taskId, second.taskId])
  })
})
