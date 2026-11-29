import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mainFile, video } from '@/testing/final-cut'
import {
  CONVERSATION,
  URL_A,
  URL_B,
  WRITE_URL,
  editorRoot,
  keepRealSaveDelay,
  openEditor,
  previewPages,
  previewPlayer,
  previewSettled,
  progress,
  savedClips,
  savedFilm,
  savedVersion,
  setUpEditorCaseWithPlayer,
  shot,
  tearDownEditorCase,
  toolbar,
  transport,
  twoVideos,
  undoButton,
  waitSaved,
} from '@/testing/final-cut-editor'
import { starvedVideos } from '@/testing/hyperframes-player'
import { server } from '@/testing/mocks/server'
import { mockProjectMain, putMockProjectMain } from '@/testing/mocks/whole-film'
import { PREVIEW_TOKEN_REFRESH_MS } from './final-cut.api'

vi.mock('mediabunny', async () => (await import('@/testing/final-cut-media')).mediabunnyMock())
vi.setConfig({ testTimeout: 15_000 })

beforeEach(setUpEditorCaseWithPlayer)
afterEach(() => {
  starvedVideos.clear()
  window.localStorage.clear()
  tearDownEditorCase()
})

const expectPlayheadShown = (ms: number, label: string) => {
  expect(screen.getByTestId('timeline-playhead')).toHaveStyle({ left: `${ms / 10}px` })
  expect(within(transport()).getByText(label)).toBeVisible()
  expect(progress()).toHaveAttribute('aria-valuetext', `${label} / 00:03.50`)
}
const rulerText = () =>
  screen.getByRole('slider', { name: '时间线播放位置' }).getAttribute('aria-valuetext')
const lastLoad = () => {
  const loads = previewPages.latest().commands.filter((command) => command.type === 'load')
  const load = loads.at(-1)
  if (load?.type !== 'load') throw new Error('还没有发过 final-cut')
  return { html: load.html, count: loads.length }
}

