import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { pasteTextIntoComposer } from '@/testing/editor'
import { stubIntersectionObserver } from '@/testing/intersection-observer'
import { loginAs, mockAuthUser } from '@/testing/mocks/handlers'
import { server } from '@/testing/mocks/server'
import { finishFrameLoads } from '@/testing/timeline-frames'
import * as VE from '@/testing/video-editor'
import { Frames } from '../editing/timeline'
import type { GenerationJob } from '../storyboard.api'
import { draftStorageKey } from './use-draft'

const { FIX, ui } = VE
const files = vi.hoisted(() => new Map<string, { keyframes: number[]; duration: number }>())
const audio = vi.hoisted(() => ({ opened: [] as string[], held: new Map<string, Promise<null>>() }))

vi.mock('mediabunny', async () => {
  const { createMediaReaderMock } = await import('@/testing/media-reader')
  return createMediaReaderMock(files, (url) => {
    audio.opened.push(url)
    return audio.held.get(url) ?? Promise.resolve(null)
  })
})

beforeEach(() => VE.setupVideoEditorEnv(files))
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  files.clear()
  audio.held.clear()
  audio.opened.length = 0
})

const PART_1 = '镜头 3–4 的编辑片段 · 第 1 段 · 1.0 秒'
const shotsOnly = (nos: readonly number[]) => nos.map((n) => `镜头 ${n} · 1.0 秒 · 原片`)
const parts = (segs: readonly number[]) =>
  segs.map((s) => `镜头 3–4 的编辑片段 · 第 ${s} 段 · 1.0 秒 · 已选用`)
const btn = (el: HTMLElement, name: string | RegExp) => within(el).getByRole('button', { name })

describe('时间线缩略图与波形调度', () => {
  const urlOf = (n: string) => `https://bucket.oss-cn-hangzhou.aliyuncs.com/${n}.mp4`
  const imgs = (el: HTMLElement) => [...el.querySelectorAll('img')]
  const times = (el: HTMLElement) => imgs(el).map((i) => Number(/t_(\d+),/.exec(i.src)?.[1]))

  it('缩略图按宽/可视区排程、并发上限 3 且命中缓存直出', async () => {
    const vp = stubIntersectionObserver()
    for (const [w, vis, n, s, e, exp] of [
      [0, true, 'u', 1, 4, []],
      [600, false, 'o', 1, 4, []],
      [96, true, 'n', 0, 8, [2000, 6000]],
    ] as const) {
      VE.mockRect(w, 40)
      const v = render(<Frames part={{ mediaUrl: urlOf(n), start: s, end: e }} />)
      await vp.scroll(vis)
      expect(times(v.container)).toEqual([...exp])
      v.unmount()
    }
    VE.mockRect(600, 40)
    const seen = urlOf('seen')
    const view = render(<Frames part={{ mediaUrl: seen, start: 1, end: 4 }} />)
    await vp.scroll(true)
    expect(times(view.container)).toEqual([1250, 1750, 2250])
    finishFrameLoads(view.container)
    expect(imgs(view.container)).toHaveLength(6)
    view.unmount()
    await vp.scroll(false)
    expect(
      imgs(render(<Frames part={{ mediaUrl: seen, start: 1, end: 4 }} />).container),
    ).toHaveLength(6)
  })

  it('波形等视频停下后读取并缓存；多文件串行读且失败不堵后续；关键帧失败直接读波形', async () => {
    const silent = async () => within(await ui.timeline()).findAllByText('无声')
    VE.serveChain([])
    const first = await VE.renderEditor()
    await ui.originalTrack()
    expect(audio.opened).toEqual([])
    VE.stopVideoDownload()
    expect((await silent()).length).toBeGreaterThan(0)
    first.rerender(null)
    first.rerender(VE.editorOf())
    expect((await silent()).length).toBeGreaterThan(0)
    expect(audio.opened).toEqual([FIX.rootUrl])
    first.unmount()

    audio.opened.length = 0
    const [sRoot, sEdit] = ['https://example.com/s1.mp4', 'https://example.com/s2.mp4']
    files.set(sRoot, { keyframes: [0, 1, 2], duration: 3 })
    files.set(sEdit, { keyframes: [0, 1], duration: 2 })
    let failFirst = (_e: Error) => {}
    audio.held.set(sRoot, new Promise<null>((_, f) => (failFirst = f)))
    VE.serveChain([
      VE.editSegment({ id: FIX.editId, rangeStartMs: 0, rangeEndMs: 2000, outputUrl: sEdit }),
    ])
    const serial = await VE.renderEditor({ ...VE.root, outputUrl: sRoot })
    await ui.findEditBtn(/第 1 段/)
    VE.stopVideoDownload()
    await waitFor(() => expect(audio.opened).toEqual([sRoot]))
    await act(async () => void (await Promise.resolve()))
    expect(audio.opened).toEqual([sRoot])
    failFirst(new Error('损坏'))
    await waitFor(() => expect(audio.opened).toEqual([sRoot, sEdit]))
    serial.unmount()

    files.delete(FIX.rootUrl)
    VE.serveChain([])
    await VE.renderEditor()
    await waitFor(() => expect(audio.opened).toContain(FIX.rootUrl))
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('视频时长无效，无法分段')
    expect(btn(alert, '重试')).toBeVisible()
  })
})

