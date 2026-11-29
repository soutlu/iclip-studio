import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { stubIntersectionObserver } from '@/testing/intersection-observer'
import { mockLibraryVersionIds, mockLibraryVideos } from '@/testing/mocks/library'
import { server } from '@/testing/mocks/server'
import { renderWithProviders } from '@/testing/render'
import { stubScrollViewport } from '@/testing/scroll-viewport'
import { DEFAULT_LIBRARY_SCOPE, libraryQueryKeys, type LibraryScope } from '../library.api'
import { LibraryRoute } from './library-route'

const SKATE = '滑板女孩 · 厚底靴街拍'
const SANDALS = '春夏凉鞋合集'
const btn = (name: string | RegExp, s?: HTMLElement) =>
  (s ? within(s) : screen).getByRole('button', { name })
const tab = (name: string, s: HTMLElement) => within(s).getByRole('tab', { name })
const dlg = (name: string) => screen.findByRole('dialog', { name })
const card = (name: string) => screen.findByRole('article', { name })
const playerIn = (v: HTMLElement, t: string) =>
  within(v).getByLabelText<HTMLVideoElement>(t, { selector: 'video' })
const openCard = async (user: ReturnType<typeof userEvent.setup>, title: string) => {
  await user.click(btn(`查看详情：${title}`, await card(title)))
  return dlg(title)
}
const stubMedia = () => {
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined)
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => undefined)
}

function Harness({
  onScope,
  initialVideo = null,
  version = null,
}: {
  onScope?: (s: LibraryScope) => void
  initialVideo?: string | null
  version?: string | null
}) {
  const [scope, setScope] = useState(DEFAULT_LIBRARY_SCOPE)
  const [videoId, setVideoId] = useState(initialVideo)
  return (
    <LibraryRoute
      myUserName="tester"
      onScopeChange={(n) => {
        onScope?.(n)
        setScope(n)
        setVideoId(null)
      }}
      onVideoChange={setVideoId}
      scope={scope}
      shareLinkOf={(id) => `https://iclip.test/library?video=${id}`}
      tabs={null}
      versionId={version}
      videoId={videoId}
    />
  )
}

