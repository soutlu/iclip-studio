import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { pasteTextIntoComposer } from '@/testing/editor'
import { stubIntersectionObserver } from '@/testing/intersection-observer'
import { loginAs, mockAuthUser } from '@/testing/mocks/handlers'
import { server } from '@/testing/mocks/server'
import { finishFrameLoads } from '@/testing/timeline-frames'
import {
  block,
  buttonNames,
  card,
  composite,
  COMPOSITE_ID,
  COMPOSITE_URL,
  composeButton,
  controls,
  downloaded,
  draftNames,
  draftTrack,
  EDIT_ID,
  EDITED_URL,
  editSegment,
  editTrack,
  editorOf,
  findVersion,
  generateButton,
  openCard,
  originalTrack,
  OTHER_URL,
  playButton,
  playhead,
  readyToPlay,
  renderEditor,
  requestBox,
  root,
  ROOT_ID,
  ROOT_URL,
  serveChain,
  setupVideoEditorEnv,
  shot,
  stopVideoDownload,
  storeWholeEdit,
  timeline,
  versionButton,
  versionRows,
  videoFile,
  viewButton,
  watchDownloads,
} from '@/testing/video-editor'
import { VIDEO_MODELS } from '@/testing/video-models'
import { Frames } from '../editing/timeline'

const files = vi.hoisted(() => new Map<string, { keyframes: number[]; duration: number }>())
type HeldRead = {
  promise: Promise<null>
  resolve: (track: null) => void
  reject: (cause: Error) => void
}
const audioReads = vi.hoisted(() => ({
  opened: [] as string[],
  held: new Map<string, HeldRead>(),
}))

vi.mock('mediabunny', async () => {
  const { createMediaReaderMock } = await import('@/testing/media-reader')
  return createMediaReaderMock(files, (url) => {
    audioReads.opened.push(url)
    return audioReads.held.get(url)?.promise ?? Promise.resolve(null)
  })
})

beforeEach(() => setupVideoEditorEnv(files))

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  files.clear()
  for (const held of audioReads.held.values()) held.resolve(null)
  audioReads.held.clear()
  audioReads.opened.length = 0
})

describe('时间线缩略图布局与可视区接入', () => {
  const mediaOf = (name: string) => `https://bucket.oss-cn-hangzhou.aliyuncs.com/${name}.mp4`
  const timesOf = (images: readonly HTMLImageElement[]) =>
    images.map((image) => Number(/t_(\d+),/.exec(image.getAttribute('src') ?? '')?.[1]))
  const framesOf = (mediaUrl: string, start = 1, end = 4) => (
    <Frames part={{ mediaUrl, start, end }} />
  )
  const imagesIn = (container: HTMLElement) => [...container.querySelectorAll('img')]
  const layOut = (width: number) =>
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      bottom: 40,
      height: 40,
      left: 0,
      right: width,
      top: 0,
      width,
      x: 0,
      y: 0,
    } as DOMRect)

  beforeEach(() => {
    layOut(600)
  })

  it('画得窄时拉大间隔、两头不在整格上取段内、无宽度或不在可视区时不请求', async () => {
    const viewport = stubIntersectionObserver()
    layOut(0)
    const unsized = render(framesOf(mediaOf('unsized')))
    await viewport.scroll(true)
    expect(imagesIn(unsized.container)).toEqual([])
    unsized.unmount()

    layOut(600)
    const outside = render(framesOf(mediaOf('outside')))
    await viewport.scroll(false)
    expect(imagesIn(outside.container)).toEqual([])
    outside.unmount()

    layOut(96)
    const narrow = render(framesOf(mediaOf('narrow'), 0, 8))
    await viewport.scroll(true)
    expect(timesOf(imagesIn(narrow.container))).toEqual([2000, 6000])
    narrow.unmount()

    layOut(56)
    const edges = render(framesOf(mediaOf('edges'), 3.2, 5))
    await viewport.scroll(true)
    expect(timesOf(imagesIn(edges.container))).toEqual([3500, 4500])
  })

  it('进入可视区后按上限 3 张排队，加载过的帧再次挂载直接显示', async () => {
    const viewport = stubIntersectionObserver()
    const media = mediaOf('seen-limit')
    const view = render(framesOf(media))
    await viewport.scroll(true)
    expect(timesOf(imagesIn(view.container))).toEqual([1250, 1750, 2250])

    finishFrameLoads(view.container)
    expect(imagesIn(view.container)).toHaveLength(6)
    view.unmount()

    await viewport.scroll(false)
    const again = render(framesOf(media))
    expect(imagesIn(again.container)).toHaveLength(6)
  })
})