describe('编辑器视图、原片预览、版本与放大', () => {
  it('剪辑初始态与原片预览：点已关镜头切原片，收起恢复草稿进度，点块退出并暂停播放', async () => {
    VE.storeWholeEdit()
    VE.serveChain([VE.editSegment({ id: FIX.editId })])
    const user = userEvent.setup()
    await VE.renderEditor()
    await waitFor(() => expect(ui.controls()).toHaveTextContent('共 9.0 秒'))
    expect(ui.viewButton('剪辑')).toHaveAttribute('aria-pressed', 'true')
    expect([ui.card(), within(ui.controls()).queryByRole('button', { name: '下载' })]).toEqual([
      null,
      null,
    ])

    await user.click(ui.draftBtn(/第 1 段/))
    expect(ui.stageVideo()).toHaveAttribute('src', FIX.editedUrl)
    await user.click(await ui.shot(4))
    expect(ui.stageVideo()).toHaveAttribute('src', FIX.rootUrl)
    expect(ui.playhead()).toHaveValue('3')
    expect(ui.stageLabel()).toBeVisible()
    expect(screen.getByText('3.0 秒 · 选区 3.0–4.0')).toBeVisible()

    await user.click(btn(ui.openCard(), '收起'))
    expect(ui.stageLabel()).toBeNull()
    expect(ui.playhead()).toHaveValue('2')
    expect(screen.getByRole('button', { name: '展开镜头 4 · 视频生成' })).toBeVisible()

    await user.click(await ui.shot(4))
    await ui.readyToPlay()
    await user.click(ui.playButton())
    await user.click(ui.draftBtn(/第 2 段/))
    expect(ui.stageLabel()).toBeNull()
    expect(ui.playButton()).toBeVisible()
  })

  it('版本视图排序、键盘切版与下载跟踪；合成失败重试；放大预览不走全屏且 Escape 还原焦点', async () => {
    let release = () => {}
    const held = new Promise<void>((r) => (release = r))
    const calls = VE.watchDownloads(async () => (await held, VE.videoFile()))
    const opened = VE.composite({ id: FIX.compositeId })
    const busy = VE.composite({
      id: '4d5e6f70-4444-4444-8444-444444444444',
      finishedAt: null,
      outputUrl: null,
      status: 'submitted',
    })
    VE.serveChain([VE.root, opened, busy])
    const user = userEvent.setup()
    const vView = await VE.renderEditor(opened)
    await waitFor(() => expect(ui.viewButton('版本')).toHaveAttribute('aria-pressed', 'true'))
    expect(await ui.findVersion('V2')).toHaveAttribute('aria-pressed', 'true')
    expect(ui.buttonNames(ui.versionRows())).toEqual(['合成中', 'V2', 'V1 原片'])
    expect(ui.versionButton('合成中')).toBeDisabled()

    const dl = () => btn(ui.controls(), '下载')
    await user.click(dl())
    await waitFor(() => expect(calls).toEqual([FIX.compositeUrl]))
    expect(dl()).toBeDisabled()
    release()
    await waitFor(() => expect(calls).toEqual([FIX.compositeUrl, VE.downloaded(FIX.compositeId)]))

    ui.versionButton('V2').focus()
    await user.keyboard('{ArrowUp}{ArrowDown} ')
    expect(ui.stageVideo()).toHaveAttribute('src', FIX.rootUrl)
    expect(ui.playhead()).toHaveValue('0')
    vView.unmount()

    const reqFs = vi.fn()
    Object.defineProperty(Element.prototype, 'requestFullscreen', {
      configurable: true,
      value: reqFs,
    })
    try {
      VE.serveChain([VE.editSegment({ id: FIX.editId })])
      server.use(
        http.post('*/api/generations/video-composites', () =>
          HttpResponse.json({ detail: '合成服务不可用' }, { status: 503 }),
        ),
      )
      await VE.renderEditor()
      await ui.readyToPlay()
      await user.click(await ui.findEditBtn(/第 1 段/))
      await user.click(ui.composeButton())
      expect(await screen.findByText(/合成服务不可用/)).toBeVisible()
      expect(ui.composeButton()).toBeEnabled()

      ui.stageVideo().currentTime = 1.25
      await user.click(screen.getByRole('button', { name: '放大' }))
      const overlay = screen.getByRole('dialog', { name: '放大预览' })
      expect(within(overlay).getByLabelText<HTMLVideoElement>('视频播放器').currentTime).toBe(1.25)
      expect(within(overlay).queryByRole('button', { name: '放大' })).toBeNull()
      await user.keyboard('{Escape}')
      expect(screen.queryByRole('dialog', { name: '放大预览' })).toBeNull()
      await waitFor(() => expect(screen.getByRole('button', { name: '放大' })).toHaveFocus())
      expect(reqFs).not.toHaveBeenCalled()
    } finally {
      Reflect.deleteProperty(Element.prototype, 'requestFullscreen')
    }
  })
})