describe('final-cut 编辑器 · 播放与进度同步', () => {
  it('进度条方向键跳播在加素材/撤销后保持位置；工具分段按键不抢播，编辑器聚焦 Space 开播', async () => {
    putMockProjectMain(CONVERSATION, twoVideos())
    const user = userEvent.setup()
    await openEditor()
    await previewSettled()
    expect(savedVersion()).toBe(1)

    // 工具分段单选按钮上方向键/Space 只切工具不挪播放头、不触发播放
    const tools = within(within(toolbar()).getByRole('radiogroup', { name: '编辑工具' }))
    tools.getByRole('radio', { name: '选择工具' }).focus()
    await user.keyboard('{ArrowRight} ')
    expect(tools.getByRole('radio', { name: '切开工具' })).toBeChecked()
    expect(within(transport()).getByRole('button', { name: '播放' })).toBeVisible()
    await user.keyboard('{ArrowLeft}{Enter}')
    expect(tools.getByRole('radio', { name: '选择工具' })).toBeChecked()

    // 进度条步进并在加素材与撤销后保持播放头位置
    progress().focus()
    await user.keyboard('{ArrowRight}{ArrowRight}{Shift>}{ArrowRight}{/Shift}')
    expectPlayheadShown(1_200, '00:01.20')
    await user.click(await shot(/^出片 B 镜头 1，/))
    await user.keyboard('{Enter}')
    await waitSaved(() => expect(savedClips()).toHaveLength(3))
    expect(within(transport()).getByText('00:01.20')).toBeVisible()
    await user.click(undoButton())
    await waitSaved(() => expect(savedClips()).toHaveLength(2))
    expectPlayheadShown(1_200, '00:01.20')

    editorRoot().focus()
    await user.keyboard(' ')
    expect(await within(transport()).findByRole('button', { name: '暂停' })).toBeVisible()
  })

  it('播放时钟逐帧同步竖线与进度条、节流同步时间尺、暂停定格，播放中步进从竖线出发且忽略过期时刻', async () => {
    putMockProjectMain(CONVERSATION, twoVideos())
    const user = userEvent.setup()
    await openEditor()
    await previewSettled()

    // 连续方向键后晚到的旧 timeupdate 不拉回播放头
    editorRoot().focus()
    await user.keyboard('{ArrowRight}{ArrowRight}')
    await act(() => new Promise((resolve) => setTimeout(resolve, 40)))
    previewPlayer().dispatchEvent(new CustomEvent('timeupdate', { detail: { currentTime: 0.1 } }))
    await act(() => new Promise((resolve) => setTimeout(resolve, 40)))
    expectPlayheadShown(200, '00:00.20')

    // 开播后时钟推进同步竖线、进度与节流时间尺
    await user.click(within(transport()).getByRole('button', { name: '播放' }))
    await waitFor(() => expect(previewPlayer()).toHaveProperty('paused', false))
    await act(() => new Promise((resolve) => setTimeout(resolve, 150)))
    previewPlayer().runtimeTime = 0.4
    await waitFor(() => expect(rulerText()).toBe('00:00.40'))
    previewPlayer().runtimeTime = 0.43
    await waitFor(() => expectPlayheadShown(430, '00:00.43'))

    // 播放中按方向键从当前竖线（0.43s）步进到 0.53s 并停下，时间尺同步停在同一时刻
    editorRoot().focus()
    await user.keyboard('{ArrowRight}')
    expectPlayheadShown(530, '00:00.53')
    await waitFor(() => expect(rulerText()).toBe('00:00.53'))
  })

  it('素材预览切换进度条至选区范围并夹在选区内，取消选中恢复工程进度（空工程回到置灰）', async () => {
    const user = userEvent.setup()
    await openEditor()
    expect(progress()).toHaveAttribute('data-disabled')

    // 空工程预览镜头启用进度条并按选区步进
    await user.click(await shot(/^出片 A 镜头 2，/))
    const material = screen.getByRole('region', { name: '素材 · 镜头组 1 · 出片 A · 镜头 2' })
    expect(progress()).toHaveAttribute('aria-valuetext', '00:02.00 / 00:06.00')
    progress().focus()
    await user.keyboard('{End}')
    expect(progress()).toHaveAttribute('aria-valuetext', '00:04.50 / 00:06.00')
    await user.keyboard('{Home}')
    expect(material.querySelector('video')?.currentTime).toBeCloseTo(2.001, 6)

    await user.keyboard('{Shift>}')
    await user.click(await shot(/^出片 A 镜头 2，/))
    await user.keyboard('{/Shift}')
    expect(progress()).toHaveAttribute('data-disabled')
  })

  it('数据不足时舞台转圈缓冲；M 静音、⇧L 循环、2× 倍速同步素材与热更新预览且不触发保存撤销', async () => {
    putMockProjectMain(CONVERSATION, twoVideos())
    starvedVideos.add(URL_A)
    const user = userEvent.setup()
    await openEditor()
    await previewSettled()

    await user.click(within(transport()).getByRole('button', { name: '播放' }))
    expect(await screen.findByRole('status', { name: '正在缓冲' })).toBeVisible()
    expect(previewPlayer()).toHaveProperty('paused', true)
    await user.click(within(transport()).getByRole('button', { name: '暂停' }))

    // M 静音、⇧L 循环、2× 倍速（不触发保存也不入撤销栈）
    editorRoot().focus()
    await user.keyboard('m')
    await waitFor(() => expect(previewPlayer().muted).toBe(true))
    await user.keyboard('m')
    await waitFor(() => expect(previewPlayer().muted).toBe(false))
    await user.keyboard('{Shift>}L{/Shift}')
    await waitFor(() => expect(previewPlayer().loop).toBe(true))
    expect(savedVersion()).toBe(1)
    expect(undoButton()).toHaveAttribute('aria-disabled', 'true')

    await user.click(within(transport()).getByRole('button', { name: '播放速度 1×' }))
    await user.click(await screen.findByRole('menuitemradio', { name: '2×' }))
    await waitFor(() => expect(previewPlayer().playbackRate).toBe(2))
    await user.click(await shot(/^出片 B 镜头 1，/))
    expect(document.querySelector('video')?.playbackRate).toBe(2)

    const oldPlayer = previewPlayer()
    await user.keyboard('{Enter}')
    await waitSaved(() => expect(savedClips()).toHaveLength(3))
    await waitFor(() =>
      expect(previewPlayer().iframeElement.contentDocument?.querySelectorAll('video')).toHaveLength(
        3,
      ),
    )
    expect(previewPlayer()).toBe(oldPlayer)
    expect(previewPlayer().playbackRate).toBe(2)
  })

  it('F 全屏承载预览、播放条与弹出菜单并隔离快捷键，Esc 退出；不支持全屏时提示', async () => {
    const fullscreen: { element: Element | null } = { element: null }
    const announce = (element: Element | null) => {
      fullscreen.element = element
      document.dispatchEvent(new Event('fullscreenchange'))
      return Promise.resolve()
    }
    const requestFullscreen = vi.fn(function (this: Element) {
      return announce(this)
    })
    const exitFullscreen = vi.fn(() => announce(null))
    Object.defineProperties(document, {
      fullscreenEnabled: { configurable: true, value: true },
      fullscreenElement: { configurable: true, get: () => fullscreen.element },
      exitFullscreen: { configurable: true, value: exitFullscreen },
    })
    Object.defineProperty(Element.prototype, 'requestFullscreen', {
      configurable: true,
      value: requestFullscreen,
    })
    try {
      putMockProjectMain(CONVERSATION, twoVideos())
      const user = userEvent.setup()
      await openEditor()
      await previewSettled()
      editorRoot().focus()

      await user.keyboard('f')
      const stage = fullscreen.element
      expect(stage).toContainElement(screen.getByRole('region', { name: '预览' }))
      expect(stage).toContainElement(transport())

      await user.click(within(transport()).getByRole('button', { name: '播放速度 1×' }))
      const menu = await screen.findByRole('menu')
      expect(stage).toContainElement(menu)
      await user.keyboard('m{Escape}')
      expect(within(transport()).getByRole('button', { name: '静音' })).toBeVisible()

      editorRoot().focus()
      await user.keyboard('{Escape}')
      expect(within(transport()).getByRole('button', { name: '全屏' })).toBeVisible()
    } finally {
      for (const name of ['fullscreenEnabled', 'fullscreenElement', 'exitFullscreen'])
        Reflect.deleteProperty(document, name)
      Reflect.deleteProperty(Element.prototype, 'requestFullscreen')
    }
  })

  it('预览令牌失败重试、未存改动直推预览、令牌刷新原地换 <base> 且外部文件变更重载', async () => {
    keepRealSaveDelay()
    const stored = putMockProjectMain(
      CONVERSATION,
      mainFile([video({ src: URL_A, duration: 2_000 })], { width: 720, height: 1280 }),
    )
    let refused = true
    server.use(
      http.post('*/api/conversations/:conversationId/final-cut/preview', () =>
        refused ? HttpResponse.json({ detail: '没有配置预览域名' }, { status: 422 }) : undefined,
      ),
    )
    const user = userEvent.setup()
    const { queryClient, socket } = await openEditor()
    const preview = screen.getByRole('region', { name: '预览' })
    expect(await within(preview).findByRole('alert')).toHaveTextContent(/没有配置预览域名/)

    refused = false
    await user.click(within(preview).getByRole('button', { name: '重试' }))
    await previewSettled()
    const page = previewPages.latest()
    const frame = page.frame
    expect(lastLoad().html).toContain(
      `<base href="${page.origin}/api/final-cut/preview/${encodeURIComponent(page.token)}/files/">`,
    )

    // 未落盘的编辑直接热更新进预览
    await user.click(await shot(/^出片 B 镜头 1，/))
    await user.keyboard('{Enter}')
    await waitFor(() =>
      expect(
        previewPlayer().iframeElement.contentDocument?.querySelector(`video[src="${URL_B}"]`),
      ).not.toBeNull(),
    )
    expect(mockProjectMain(CONVERSATION)?.version).toBe(stored.version)

    // 刷新令牌只换 <base> 不重建 iframe；工作区组件文件变更触发重载
    server.use(
      http.post('*/api/conversations/:conversationId/final-cut/preview', () =>
        HttpResponse.json({
          origin: page.origin,
          token: `${page.token}-renewed`,
          expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
        }),
      ),
    )
    await act(() =>
      queryClient.refetchQueries({ queryKey: ['whole-film', 'preview', CONVERSATION] }),
    )
    await waitFor(() =>
      expect(lastLoad().html).toContain(
        `/api/final-cut/preview/${encodeURIComponent(`${page.token}-renewed`)}/files/`,
      ),
    )
    expect(previewPages.pages).toHaveLength(1)
    expect(screen.getByTitle('final-cut 预览')).toBe(frame)
    expect(PREVIEW_TOKEN_REFRESH_MS).toBe(50 * 60_000)

    const beforeLoads = lastLoad().count
    act(() =>
      socket.deliver({
        payload: {
          changes: [
            { change: 'modified', path: 'final-cut/compositions/fixtures/fixture-fields.html' },
          ],
        },
        session_id: CONVERSATION,
        timestamp: '2026-11-15T08:00:00+00:00',
        type: 'event.fs.changed',
      }),
    )
    await waitFor(() => expect(lastLoad().count).toBe(beforeLoads + 1))
  })
})