describe('波形等视频停止下载再读', () => {
  const silentMarks = async () => within(await timeline()).findAllByText('无声')
  const hold = (url: string) => {
    let resolve: HeldRead['resolve'] = () => {}
    let reject: HeldRead['reject'] = () => {}
    const promise = new Promise<null>((onResolve, onReject) => {
      resolve = onResolve
      reject = onReject
    })
    const held = { promise, resolve, reject }
    audioReads.held.set(url, held)
    return held
  }

  it('视频下载中不读波形，停止下载后才读', async () => {
    serveChain([])
    await renderEditor()
    await originalTrack()
    expect(audioReads.opened).toEqual([])
    expect(within(await timeline()).queryByText('无声')).toBeNull()

    stopVideoDownload()
    expect((await silentMarks()).length).toBeGreaterThan(0)
    expect(audioReads.opened).toEqual([ROOT_URL])
  })

  it('读过的波形再次打开时直接显示，不等视频也不重读', async () => {
    serveChain([])
    const view = await renderEditor()
    await originalTrack()
    stopVideoDownload()
    await silentMarks()

    view.rerender(null)
    view.rerender(editorOf())
    expect((await silentMarks()).length).toBeGreaterThan(0)
    expect(audioReads.opened).toEqual([ROOT_URL])
  })

  it.each([
    { outcome: '读完', finish: (held: HeldRead) => held.resolve(null) },
    { outcome: '读失败', finish: (held: HeldRead) => held.reject(new Error('文件损坏')) },
  ])('同一时间只读一个文件，前一个 $outcome 后才读下一个', async ({ finish }) => {
    const held = hold(ROOT_URL)
    serveChain([editSegment({ id: EDIT_ID })])
    await renderEditor()
    await originalTrack()
    await within(editTrack()).findByRole('button', { name: /第 1 段/ })

    stopVideoDownload()
    await waitFor(() => expect(audioReads.opened).toEqual([ROOT_URL]))
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)))
    expect(audioReads.opened).toEqual([ROOT_URL])

    finish(held)
    await waitFor(() => expect(audioReads.opened).toEqual([ROOT_URL, EDITED_URL]))
  })

  const expectKeyframeFailureShown = async () => {
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('视频时长无效，无法分段')
    expect(within(alert).getByRole('button', { name: '重试' })).toBeVisible()
    expect(screen.queryByText('正在读取视频信息…')).toBeNull()
  }

  it('剪辑视图读不到原片关键帧：舞台没有视频可等，直接读波形，仍有失败提示', async () => {
    files.delete(ROOT_URL)
    serveChain([])
    await renderEditor()
    await waitFor(() => expect(audioReads.opened).toEqual([ROOT_URL]))
    await expectKeyframeFailureShown()
  })

  it('版本视图读不到这一版的关键帧：舞台没有视频可等，直接读波形，仍有失败提示', async () => {
    const opened = composite({ id: COMPOSITE_ID })
    files.delete(COMPOSITE_URL)
    serveChain([root, opened])
    await renderEditor(opened)
    await waitFor(() => expect(audioReads.opened).toContain(COMPOSITE_URL))
    await expectKeyframeFailureShown()
  })
})