describe('草稿编辑、持久化与失败提醒', () => {
  it('选用/取消编辑段、小卡下载重试、非成品无下载与小眼睛开关', async () => {
    let attempts = 0
    const calls = VE.watchDownloads(() =>
      (attempts += 1) === 1 ? new HttpResponse(null, { status: 503 }) : VE.videoFile(),
    )
    VE.serveChain([VE.editSegment({ id: FIX.editId })])
    const user = userEvent.setup()
    await VE.renderEditor()
    await user.click(await ui.findEditBtn(PART_1))

    expect(ui.draftNames()).toEqual([
      ...shotsOnly([1, 2]),
      ...parts([1]),
      ...shotsOnly([5, 6, 7, 8]),
    ])
    expect(ui.shotEye(3)).toHaveAccessibleName('开启镜头 3')
    expect(ui.controls()).toHaveTextContent('共 7.0 秒 · 比原片短 1.0 秒')
    const key = draftStorageKey(FIX.conversation, FIX.rootId)
    const saved = window.localStorage.getItem(key)
    expect(saved).toContain('"kind":"edit"')

    const dl = btn(ui.smallCard('镜头 3–4 的编辑片段'), '下载视频')
    await user.click(dl)
    expect(await screen.findByText('视频下载失败，请重试')).toBeVisible()
    await waitFor(() => expect(dl).not.toHaveAttribute('aria-disabled'))
    await user.click(dl)
    await waitFor(() =>
      expect(calls).toEqual([FIX.editedUrl, FIX.editedUrl, VE.downloaded(FIX.editId)]),
    )
    expect(window.localStorage.getItem(key)).toBe(saved)

    await user.click(ui.block(PART_1))
    expect(screen.queryByRole('region', { name: '镜头 3–4 的编辑片段' })).toBeNull()
    await user.click(ui.draftBtn('镜头 2 · 1.0 秒 · 原片'))
    expect(ui.buttonNames(ui.smallCard('镜头 2'))).toEqual(['关闭'])
    await user.click(ui.partEye(/第 1 段/))
    await user.click(ui.shotEye(4))
    expect(ui.draftNames()).toEqual([
      ...shotsOnly([1, 2]),
      ...parts([1]),
      ...shotsOnly([4, 5, 6, 7, 8]),
    ])
  })

  it('修剪把手松手/丢捕获落盘、Delete 复原与 Alt+方向键重排合成', async () => {
    VE.mockRect(800)
    let segments: unknown
    server.use(
      http.post('*/api/generations/video-composites', async ({ request }) => {
        segments = ((await request.clone().json()) as { segments: unknown }).segments
      }),
    )
    VE.serveChain([])
    const user = userEvent.setup()
    const key = draftStorageKey(FIX.conversation, FIX.rootId)
    await VE.renderEditor()
    await ui.originalTrack()
    const shot2 = () => ui.draftBtn('镜头 2 · 1.0 秒 · 原片')
    await user.click(shot2())
    window.localStorage.removeItem(key)

    const start = ui.dragSlider('裁剪开头', 1, 100, 140)
    await waitFor(() => expect(ui.controls()).toHaveTextContent('00:01.40 / 00:08.00'))
    expect(window.localStorage.getItem(key)).toBeNull()
    fireEvent.pointerUp(start, { pointerId: 1 })
    await waitFor(() => expect(ui.controls()).toHaveTextContent('共 7.6 秒 · 比原片短 0.4 秒'))
    const afterStart = window.localStorage.getItem(key)

    const end = ui.dragSlider('裁剪结尾', 2, 160, 150)
    expect(window.localStorage.getItem(key)).toBe(afterStart)
    fireEvent.lostPointerCapture(end, { pointerId: 2 })
    await waitFor(() => expect(ui.controls()).toHaveTextContent('共 7.5 秒'))
    expect(window.localStorage.getItem(key)).not.toBe(afterStart)

    await user.keyboard('{Delete}')
    expect(ui.shotEye(2)).toHaveAccessibleName('开启镜头 2')
    await user.click(ui.shotEye(2))
    await user.click(shot2())
    await user.keyboard('{Alt>}{ArrowRight}{/Alt}')
    expect(ui.draftNames()).toEqual(shotsOnly([1, 3, 2, 4, 5, 6, 7, 8]))
    await waitFor(() => expect(shot2()).toHaveFocus())
    await user.click(ui.composeButton())
    await waitFor(() => expect(segments).toHaveLength(4))
  })

  it('编辑段转完成、加载中保护草稿、无法读取与存储写满告警', async () => {
    let chain: GenerationJob[] = [
      VE.editSegment({ id: FIX.editId, status: 'submitted', outputUrl: null, durationMs: null }),
    ]
    VE.serveJobs(() => chain)
    const user = userEvent.setup()
    const runView = await VE.renderEditor()
    await user.click(await ui.findEditBtn('镜头 3–4 · 生成中'))
    expect(ui.buttonNames(ui.smallCard('镜头 3–4 · 正在生成'))).toEqual(['关闭'])
    chain = [VE.editSegment({ id: FIX.editId })]
    await act(() => runView.queryClient.invalidateQueries())
    await waitFor(() =>
      expect(screen.queryByRole('region', { name: '镜头 3–4 · 正在生成' })).toBeNull(),
    )
    expect(ui.partEye(PART_1)).toHaveAccessibleName('选用该片段')
    runView.unmount()

    VE.storeWholeEdit()
    const key = draftStorageKey(FIX.conversation, FIX.rootId)
    const stored = window.localStorage.getItem(key)
    let release = () => {}
    const held = new Promise<void>((r) => (release = r))
    server.use(
      http.get('*/api/generations', async ({ request }) => {
        if (new URL(request.url).searchParams.get('rootJobId') !== null) await held
        return HttpResponse.json({ items: [VE.editSegment({ id: FIX.editId })] })
      }),
    )
    const guardView = await VE.renderEditor()
    expect(await screen.findByText('正在读取分段…')).toBeVisible()
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Delete' })
    expect(window.localStorage.getItem(key)).toBe(stored)
    act(() => release())
    await waitFor(() => expect(ui.controls()).toHaveTextContent('共 9.0 秒'))
    guardView.unmount()

    window.localStorage.clear()
    files.delete(FIX.editedUrl)
    VE.serveChain([VE.editSegment({ id: FIX.editId })])
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError')
    })
    await VE.renderEditor()
    await ui.originalTrack()
    expect(await within(ui.editTrack()).findByText('镜头 3–4 · 无法读取')).toBeVisible()
    await user.click(ui.shotEye(2))
    await user.click(ui.shotEye(3))
    expect(await screen.findAllByText(/当前浏览器无法保存草稿/)).toHaveLength(1)
  })

  it('失败提醒：混排与关闭持久化；点击合成/编辑失败切回剪辑并在重提后清除', async () => {
    loginAs(mockAuthUser)
    const sub = { status: 'submitted' as const, outputUrl: null, finishedAt: null }
    const fail = { status: 'failed' as const, outputUrl: null, durationMs: null }
    const compChain: GenerationJob[] = [
      VE.editSegment({ id: FIX.editId }),
      VE.editSegment({
        ...fail,
        id: FIX.secondEditId,
        rangeStartMs: 5000,
        rangeEndMs: 6000,
        errorMessage: '模型超时',
        finishedAt: '2026-09-16T10:07:00Z',
      }),
      VE.composite({
        ...fail,
        id: FIX.compositeId,
        errorMessage: '拼接失败',
        finishedAt: '2026-09-16T10:06:00Z',
        request: { segments: [] },
      }),
    ]
    VE.serveJobs(() => compChain)
    server.use(
      http.post('*/api/generations/video-composites', () => {
        const created = VE.composite({ ...sub, id: '5e6f7081-5555-4555-8555-555555555555' })
        compChain.push(created)
        return HttpResponse.json({ generation: created }, { status: 202 })
      }),
    )
    const user = userEvent.setup()
    const clickNotice = async () =>
      user.click(await within(ui.controls()).findByRole('button', { name: /失败：/ }))

    const first = await VE.renderEditor()
    await ui.originalTrack()
    await waitFor(() => expect(ui.failureNotice()).toHaveTextContent('镜头 6 生成失败：模型超时'))
    expect(ui.controls()).toHaveTextContent('另有 1 条')
    await user.click(btn(ui.controls(), '关闭提醒'))
    expect(ui.failureNotice()).toHaveTextContent('合成失败：拼接失败')
    first.unmount()

    const second = await VE.renderEditor()
    await user.click(await ui.findEditBtn(/第 1 段/))
    await user.click(ui.viewButton('版本'))
    await clickNotice()
    expect(ui.viewButton('剪辑')).toHaveAttribute('aria-pressed', 'true')
    expect(ui.card()).toBeNull()
    await user.click(ui.composeButton())
    await waitFor(() => expect(ui.failureNotice()).toBeNull())
    second.unmount()

    window.localStorage.clear()
    const range = { rangeStartMs: 2000, rangeEndMs: 4000 }
    const editChain: GenerationJob[] = [
      VE.editSegment({ ...fail, ...range, id: FIX.editId, errorMessage: '上游失败' }),
    ]
    VE.serveJobs(() => editChain)
    VE.captureVideoEdits(() => {
      const created = VE.editSegment({ ...sub, ...range, id: FIX.secondEditId })
      editChain.push(created)
      return created
    })
    await VE.renderEditor()
    await ui.originalTrack()
    await user.click(ui.viewButton('版本'))
    await clickNotice()
    expect(screen.getByText('2.0 秒 · 选区 2.0–4.0')).toBeVisible()
    expect(within(ui.openCard()).getByText('上次生成失败：上游失败')).toBeVisible()
    pasteTextIntoComposer(ui.requestBox(), '换成黄昏')
    await waitFor(() => expect(ui.generateButton()).toBeEnabled())
    await user.click(ui.generateButton())
    await waitFor(() => expect(ui.failureNotice()).toBeNull())
  })
})
