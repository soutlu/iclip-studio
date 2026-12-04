import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { stubIntersectionObserver } from '@/testing/intersection-observer'
import { loginAs, mockAuthUser, mockGovernor } from '@/testing/mocks/handlers'
import { resetMockHitCases } from '@/testing/mocks/hit-cases'
import { mockLibraryVersionIds, mockLibraryVideos } from '@/testing/mocks/library'
import { mockTagId } from '@/testing/mocks/library-tags'
import { resetMockReferences } from '@/testing/mocks/references'
import { server } from '@/testing/mocks/server'
import { renderWithProviders } from '@/testing/render'
import { stubScrollViewport } from '@/testing/scroll-viewport'
import { DEFAULT_HIT_CASE_SCOPE, type HitCaseScope } from '../hit-cases.api'
import { HitCasesRoute, type HitCaseTarget } from './hit-cases-route'

const SKATE = '滑板女孩 · 厚底靴街拍'
const SANDALS = '春夏凉鞋合集'
const BEACH = '童鞋海边亲子'

function Harness({
  onTarget,
  onScope,
  initialScope = DEFAULT_HIT_CASE_SCOPE,
}: {
  onTarget?: (t: HitCaseTarget | null) => void
  onScope?: (s: HitCaseScope) => void
  initialScope?: HitCaseScope
}) {
  const [scope, setScope] = useState(initialScope)
  const [target, setTarget] = useState<HitCaseTarget | null>(null)
  return (
    <HitCasesRoute
      cardId={target?.cardId ?? null}
      onHitCaseChange={(next) => {
        onTarget?.(next)
        setTarget(next)
      }}
      onScopeChange={(next) => {
        onScope?.(next)
        setScope(next)
        setTarget(null)
      }}
      scope={scope}
      shareLinkOf={(c, v) => `https://iclip.test/library?video=${c}&version=${v}`}
      tabs={null}
      versionId={target?.jobId ?? null}
    />
  )
}

const faceOf = (title: string) => {
  const v = mockLibraryVideos().find((c) => c.title === title)
  if (!v) throw new Error(title)
  return { cardId: v.id, jobId: v.face.jobId }
}
const minsAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString()
const btn = (name: string | RegExp, s?: HTMLElement) =>
  (s ? within(s) : screen).getByRole('button', { name })