describe('VideoEditor', () => {
  it.each([
    {
      name: '默认项能编辑但不在首位时用默认项',
      models: { default: 'wan3.0-video', items: ['vendor-a-seedance-2-5', 'wan3.0-video'] },
      editless: undefined,
      expected: 'wan3.0-video',
    },
    {
      name: '默认项不能编辑时退到第一个能编辑的',
      models: {
        default: 'vendor-a-seedance-2-5-flash',
        items: ['wan3.0-video', 'vendor-a-seedance-2-5-flash', 'vendor-a-seedance-2-5'],
      },
      editless: 'vendor-a-seedance-2-5-flash',
      expected: 'wan3.0-video',
    },
  ])('编辑模型：$name', async ({ models, editless, expected }) => {
    server.use(
      http.get('*/api/generations/video-models', () =>
        HttpResponse.json({
          ...VIDEO_MODELS,
          ...models,
          clipModels: models.items.flatMap((id) =>
            VIDEO_MODELS.clipModels
              .filter((model) => model.id === id)
              .map((model) => (model.id === editless ? { ...model, edit: null } : model)),
          ),
        }),
      ),
    )
    serveChain([])
    const user = userEvent.setup()
    await renderEditor()
    await user.click(await shot(2))

    await waitFor(() =>
      expect(within(openCard()).getByRole('button', { name: '编辑模型' })).toHaveTextContent(
        expected,
      ),
    )
  })

  it('模型清单读不到时卡里给出重新加载入口，点了再拉一次', async () => {
    let requests = 0
    server.use(
      http.get('*/api/generations/video-models', () => {
        requests += 1
        return HttpResponse.json({ detail: '模型清单读不到' }, { status: 500 })
      }),
    )
    serveChain([])
    const user = userEvent.setup()
    await renderEditor()
    await user.click(await shot(2))

    expect(await within(openCard()).findByText(/模型清单读不到/)).toBeVisible()
    await user.click(within(openCard()).getByRole('button', { name: '重新加载模型' }))

    await waitFor(() => expect(requests).toBe(2))
  })

  it('从原片打开是剪辑：原片轨按关键帧分镜头，没有音轨写「无声」；编辑轨第一行都是占位；没选时没有卡', async () => {
    serveChain([])
    await renderEditor()

    expect(viewButton('剪辑')).toHaveAttribute('aria-pressed', 'true')
    expect(
      within(await originalTrack()).getAllByRole('button', { name: /^镜头 \d ·/ }),
    ).toHaveLength(8)
    expect(draftNames()).toHaveLength(8)
    stopVideoDownload()
    expect((await within(await timeline()).findAllByText('无声')).length).toBeGreaterThan(0)
    expect(within(editTrack()).getAllByRole('button', { name: /^生成镜头 \d$/ })).toHaveLength(8)
    expect(card()).toBeNull()
    expect(screen.queryByRole('group', { name: '视频版本' })).toBeNull()
    expect(controls()).toHaveTextContent('共 8.0 秒')
    expect(composeButton()).toHaveTextContent('合成新版本')
    expect(composeButton()).toBeDisabled()
    expect(within(controls()).queryByRole('button', { name: '下载' })).toBeNull()
  })

  it('在合成上做的编辑段不在编辑轨上；区间对不上镜头的也在，名字按碰到的镜头叫', async () => {
    serveChain([
      editSegment({ sourceJobId: COMPOSITE_ID }),
      editSegment({ rangeStartMs: 1500, rangeEndMs: 2500, outputUrl: OTHER_URL }),
    ])
    await renderEditor()
    await originalTrack()
    expect(
      await within(editTrack()).findByRole('button', { name: '镜头 2–3 的编辑片段 · 1.5 秒' }),
    ).toBeVisible()
    expect(within(editTrack()).getAllByRole('button', { name: /的编辑片段/ })).toHaveLength(1)
  })
})