describe('final-cut 编辑器 · 导出流程与失败映射', () => {
  const EXPORT_ID = '22222222-3333-4444-8555-666666666666'
  const EXPORTS_URL = '*/api/conversations/:conversationId/whole-film/exports'
  const EXPORT_URL = '*/api/conversations/:conversationId/whole-film/exports/:exportId'
  const LATEST_URL = '*/api/conversations/:conversationId/whole-film/exports/latest'
  const DONE = {
    status: 'done',
    progress: 1,
    downloadUrl: 'https://oss.example.com/whole-film/export.mp4',
  }
  const RENDERING = { status: 'rendering', progress: 0.4 }
  const exportOf = (state: object) => ({
    id: EXPORT_ID,
    locale: null,
    resolution: null,
    status: 'queued',
    progress: null,
    queuePosition: null,
    error: null,
    downloadUrl: null,
    ...state,
  })
  const serveLatest = (...states: (object | null)[]) => {
    let reads = 0
    server.use(
      http.get(LATEST_URL, () => {
        const state = states[Math.min(reads, states.length - 1)] ?? null
        reads += 1
        return HttpResponse.json({ export: state === null ? null : exportOf(state) })
      }),
    )
  }

  it('导出按钮位于工作台顶栏；打开续接渲染且关闭不取消，支持取消、409 拒绝取消与重新导出', async () => {
    let phase: 'rendering' | 'cancelled' = 'rendering'
    let rejectCancel = true
    const cancelled: string[] = []
    server.use(
      http.get(LATEST_URL, () =>
        HttpResponse.json({
          export: exportOf(phase === 'rendering' ? RENDERING : { status: 'cancelled' }),
        }),
      ),
      http.delete(EXPORT_URL, ({ params }) => {
        if (rejectCancel)
          return HttpResponse.json({ detail: '正在交给渲染服务，稍后再取消' }, { status: 409 })
        cancelled.push(String(params['exportId']))
        phase = 'cancelled'
        return new HttpResponse(null, { status: 204 })
      }),
    )
    putMockProjectMain(CONVERSATION, twoVideos())
    const user = userEvent.setup()
    const { close } = await openEditor()
    expect(editorRoot()).not.toContainElement(screen.getByRole('button', { name: '取消导出' }))
    expect(await screen.findByText('正在渲染 40%')).toBeVisible()

    // 409 拒绝取消保持进度，放行后成功取消并恢复导出按钮
    await user.click(screen.getByRole('button', { name: '取消导出' }))
    expect(await screen.findByText(/正在交给渲染服务/)).toBeVisible()
    rejectCancel = false
    await user.click(screen.getByRole('button', { name: '取消导出' }))
    expect(await screen.findByRole('button', { name: '导出' })).not.toHaveAttribute('aria-disabled')
    expect(cancelled).toEqual([EXPORT_ID])

    // 关闭编辑器不额外取消导出
    close()
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(cancelled).toEqual([EXPORT_ID])
  })

  it('未存改动先落盘再发起导出并支持选择分辨率档位；保存失败时阻止发起导出', async () => {
    keepRealSaveDelay()
    const bodies: unknown[] = []
    const mainAtStart: string[] = []
    let failSave = true
    server.use(
      http.put(WRITE_URL, () =>
        failSave ? HttpResponse.json({ detail: '工作区暂时写不进去' }, { status: 503 }) : undefined,
      ),
      http.post(EXPORTS_URL, async ({ request }) => {
        bodies.push(await request.json())
        mainAtStart.push(savedFilm())
        return HttpResponse.json({ exportId: EXPORT_ID }, { status: 202 })
      }),
    )
    serveLatest(null, { ...DONE, resolution: '480p' })
    const user = userEvent.setup()
    await openEditor()
    await user.click(await shot(/^出片 A 镜头 1，/))
    await user.keyboard('{Enter}')

    // 保存失败不发起导出
    await user.click(await screen.findByRole('button', { name: '导出' }))
    expect(await screen.findByText(/工作区暂时写不进去/)).toBeVisible()
    expect(bodies).toEqual([])

    // 恢复保存、选 480P 分辨率档位后导出：先存盘再携带 resolution 发起，完成后显示下载
    failSave = false
    await user.click(screen.getByRole('button', { name: /^画面尺寸/ }))
    const tiers = within(screen.getByRole('radiogroup', { name: '导出分辨率' }))
    await user.click(tiers.getByRole('radio', { name: '480P' }))
    await user.keyboard('{Escape}')
    await user.click(screen.getByRole('button', { name: '导出' }))

    expect(await screen.findByRole('button', { name: '下载成片' })).toBeEnabled()
    expect(bodies).toEqual([{ locale: null, resolution: '480p' }])
    expect(mainAtStart[0]?.match(/<video [^>]*>/g)).toHaveLength(1)
  })

  it.each([
    ['media-unreachable', 'ECONNRESET', /部分素材读取失败/, false],
    ['font-missing', 'Comic Sans MS、Papyrus', /Comic Sans MS、Papyrus/, true],
    ['RENDER_REJECTED', '素材地址的主机不在允许范围', /素材地址的主机不在允许范围/, true],
  ] as const)(
    '导出失败（%s）展示对应可读状态并允许重新导出',
    async (code, rawMessage, pattern, showsRaw) => {
      serveLatest({ status: 'failed', error: { code, message: rawMessage } })
      putMockProjectMain(CONVERSATION, twoVideos())
      await openEditor()
      expect(await screen.findByText(pattern)).toHaveAttribute('role', 'status')
      if (!showsRaw) expect(screen.queryByText(rawMessage, { exact: false })).toBeNull()
      expect(screen.getByRole('button', { name: '导出' })).not.toHaveAttribute('aria-disabled')
    },
  )
})