beforeEach(() => stubScrollViewport({ role: 'main', name: '资料库' }, { width: 1200, height: 900 }))
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('LibraryRoute', () => {
  it('按作者筛选、分页 500 重试与后台刷新协同', async () => {
    stubMedia()
    const queries: URLSearchParams[] = []
    server.events.on('request:start', ({ request }) => {
      const u = new URL(request.url)
      if (u.pathname.endsWith('/library/videos')) queries.push(u.searchParams)
    })
    const onScope = vi.fn()
    const user = userEvent.setup()
    const v1 = await renderWithProviders(<Harness onScope={onScope} />)
    await screen.findAllByRole('article')

    await user.click(screen.getByRole('radio', { name: '我生成的' }))
    await waitFor(() => expect(queries.at(-1)?.get('userName')).toBe('tester'))
    await user.click(screen.getByRole('radio', { name: '全部' }))
    await user.click(btn(/Nora\.Ho/, await card(SANDALS)))
    expect(onScope).toHaveBeenLastCalledWith(expect.objectContaining({ userName: 'Nora.Ho' }))
    v1.unmount()

    const [first, second, third] = mockLibraryVideos()
    let failP2 = true
    let releaseRefresh = () => {}
    const heldRefresh = new Promise<void>((r) => {
      releaseRefresh = r
    })
    let page1Reads = 0
    server.use(
      http.get('*/api/library/videos', async ({ request }) => {
        const c = new URL(request.url).searchParams.get('cursor')
        if (c === null) {
          page1Reads += 1
          if (page1Reads === 2) await heldRefresh
          return HttpResponse.json({ items: [first], nextCursor: 'p2', total: 3 })
        }
        if (c === 'p2' && failP2)
          return HttpResponse.json({ detail: '数据库不可用' }, { status: 500 })
        return c === 'p2'
          ? HttpResponse.json({ items: [second], nextCursor: 'p3', total: null })
          : HttpResponse.json({ items: [third], nextCursor: null, total: null })
      }),
    )
    const viewport = stubIntersectionObserver()
    const { queryClient } = await renderWithProviders(<Harness />)
    await card('跑鞋手持展示')
    void queryClient.invalidateQueries({ queryKey: libraryQueryKeys.videos(DEFAULT_LIBRARY_SCOPE) })
    await waitFor(() => expect(page1Reads).toBe(2))
    const viewer = await openCard(user, '跑鞋手持展示')
    expect(btn('下一条', viewer)).toHaveAttribute('aria-disabled', 'true')
    releaseRefresh()
    await user.keyboard('{Escape}')

    await viewport.scroll(true)
    expect(await screen.findByRole('alert')).toHaveTextContent('数据库不可用')
    failP2 = false
    await user.click(btn('重新加载'))
    await waitFor(() => expect(screen.getAllByRole('article')).toHaveLength(3))
  })

  it('版本深链、镜头定位与镜头组切换、来源权限与外链缺失处理', async () => {
    stubMedia()
    const skate = mockLibraryVideos().find((v) => v.title === SKATE)
    const second = mockLibraryVersionIds(SKATE)[1]
    if (!skate || !second) throw new Error('至少两版')
    const hitReads: string[] = []
    server.events.on('request:start', ({ request }) => {
      const p = new URL(request.url).pathname
      if (p.includes('/library/hit-cases/')) hitReads.push(p.split('/').at(-1) ?? '')
    })
    const user = userEvent.setup()
    const v1 = await renderWithProviders(<Harness initialVideo={skate.id} version={second} />)
    const viewer = await dlg(SKATE)
    const versions = await within(viewer).findByRole('group', { name: '该镜头组的版本' })
    expect(within(versions).getByRole('button', { pressed: true })).toHaveAccessibleName('2')
    await user.click(tab('爆款素材', viewer))
    expect(await within(viewer).findByRole('button', { name: '加入爆款素材库' })).toBeVisible()
    expect(new Set(hitReads)).toEqual(new Set([second]))
    await user.click(tab('脚本', viewer))
    await user.click(btn('镜头 3，1.9 秒起', viewer))
    expect(playerIn(viewer, SKATE).currentTime).toBeCloseTo(1.95)
    v1.unmount()

    const { router, unmount } = await renderWithProviders(<Harness />)
    const own = mockLibraryVideos().find((v) => v.canOpenConversation)
    const shoe = await openCard(user, '跑鞋手持展示')
    await user.click(btn('更多操作', shoe))
    await user.click(await screen.findByRole('menuitem', { name: '打开来源任务' }))
    await waitFor(() => expect(router.state.location.pathname).toBe(`/c/${own?.conversationId}`))
    await user.keyboard('{Escape}')

    const sandals = await openCard(user, SANDALS)
    await user.click(btn('2', await within(sandals).findByRole('group', { name: '镜头组' })))
    await user.click(
      btn('1', await within(sandals).findByRole('group', { name: '该镜头组的版本' })),
    )
    await user.click(tab('参数与来源', sandals))
    expect(within(sandals).getByText('第 1 版', { selector: 'dd' })).toBeVisible()
    expect(within(sandals).queryByText('来源对话')).toBeNull()
    unmount()

    server.use(
      http.get('*/api/library/videos', () =>
        HttpResponse.json({ items: [], nextCursor: null, total: 0 }),
      ),
    )
    await renderWithProviders(<Harness initialVideo={skate.id} />)
    expect(await dlg(SKATE)).toBeVisible()
    cleanup()
    await renderWithProviders(<Harness initialVideo="7a1c0000-0000-4000-8000-00000000ffff" />)
    expect(await within(await dlg('资料库详情')).findByRole('alert')).toHaveTextContent(
      '资料库里没有这条视频',
    )
  })

  it('播放器快进/灯箱同步/参考图拦截、做同款门控与故事板悬停交互', async () => {
    stubMedia()
    const user = userEvent.setup()
    const { router, unmount } = await renderWithProviders(<Harness />)

    await user.click(btn('故事板：4 镜，0:06', await card(SKATE)))
    await user.click(btn('镜头 3，1.9 秒起，打开详情', await dlg('故事板')))
    const viewer = await dlg(SKATE)
    const player = playerIn(viewer, SKATE)
    Object.defineProperty(player, 'duration', { configurable: true, value: 6 })
    fireEvent.loadedMetadata(player)
    expect(player.currentTime).toBeCloseTo(1.95)

    act(() => btn('播放', viewer).focus())
    await user.keyboard('{ArrowRight}')
    expect(player.currentTime).toBe(6)
    player.currentTime = 1.5
    await user.click(btn('放大', viewer))
    const enlarged = playerIn(screen.getByRole('dialog', { name: SKATE }), SKATE)
    fireEvent.loadedMetadata(enlarged)
    expect(enlarged.currentTime).toBe(1.5)
    enlarged.currentTime = 4
    await user.keyboard('{Escape}')
    expect(player.currentTime).toBe(4)
    act(() => viewer.focus())
    await user.keyboard('{ArrowRight}')
    expect(await dlg('童鞋海边亲子')).toBeVisible()
    await user.keyboard('{Escape}')

    const apiCard = await openCard(user, '接口提交')
    await user.click(tab('参数与来源', apiCard))
    await within(apiCard).findByText('第 1 版', { selector: 'dd' })
    await user.click(btn('做同款', apiCard))
    expect(await screen.findByRole('tooltip')).toHaveTextContent('没有可用的制作文件')
    await user.keyboard('{Escape}{Escape}')
    await waitFor(() => expect(apiCard).not.toBeInTheDocument())

    const shoe = await openCard(user, '跑鞋手持展示')
    await user.click(btn('查看参考图 1', shoe))
    await dlg('参考图 1')
    await user.keyboard('{ArrowRight}')
    expect(screen.getByRole('dialog', { name: '参考图 1' })).toBeVisible()
    await user.keyboard('{Escape}')
    await user.click(btn('做同款', shoe))
    expect(router.state.location.pathname).toBe('/')
    expect(router.state.location.search).toHaveProperty('same')
    unmount()

    vi.spyOn(window, 'matchMedia').mockImplementation(
      (q) => ({ matches: q.includes('(hover: hover)'), media: q }) as MediaQueryList,
    )
    await renderWithProviders(<Harness />)
    await user.hover(btn('故事板：4 镜，0:06', await card(SKATE)))
    const pop = await dlg('故事板')
    const third = btn('镜头 3，1.9 秒起，打开详情', pop)
    await user.hover(third)
    expect(pop).toHaveTextContent(/镜头 3.*她把滑板竖抱在身前/)
    const wheel = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 120 })
    third.dispatchEvent(wheel)
    expect(wheel.defaultPrevented).toBe(true)
  })
})