describe('原片预览', () => {
  const stageVideo = () => screen.getByLabelText('视频播放器')
  const stageLabel = () => screen.queryByText(/^原片 · 镜头/)
  const draftBlock = (name: RegExp) => within(draftTrack()).getByRole('button', { name })

  it('选中已关掉的镜头：舞台放原片、停在选区开头，时间按原片，左上角注明镜头与选区', async () => {
    storeWholeEdit()
    serveChain([editSegment({ id: EDIT_ID })])
    const user = userEvent.setup()
    await renderEditor()
    await waitFor(() => expect(controls()).toHaveTextContent('共 9.0 秒'))
    await user.click(draftBlock(/第 1 段/))
    expect(stageVideo()).toHaveAttribute('src', EDITED_URL)
    expect(stageLabel()).toBeNull()

    await user.click(await shot(4))
    expect(stageVideo()).toHaveAttribute('src', ROOT_URL)
    expect(playhead()).toHaveValue('3')
    expect(controls()).toHaveTextContent('00:03.00 / 00:08.00')
    expect(controls()).toHaveTextContent('共 9.0 秒 · 比原片长 1.0 秒')
    expect(stageLabel()).toBeVisible()
    expect(screen.getByText('3.0 秒 · 选区 3.0–4.0')).toBeVisible()
  })

  it('点卡片 ✕、点标尺、选草稿块都回到草稿预览，标签消失；✕ 时播放头回到原来的合成时间', async () => {
    storeWholeEdit()
    serveChain([editSegment({ id: EDIT_ID })])
    const user = userEvent.setup()
    await renderEditor()
    await waitFor(() => expect(controls()).toHaveTextContent('共 9.0 秒'))
    await user.click(draftBlock(/第 1 段/))
    await user.click(await shot(4))
    expect(stageLabel()).toBeVisible()

    await user.click(within(openCard()).getByRole('button', { name: '收起' }))
    expect(stageLabel()).toBeNull()
    expect(stageVideo()).toHaveAttribute('src', EDITED_URL)
    expect(playhead()).toHaveValue('2')
    expect(controls()).toHaveTextContent('00:02.00 / 00:09.00')
    expect(await shot(4)).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: '展开镜头 4 · 视频生成' })).toBeVisible()

    await user.click(await shot(4))
    expect(stageLabel()).toBeVisible()
    fireEvent.change(playhead(), { target: { value: '4.5' } })
    expect(stageLabel()).toBeNull()
    expect(stageVideo()).toHaveAttribute('src', EDITED_URL)
    expect(controls()).toHaveTextContent('00:04.50 / 00:09.00')
    expect(await shot(4)).toHaveAttribute('aria-pressed', 'true')

    await user.click(await shot(4))
    expect(stageLabel()).toBeVisible()
    await user.click(draftBlock(/第 2 段/))
    expect(stageLabel()).toBeNull()
    expect(playhead()).toHaveValue('3')
    expect(controls()).toHaveTextContent('00:03.00 / 00:09.00')

    await user.click(await shot(4))
    expect(stageLabel()).toBeVisible()
    await user.click(block('镜头 3–4 的编辑片段 · 第 3 段 · 1.0 秒'))
    expect(stageLabel()).toBeNull()
    expect(controls()).toHaveTextContent('00:03.00 / 00:08.00')
  })

  it('两种预览切换时正在播放的停下', async () => {
    serveChain([])
    const user = userEvent.setup()
    await renderEditor()
    await user.click(await shot(2))
    await readyToPlay()
    await user.click(playButton())
    expect(screen.getByRole('button', { name: '暂停' })).toBeVisible()
    await user.click(within(draftTrack()).getByRole('button', { name: '镜头 5 · 1.0 秒 · 原片' }))
    expect(stageLabel()).toBeNull()
    expect(playButton()).toBeVisible()

    await user.click(playButton())
    expect(screen.getByRole('button', { name: '暂停' })).toBeVisible()
    await user.click(await shot(3))
    expect(stageLabel()).toBeVisible()
    expect(playButton()).toBeVisible()
  })
})