beforeEach(() => stubScrollViewport({ role: 'main', name: '资料库' }, { width: 1200, height: 900 }))
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('HitCasesRoute', () => {
  it('空态引导、排序与打标状态，以及按版本作者/时间/标签组合筛选', async () => {
    loginAs(mockAuthUser)
    resetMockHitCases([])
    const empty = await renderWithProviders(<Harness />)
    expect(await screen.findByText(/暂无爆款素材.*加入爆款素材库/)).toBeVisible()
    empty.unmount()

    const [older] = mockLibraryVersionIds(SKATE)
    if (!older) throw new Error('缺旧版本')
    resetMockHitCases([
      {
        addedAt: minsAgo(1),
        addedBy: 'Nora.Ho',
        jobId: faceOf(SKATE).jobId,
        tagIds: [mockTagId('AMZ')],
      },
      { addedAt: minsAgo(2), jobId: faceOf(BEACH).jobId, tagStatus: 'running' },
      {
        addedAt: minsAgo(3),
        addedBy: mockAuthUser.username,
        jobId: faceOf(SANDALS).jobId,
        tagError: 'timeout',
        tagStatus: 'failed',
      },
      { addedAt: minsAgo(8 * 24 * 60), jobId: older, tagIds: [mockTagId('AMZ')] },
    ])
    const queries: URLSearchParams[] = []
    server.events.on('request:start', ({ request }) => {
      const u = new URL(request.url)
      if (u.pathname.endsWith('/library/hit-cases')) queries.push(u.searchParams)
    })
    const user = userEvent.setup()
    await renderWithProviders(<Harness />)
    await screen.findByText('共 4 条')
    expect(screen.getAllByRole('article').map((c) => c.getAttribute('aria-label'))).toEqual([
      SKATE,
      BEACH,
      SANDALS,
      SKATE,
    ])
    expect(within(screen.getByRole('article', { name: BEACH })).getByText('正在打标')).toBeVisible()
    expect(
      within(screen.getByRole('article', { name: SANDALS })).getByText('打标失败'),
    ).toBeVisible()

    await user.click(screen.getByRole('radio', { name: '我的' }))
    expect(await screen.findByText('找到 2 条')).toBeVisible()
    await user.click(btn('时间：时间'))
    await user.click(screen.getByRole('radio', { name: '近 7 天' }))
    await user.click(btn('平台&渠道：平台&渠道'))
    const popup = within(await screen.findByRole('dialog', { name: '选择平台&渠道' }))
    await user.click(popup.getByRole('checkbox', { name: /^AMZ/ }))
    await waitFor(() => expect(queries.at(-1)?.getAll('tags')).toEqual([mockTagId('AMZ')]))
    expect(queries.at(-1)?.get('userName')).toBe(mockAuthUser.username)
    expect(queries.at(-1)?.has('since')).toBe(true)
    await user.click(popup.getByRole('checkbox', { name: /^AMZ/ }))
    await user.click(popup.getByRole('checkbox', { name: /^TikTok/ }))
    expect(await screen.findByText('暂无匹配的爆款素材，请更换或清除筛选')).toBeVisible()
  })

  it('从爆款打开命中具体版本并跨同卡多版步进；删除已选标签仅清该标签', async () => {
    stubIntersectionObserver()
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined)
    const [, second, third] = mockLibraryVersionIds(SKATE)
    if (!second || !third) throw new Error('至少三版')
    const skateCard = faceOf(SKATE).cardId
    resetMockHitCases([
      { addedAt: minsAgo(1), jobId: second },
      { addedAt: minsAgo(2), jobId: third },
      { addedAt: minsAgo(3), jobId: faceOf(SANDALS).jobId, tagIds: [mockTagId('AMZ')] },
    ])
    const onTarget = vi.fn()
    const user = userEvent.setup()
    const v1 = await renderWithProviders(<Harness onTarget={onTarget} />)
    const [firstCard] = await screen.findAllByRole('article', { name: SKATE })
    await user.click(btn(/查看详情/, firstCard))
    expect(onTarget).toHaveBeenLastCalledWith({ cardId: skateCard, jobId: second })
    const viewer = await screen.findByRole('dialog', { name: SKATE })
    const versions = await within(viewer).findByRole('group', { name: '该镜头组的版本' })
    await waitFor(() =>
      expect(within(versions).getByRole('button', { pressed: true })).toHaveAccessibleName('2'),
    )
    await user.click(within(viewer).getByRole('tab', { name: '爆款素材' }))
    await user.click(await within(viewer).findByRole('button', { name: '移出' }))
    expect(within(viewer).getByRole('group', { name: /移出后标签一并删除/ })).toBeVisible()
    await user.click(btn('下一条', viewer))
    expect(onTarget).toHaveBeenLastCalledWith({ cardId: skateCard, jobId: third })
    const nextViewer = screen.getByRole('dialog')
    expect(await within(nextViewer).findByRole('button', { name: '移出' })).toBeVisible()
    expect(within(nextViewer).queryByRole('group', { name: /移出后标签一并删除/ })).toBeNull()
    await user.click(btn('下一条', screen.getByRole('dialog')))
    expect(await screen.findByRole('dialog', { name: SANDALS })).toBeVisible()
    v1.unmount()

    loginAs(mockGovernor)
    resetMockReferences([])
    const init: HitCaseScope = {
      ...DEFAULT_HIT_CASE_SCOPE,
      range: '7d',
      tags: [mockTagId('AMZ')],
      userName: 'Nora.Ho',
    }
    const onScope = vi.fn()
    await renderWithProviders(<Harness initialScope={init} onScope={onScope} />)
    await screen.findByRole('article', { name: SANDALS })
    await user.click(btn('管理标签'))
    await user.click(btn('管理AMZ'))
    await user.click(await screen.findByRole('menuitem', { name: '删除' }))
    await user.click(btn('删除', await screen.findByRole('dialog', { name: '删除「AMZ」' })))
    await waitFor(() => expect(onScope).toHaveBeenLastCalledWith({ ...init, tags: [] }))
  })
})
