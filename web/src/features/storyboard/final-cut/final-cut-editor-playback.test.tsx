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
  transport,
  twoVideos,
  undoButton,
  waitSaved,
} from '@/testing/final-cut-editor'
import { server } from '@/testing/mocks/server'
import { mockProjectMain, putMockProjectMain } from '@/testing/mocks/whole-film'

vi.mock('mediabunny', async () => (await import('@/testing/final-cut-media')).mediabunnyMock())

beforeEach(setUpEditorCaseWithPlayer)
afterEach(() => {
  window.localStorage.clear()
  tearDownEditorCase()
})

const expectPlayheadShown = (ms: number, label: string) => {
  expect(screen.getByTestId('timeline-playhead')).toHaveStyle({ left: `${ms / 10}px` })
  expect(within(transport()).getByText(label)).toBeVisible()
  expect(progress()).toHaveAttribute('aria-valuetext', `${label} / 00:03.50`)
}
const lastLoadHtml = () => {
  const load = previewPages.latest().commands.findLast((command) => command.type === 'load')
  if (load?.type !== 'load') throw new Error('还没有发过 final-cut')
  return load.html
}

describe('final-cut 编辑器 · 播放与进度同步', () => {
  it('进度条方向键跳播，加素材和撤销后保持位置', async () => {
    putMockProjectMain(CONVERSATION, twoVideos())
    const user = userEvent.setup()
    await openEditor()
    await previewSettled()
    expect(savedVersion()).toBe(1)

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

  it('F 全屏承载预览、播放条与弹出菜单并隔离快捷键，Esc 退出', async () => {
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

  it('预览令牌失败重试、未存改动直推预览、令牌刷新原地换 <base>', async () => {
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
    const { queryClient } = await openEditor()
    const preview = screen.getByRole('region', { name: '预览' })
    expect(await within(preview).findByRole('alert')).toHaveTextContent(/没有配置预览域名/)

    refused = false
    await user.click(within(preview).getByRole('button', { name: '重试' }))
    await previewSettled()
    const page = previewPages.latest()
    const frame = page.frame
    expect(lastLoadHtml()).toContain(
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

    // 刷新令牌只换 <base> 不重建 iframe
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
      expect(lastLoadHtml()).toContain(
        `/api/final-cut/preview/${encodeURIComponent(`${page.token}-renewed`)}/files/`,
      ),
    )
    expect(previewPages.pages).toHaveLength(1)
    expect(screen.getByTitle('final-cut 预览')).toBe(frame)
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

  it('打开续接渲染，支持取消、409 拒绝取消与重新导出', async () => {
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
    await openEditor()
    expect(await screen.findByText('正在渲染 40%')).toBeVisible()

    // 409 拒绝取消保持进度，放行后成功取消并恢复导出按钮
    await user.click(screen.getByRole('button', { name: '取消导出' }))
    expect(await screen.findByText(/正在交给渲染服务/)).toBeVisible()
    rejectCancel = false
    await user.click(screen.getByRole('button', { name: '取消导出' }))
    expect(await screen.findByRole('button', { name: '导出' })).not.toHaveAttribute('aria-disabled')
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

  it('素材读取失败时显示可读说明、不露原始报错，并允许重新导出', async () => {
    serveLatest({ status: 'failed', error: { code: 'media-unreachable', message: 'ECONNRESET' } })
    putMockProjectMain(CONVERSATION, twoVideos())
    await openEditor()
    expect(await screen.findByText(/部分素材读取失败/)).toHaveAttribute('role', 'status')
    expect(screen.queryByText('ECONNRESET', { exact: false })).toBeNull()
    expect(screen.getByRole('button', { name: '导出' })).not.toHaveAttribute('aria-disabled')
  })
})