describe('合成与版本视图', () => {
  it('合成提交失败时提示原因，内容不变可重试', async () => {
    serveChain([editSegment({ id: EDIT_ID })])
    server.use(
      http.post('*/api/generations/video-composites', () =>
        HttpResponse.json({ detail: '合成服务不可用' }, { status: 503 }),
      ),
    )
    const user = userEvent.setup()
    await renderEditor()
    await originalTrack()
    await user.click(await within(editTrack()).findByRole('button', { name: /第 1 段/ }))
    await user.click(composeButton())
    expect(await screen.findByText(/合成服务不可用/)).toBeVisible()
    expect(composeButton()).toBeEnabled()
  })

  it('从一次合成打开：版本按新旧排列；上下键跳过合成中，Enter 与空格选版后从头停着', async () => {
    const opened = composite({ id: COMPOSITE_ID })
    serveChain([
      root,
      opened,
      composite({
        id: '4d5e6f70-4444-4444-8444-444444444444',
        createdAt: '2026-09-16T10:07:00Z',
        finishedAt: null,
        outputUrl: null,
        status: 'submitted',
      }),
    ])
    const user = userEvent.setup()
    await renderEditor(opened)

    await waitFor(() => expect(viewButton('版本')).toHaveAttribute('aria-pressed', 'true'))
    expect(await findVersion('V2')).toHaveAttribute('aria-pressed', 'true')
    expect(buttonNames(versionRows())).toEqual(['合成中', 'V2', 'V1 原片'])
    expect(versionButton('合成中')).toBeDisabled()
    expect(within(controls()).getByRole('button', { name: '下载' })).toBeEnabled()
    await waitFor(() => expect(controls()).toHaveTextContent('共 9.0 秒'))
    expect(playhead()).toHaveAttribute('max', '9')
    fireEvent.change(playhead(), { target: { value: '4' } })
    expect(controls()).toHaveTextContent('00:04.00')

    versionButton('V2').focus()
    await user.keyboard('{ArrowUp}')
    expect(versionButton('V2')).toHaveFocus()
    await user.keyboard('{ArrowDown}')
    expect(versionButton('V1 原片')).toHaveFocus()
    await user.keyboard(' ')
    expect(versionButton('V1 原片')).toHaveAttribute('aria-pressed', 'true')
    expect(versionButton('V2')).toHaveAttribute('aria-pressed', 'false')
    await waitFor(() => expect(controls()).toHaveTextContent('共 8.0 秒'))
    expect(screen.getByLabelText('视频播放器')).toHaveAttribute('src', ROOT_URL)
    expect(playhead()).toHaveValue('0')
    expect(playButton()).toBeVisible()

    await user.keyboard('{ArrowUp}{Enter}')
    expect(versionButton('V2')).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByLabelText('视频播放器')).toHaveAttribute('src', COMPOSITE_URL)
    expect(playhead()).toHaveValue('0')
    expect(playButton()).toBeVisible()
  })

  it('版本视图「下载」不弹菜单，保存期间不能再点；下的和记的都是正在看的版本', async () => {
    let release: () => void = () => undefined
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    const calls = watchDownloads(async () => {
      await held
      return videoFile()
    })
    const opened = composite({ id: COMPOSITE_ID })
    serveChain([root, opened])
    const user = userEvent.setup()
    await renderEditor(opened)
    await findVersion('V2')
    const download = () => within(controls()).getByRole('button', { name: '下载' })

    await user.click(download())
    expect(screen.queryByRole('menu')).toBeNull()
    await waitFor(() => expect(calls).toEqual([COMPOSITE_URL]))
    expect(download()).toBeDisabled()
    release()
    await waitFor(() => expect(calls).toEqual([COMPOSITE_URL, downloaded(COMPOSITE_ID)]))
    await waitFor(() => expect(download()).toBeEnabled())

    await user.click(versionButton('V1 原片'))
    await user.click(download())
    await waitFor(() =>
      expect(calls).toEqual([
        COMPOSITE_URL,
        downloaded(COMPOSITE_ID),
        ROOT_URL,
        downloaded(ROOT_ID),
      ]),
    )
  })

  it('提交失败保留输入和错误，允许重新提交', async () => {
    loginAs(mockAuthUser)
    serveChain([])
    server.use(
      http.post('*/api/generations/video-edits', () =>
        HttpResponse.json({ detail: '编辑任务提交失败' }, { status: 503 }),
      ),
    )
    const user = userEvent.setup()
    await renderEditor()
    await user.click(await shot(2))
    pasteTextIntoComposer(requestBox(), '保留这条修改要求')
    await waitFor(() => expect(generateButton()).toBeEnabled())
    await user.click(generateButton())

    expect(await within(openCard()).findByText(/编辑任务提交失败/)).toBeVisible()
    expect(requestBox()).toHaveTextContent('保留这条修改要求')
    expect(generateButton()).toBeEnabled()
    expect(within(editTrack()).queryByRole('button', { name: /^镜头/ })).toBeNull()
  })
})

