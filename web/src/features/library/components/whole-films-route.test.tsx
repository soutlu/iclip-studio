import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { stubIntersectionObserver } from '@/testing/intersection-observer'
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
const delivery: DeliveryFilmCard = {
  deliveredAt: '2026-10-14T09:00:00Z',
  durationMs: 15_000,
  fileName: 'SBLS2407M-TikTok-15s-A.mp4',
  id: 'fa010003-0000-4000-8000-000000000001',
  sizeBytes: Math.round(38.6 * 1024 * 1024),
  source: 'delivery',
  taskId: 'fa010004-0000-4000-8000-000000000001',
  taskNumber: 10001,
  title: '20261129-Q4-SBLS2407M-TikTok-10001-US',
  url: 'https://media.test/delivery-a.mp4',
  userName: 'producer',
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
    fireEvent.change(screen.getByRole('textbox', { name: '搜索成片标题' }), {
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

  it('交付卡：#编号与文件名、来源需求单、无版本与打开对话、按文件名下载，与导出卡互相翻看', async () => {
    stubIntersectionObserver()
    server.use(
      http.get('*/api/library/whole-films', () =>
        HttpResponse.json({ items: [film, delivery], nextCursor: null, total: 2 }),
      ),
      http.get(
        delivery.url,
        () => new HttpResponse(new Uint8Array([1]), { headers: { 'Content-Type': 'video/mp4' } }),
      ),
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

    const card = await screen.findByRole('article', { name: delivery.title ?? '' })
    expect(within(card).getByText('#10001')).toBeVisible()
    expect(within(card).getByText(delivery.fileName)).toHaveAttribute('title', delivery.fileName)
    expect(within(card).queryByText(/^V\d+$/)).toBeNull()
    await user.click(btn(`查看成片：${delivery.title}`, card))
    expect(opened).toEqual([delivery.id])

    const dlg = screen.getByRole('dialog', { name: delivery.title ?? '' })
    expect(within(dlg).getByText(`${delivery.fileName} · 0:15 · 38.6 MB`)).toBeVisible()
    expect(within(dlg).getByRole('link', { name: '需求单 #10001' })).toHaveAttribute(
      'href',
      `/tasks?task=${delivery.taskId}`,
    )
    expect(within(dlg).queryByRole('group', { name: '成片版本' })).toBeNull()
    expect(within(dlg).queryByRole('button', { name: '打开来源任务' })).toBeNull()
    expect(btn('下一条', dlg)).toBeDisabled()
    await user.click(btn('下载视频', dlg))
    await waitFor(() => expect(saved).toEqual([delivery.fileName]))

    await user.click(btn('上一条', dlg))
    expect(opened).toEqual([delivery.id, film.id])
    const exported = screen.getByRole('dialog', { name: '秋日成片' })
    expect(within(exported).getByRole('group', { name: '成片版本' })).toBeVisible()
    expect(btn('打开来源任务', exported)).toBeVisible()
    expect(within(exported).queryByRole('link', { name: /需求单/ })).toBeNull()
    await user.click(btn('下一条', exported))
    expect(screen.getByRole('dialog', { name: delivery.title ?? '' })).toBeVisible()
  })
})
