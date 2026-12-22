import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TabsRoot } from '@/shared/ui/tabs'
import { server } from '@/testing/mocks/server'
import { renderWithProviders } from '@/testing/render'
import { stubScrollViewport } from '@/testing/scroll-viewport'
import { DEFAULT_WHOLE_FILM_SCOPE, type WholeFilm } from '../whole-films.api'
import { HitCasesRoute } from './hit-cases-route'

const filmOf = (
  order: number,
  title: string,
  views: number,
  multiple: number | null,
): WholeFilm => {
  const tail = String(order).padStart(12, '0')
  return {
    deliveredAt: '2026-10-13T09:00:00Z',
    deliveryId: `fa010003-0000-4000-8000-${tail}`,
    durationMs: 15_000,
    fileName: `${title}_V1.mp4`,
    performance: { multiple, views },
    sizeBytes: 2048,
    taskId: `fa010004-0000-4000-8000-${tail}`,
    taskNumber: 10_000 + order,
    title,
    url: `https://media.test/${order}.mp4`,
    userName: 'producer',
    version: 1,
  }
}
const FILMS = [
  filmOf(1, '通勤包', 18_640, 18.64),
  filmOf(2, '乐福鞋', 99_600, 9.96),
  filmOf(3, '芭蕾鞋', 52_400, 5.24),
  filmOf(4, '新账号首发', 244_800, null),
]

function Harness() {
  const [scope, setScope] = useState(DEFAULT_WHOLE_FILM_SCOPE)
  const [filmId, setFilmId] = useState<string | null>(null)
  return (
    <TabsRoot value="hit-cases">
      <HitCasesRoute
        filmId={filmId}
        myUserName="tester"
        onFilmChange={setFilmId}
        onScopeChange={setScope}
        scope={scope}
      />
    </TabsRoot>
  )
}

beforeEach(() => stubScrollViewport({ role: 'main', name: '资料库' }, { width: 1200, height: 900 }))
afterEach(() => {
  vi.unstubAllGlobals()
})

describe('HitCasesRoute', () => {
  it('照接口顺序列出，封面写倍数，没有倍数的不写；打开查看层可翻到下一条', async () => {
    server.use(http.get('*/api/library/hit-cases', () => HttpResponse.json({ items: FILMS })))
    const user = userEvent.setup()
    await renderWithProviders(<Harness />)

    expect(await screen.findByText('共 4 条')).toBeVisible()
    expect(screen.getByText('播放达到账号平时的 5 倍后自动收录')).toBeVisible()
    const cards = screen.getAllByRole('article')
    expect(
      cards.map((card) => [
        card.getAttribute('aria-label'),
        within(card).queryByText(/倍$/)?.textContent ?? null,
      ]),
    ).toEqual([
      ['通勤包', '19 倍'],
      ['乐福鞋', '10 倍'],
      ['芭蕾鞋', '5.2 倍'],
      ['新账号首发', null],
    ])

    await user.click(screen.getByRole('button', { name: '查看成片：芭蕾鞋' }))
    const viewer = screen.getByRole('dialog', { name: '芭蕾鞋' })
    await user.click(within(viewer).getByRole('button', { name: '下一条' }))
    const last = screen.getByRole('dialog', { name: '新账号首发' })
    expect(within(last).queryByRole('button', { name: '下一条' })).toBeNull()
    expect(within(last).getByRole('button', { name: '上一条' })).toBeVisible()
  })

  it('没有素材时说明暂无；按我的、时间与关键词筛选，筛空时提示更换或清除', async () => {
    const queries: URLSearchParams[] = []
    server.use(
      http.get('*/api/library/hit-cases', ({ request }) => {
        queries.push(new URL(request.url).searchParams)
        return HttpResponse.json({ items: [] })
      }),
    )
    const user = userEvent.setup()
    await renderWithProviders(<Harness />)
    expect(await screen.findByText('暂无爆款素材')).toBeVisible()

    await user.click(screen.getByRole('radio', { name: '我的' }))
    expect(await screen.findByText('暂无匹配的爆款素材，请更换关键词或清除筛选')).toBeVisible()
    await user.click(screen.getByRole('button', { name: '时间：时间' }))
    await user.click(screen.getByRole('radio', { name: '近 7 天' }))
    fireEvent.change(screen.getByRole('combobox', { name: '搜索爆款素材' }), {
      target: { value: '凉鞋' },
    })
    await waitFor(() => expect(queries.at(-1)?.get('q')).toBe('凉鞋'))
    expect(queries.at(-1)?.get('userName')).toBe('tester')
    expect(queries.at(-1)?.has('since')).toBe(true)
  })
})