describe('放大预览', () => {
  const renderPlayable = async () => {
    serveChain([])
    await renderEditor()
    await readyToPlay()
    return screen.getByLabelText<HTMLVideoElement>('视频播放器')
  }

  it('放大与还原保留播放进度和声音状态，不调用浏览器全屏', async () => {
    const requestFullscreen = vi.fn()
    Object.defineProperty(Element.prototype, 'requestFullscreen', {
      configurable: true,
      value: requestFullscreen,
    })
    try {
      const user = userEvent.setup()
      const video = await renderPlayable()
      expect(video).toHaveAttribute('src', ROOT_URL)
      video.currentTime = 1.25
      await user.click(screen.getByRole('button', { name: '开启声音' }))

      await user.click(screen.getByRole('button', { name: '放大' }))
      const overlay = screen.getByRole('dialog', { name: '放大预览' })
      expect(within(overlay).getByLabelText<HTMLVideoElement>('视频播放器').currentTime).toBe(1.25)
      expect(within(overlay).queryByRole('button', { name: '放大' })).toBeNull()
      await user.click(within(overlay).getByRole('button', { name: '静音' }))
      expect(within(overlay).getByRole('button', { name: '开启声音' })).toBeVisible()
      await user.click(within(overlay).getByRole('button', { name: '开启声音' }))

      await user.click(within(overlay).getByRole('button', { name: '关闭' }))
      expect(screen.queryByRole('dialog', { name: '放大预览' })).toBeNull()
      const restored = within(
        screen.getByRole('dialog', { name: /编辑视频/ }),
      ).getByLabelText<HTMLVideoElement>('视频播放器')
      expect(restored).toHaveAttribute('src', ROOT_URL)
      expect(restored.currentTime).toBe(1.25)
      expect(screen.getByRole('button', { name: '静音' })).toBeVisible()

      await user.click(screen.getByRole('button', { name: '放大' }))
      await user.click(screen.getByRole('button', { name: '关闭预览' }))
      expect(screen.queryByRole('dialog', { name: '放大预览' })).toBeNull()
      expect(screen.getByLabelText<HTMLVideoElement>('视频播放器').currentTime).toBe(1.25)
      expect(requestFullscreen).not.toHaveBeenCalled()
    } finally {
      Reflect.deleteProperty(Element.prototype, 'requestFullscreen')
    }
  })

  it('遮罩里键盘照常操作播放控件，Escape 只关放大层，焦点回到放大按钮', async () => {
    const user = userEvent.setup()
    await renderPlayable()

    await user.click(screen.getByRole('button', { name: '放大' }))
    const overlay = screen.getByRole('dialog', { name: '放大预览' })
    expect(within(overlay).getByRole('button', { name: '关闭' })).toHaveFocus()
    const unmute = within(overlay).getByRole('button', { name: '开启声音' })
    for (let step = 0; step < 8 && document.activeElement !== unmute; step += 1) {
      await user.tab()
      expect(overlay).toContainElement(document.activeElement as HTMLElement)
    }
    await user.keyboard('{Enter}')
    expect(within(overlay).getByRole('button', { name: '静音' })).toHaveFocus()
    await user.keyboard('{Escape}')

    expect(screen.queryByRole('dialog', { name: '放大预览' })).toBeNull()
    expect(screen.getByRole('dialog', { name: /编辑视频/ })).toBeVisible()
    await waitFor(() => expect(screen.getByRole('button', { name: '放大' })).toHaveFocus())
  })
})
