import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { delay, http, HttpResponse } from 'msw'
import { useRef, useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readyAttachment, type ComposerPart, type ComposerSubmission } from '@/shared/ui/composer'
import { pasteFilesIntoComposer, pasteTextIntoComposer } from '@/testing/editor'
import { makeGenerationJob } from '@/testing/generation-job'
import { loginAs, mockAuthUser } from '@/testing/mocks/handlers'
import { server } from '@/testing/mocks/server'
import { renderWithProviders } from '@/testing/render'
import {
  block,
  card,
  EDIT_ID,
  EDITED_URL,
  editSegment,
  editTrack,
  generateButton,
  openCard,
  originalTrack,
  partEye,
  renderEditor,
  requestBox,
  root,
  ROOT_ID,
  ROOT_URL,
  rootWithShotPrompts,
  serveChain,
  serveJobs,
  setupVideoEditorEnv,
  shot,
  shotEye,
  storeWholeEdit,
} from '@/testing/video-editor'
import { VIDEO_CLIP_MODELS, VIDEO_MODELS } from '@/testing/video-models'
import type { GenerationJob } from '../storyboard.api'
import { AiEditCard } from './ai-edit-card'
import { clipGenerationBlock } from './clip-generation'

const files = vi.hoisted(() => new Map<string, { keyframes: number[]; duration: number }>())

vi.mock('mediabunny', async () => {
  const { createMediaReaderMock } = await import('@/testing/media-reader')
  return createMediaReaderMock(files)
})

beforeEach(() => setupVideoEditorEnv(files))

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  files.clear()
})

describe('AI 改段的弹出卡', () => {
  let imageSize = { width: 720, height: 1280 }
  beforeEach(() => {
    loginAs(mockAuthUser)
    vi.stubGlobal('createImageBitmap', async () => ({ close: () => {}, height: 800, width: 600 }))
    imageSize = { width: 720, height: 1280 }
    vi.stubGlobal(
      'Image',
      class {
        crossOrigin = ''
        naturalWidth = imageSize.width
        naturalHeight = imageSize.height
        onload: (() => void) | null = null
        set src(_url: string) {
          queueMicrotask(() => this.onload?.())
        }
      },
    )
  })
  afterEach(() => vi.unstubAllGlobals())

  it('点镜头弹卡：卡头写选了哪几个镜头、原片区间与做法；不抢焦点，方向键照常改选中，卡跟着换', async () => {
    serveChain([])
    const user = userEvent.setup()
    await renderEditor()

    await user.click(await shot(2))
    expect(within(openCard()).getByText('镜头 2 · 视频生成')).toBeVisible()
    expect(within(openCard()).getByText('原片 1.0 – 2.0 秒 · 视频和原声一起重做')).toBeVisible()
    expect(await shot(2)).toHaveFocus()

    await user.keyboard('{Shift>}{ArrowRight}{/Shift}')
    expect(within(openCard()).getByText('镜头 2–3 · 视频生成')).toBeVisible()
    expect(within(openCard()).getByText('原片 1.0 – 3.0 秒 · 视频和原声一起重做')).toBeVisible()
    expect(await shot(3)).toHaveFocus()
  })

  it('点编辑轨第一行的占位与点那个镜头一样', async () => {
    serveChain([])
    const user = userEvent.setup()
    await renderEditor()
    await originalTrack()
    await user.click(block('生成镜头 4'))
    expect(within(openCard()).getByText('镜头 4 · 视频生成')).toBeVisible()
    expect(await shot(4)).toHaveAttribute('aria-pressed', 'true')
  })

  it('拖长、缩短选区：卡头的镜头、原片起止、首尾帧跟着变，卡不重新弹出、要求还在；提交的区间就是选区', async () => {
    const ossRoot = 'https://bucket.oss-cn-hangzhou.aliyuncs.com/root.mp4'
    files.set(ossRoot, { keyframes: [0, 1, 2, 3, 4, 5, 6, 7], duration: 8 })
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
      DOMRect.fromRect({ x: 0, y: 0, width: 800, height: 200 }),
    )
    serveChain([])
    const submitted: Record<string, unknown>[] = []
    server.use(
      http.post('*/api/generations/video-edits', async ({ request }) => {
        submitted.push((await request.json()) as Record<string, unknown>)
        return HttpResponse.json(
          { generation: editSegment({ status: 'submitted', outputUrl: null }) },
          { status: 202 },
        )
      }),
    )
    const user = userEvent.setup()
    await renderEditor(makeGenerationJob({ ...root, outputUrl: ossRoot }))
    await user.click(await shot(2))
    const opened = openCard()
    pasteTextIntoComposer(requestBox(), '换成黄昏的暖光')

    act(() => screen.getByRole('slider', { name: '裁剪结尾' }).focus())
    await user.keyboard('{ArrowRight}{ArrowRight}{ArrowRight}{ArrowRight}{ArrowRight}')
    act(() => screen.getByRole('slider', { name: '裁剪开头' }).focus())
    await user.keyboard('{ArrowLeft}{ArrowLeft}{ArrowLeft}')

    expect(openCard()).toBe(opened)
    expect(requestBox()).toHaveTextContent('换成黄昏的暖光')
    expect(within(openCard()).getByText('镜头 1–3 · 视频生成')).toBeVisible()
    expect(within(openCard()).getByText('原片 0.7 – 2.5 秒 · 视频和原声一起重做')).toBeVisible()
    const [first, last] = within(openCard()).getAllByRole('presentation')
    expect(first).toHaveAttribute('src', expect.stringContaining('t_700,'))
    expect(last).toHaveAttribute('src', expect.stringContaining('t_2400,'))
    expect(await shot(1)).toHaveAttribute('aria-pressed', 'true')
    expect(await shot(3)).toHaveAttribute('aria-pressed', 'true')
    expect(await shot(4)).toHaveAttribute('aria-pressed', 'false')

    await waitFor(() => expect(generateButton()).toBeEnabled())
    await user.click(generateButton())
    await waitFor(() => expect(submitted).toHaveLength(1))
    expect(submitted[0]).toMatchObject({ mode: 'edit', range_start_ms: 700, range_end_ms: 2500 })
  })

  it('拖选区把手期间卡上的首帧、尾帧停在按下时那一帧，松手后换成新的起止', async () => {
    const ossRoot = 'https://bucket.oss-cn-hangzhou.aliyuncs.com/root.mp4'
    files.set(ossRoot, { keyframes: [0, 1, 2, 3, 4, 5, 6, 7], duration: 8 })
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
      DOMRect.fromRect({ x: 0, y: 0, width: 800, height: 200 }),
    )
    serveChain([])
    const user = userEvent.setup()
    await renderEditor(makeGenerationJob({ ...root, outputUrl: ossRoot }))
    await user.click(await shot(2))
    const frames = () =>
      within(openCard())
        .getAllByRole('presentation')
        .map((img) => img.getAttribute('src'))
    const pressed = frames()
    expect(pressed).toEqual([
      expect.stringContaining('t_1000,'),
      expect.stringContaining('t_1900,'),
    ])

    const end = Object.assign(screen.getByRole('slider', { name: '裁剪结尾' }), {
      setPointerCapture: () => undefined,
      hasPointerCapture: () => true,
      releasePointerCapture: () => undefined,
    })
    fireEvent.pointerDown(end, { pointerId: 1, button: 0, clientX: 200 })
    fireEvent.pointerMove(end, { pointerId: 1, clientX: 230 })
    fireEvent.pointerMove(end, { pointerId: 1, clientX: 250 })
    expect(within(openCard()).getByText('原片 1.0 – 2.5 秒 · 视频和原声一起重做')).toBeVisible()
    expect(frames()).toEqual(pressed)

    fireEvent.pointerUp(end, { pointerId: 1 })
    expect(frames()).toEqual([
      expect.stringContaining('t_1000,'),
      expect.stringContaining('t_2400,'),
    ])
  })

  it('收起时还在上传的参考图留不下来：展开后卡里说出几张要重新添加，写好的字照旧；再改要求提示收起', async () => {
    server.use(http.post('*/api/uploads/sign', () => delay('infinite')))
    serveChain([])
    const user = userEvent.setup()
    await renderEditor()
    await user.click(await shot(2))

    pasteTextIntoComposer(requestBox(), '色调参考')
    pasteFilesIntoComposer(requestBox(), [
      new File(['png-bytes'], '黄昏.png', { type: 'image/png' }),
    ])
    expect(within(requestBox()).getByText('黄昏.png')).toBeVisible()
    await user.keyboard('{Escape}')
    expect(card()).toBeNull()

    await user.click(screen.getByRole('button', { name: /^展开镜头 2 · 视频生成/ }))
    expect(
      within(openCard()).getByText('有 1 张图片收起时尚未上传完成，未能保留，请重新添加'),
    ).toBeVisible()
    expect(requestBox()).toHaveTextContent('色调参考')
    expect(within(requestBox()).queryByText('黄昏.png')).toBeNull()

    pasteTextIntoComposer(requestBox(), '，暖一点')
    expect(within(openCard()).queryByText(/张图片收起时尚未上传完成/)).toBeNull()
  })

  it('Seedance 编辑不足 4 秒时禁用，相邻镜头合计 4 秒后才可提交', async () => {
    server.use(http.get('*/api/generations/video-models', () => HttpResponse.json(VIDEO_MODELS)))
    serveChain([])
    const user = userEvent.setup()
    await renderEditor()
    await user.click(await shot(2))
    pasteTextIntoComposer(requestBox(), '保留动作，调整灯光')

    expect(await within(openCard()).findByText(/编辑至少需要 4 秒/)).toBeVisible()
    expect(generateButton()).toBeDisabled()
    await user.keyboard('{Shift>}')
    await user.click(await shot(3))
    await user.click(await shot(4))
    await user.click(await shot(5))
    await user.keyboard('{/Shift}')
    expect(within(openCard()).getByText('原片 1.0 – 5.0 秒 · 视频和原声一起重做')).toBeVisible()
    expect(generateButton()).toBeEnabled()
  })

  it('Seedance 编辑超过 30 秒时禁止提交并显示上限', async () => {
    server.use(http.get('*/api/generations/video-models', () => HttpResponse.json(VIDEO_MODELS)))
    files.set(ROOT_URL, { keyframes: [0], duration: 31 })
    serveChain([])
    const user = userEvent.setup()
    await renderEditor()
    await user.click(await shot(1))
    pasteTextIntoComposer(requestBox(), '调整灯光')
    expect(await within(openCard()).findByText(/编辑最多支持 30 秒/)).toBeVisible()
    expect(generateButton()).toBeDisabled()
  })

  it('图生滑杆逐秒调整并遵循模型边界，切换模式保留时长，提交期间禁止调节', async () => {
    server.use(http.get('*/api/generations/video-models', () => HttpResponse.json(VIDEO_MODELS)))
    serveChain([])
    const submitted: Record<string, unknown>[] = []
    let accept = () => {}
    const acceptance = new Promise<void>((resolve) => (accept = resolve))
    server.use(
      http.post('*/api/generations/video-edits', async ({ request }) => {
        submitted.push((await request.json()) as Record<string, unknown>)
        await acceptance
        return HttpResponse.json(
          { generation: editSegment({ status: 'submitted', outputUrl: null }) },
          { status: 202 },
        )
      }),
    )
    const user = userEvent.setup()
    await renderEditor()
    await user.click(await shot(2))
    expect(within(openCard()).queryByRole('slider', { name: '生成时长（秒）' })).toBeNull()
    await user.click(within(openCard()).getByRole('radio', { name: '图生' }))
    pasteTextIntoComposer(requestBox(), '人物转身')
    pasteFilesIntoComposer(requestBox(), [new File(['png'], '人物.png', { type: 'image/png' })])
    await waitFor(() => expect(generateButton()).toBeEnabled())
    const duration = () => within(openCard()).getByRole('slider', { name: '生成时长（秒）' })
    const currentDuration = () => within(openCard()).getByLabelText('当前生成时长')
    expect(duration()).toHaveAttribute('aria-valuemin', '4')
    expect(duration()).toHaveAttribute('aria-valuemax', '30')
    act(() => duration().focus())
    await user.keyboard('{Home}{ArrowLeft}')
    expect(currentDuration()).toHaveTextContent(/^4\s*秒$/)
    await user.keyboard('{ArrowRight}')
    expect(currentDuration()).toHaveTextContent(/^5\s*秒$/)
    await user.keyboard('{End}{ArrowRight}')
    expect(currentDuration()).toHaveTextContent(/^30\s*秒$/)

    await user.click(within(openCard()).getByRole('radio', { name: '编辑' }))
    expect(within(openCard()).queryByRole('slider', { name: '生成时长（秒）' })).toBeNull()
    await user.click(within(openCard()).getByRole('radio', { name: '图生' }))
    expect(currentDuration()).toHaveTextContent(/^30\s*秒$/)
    const pickModel = async (name: string) => {
      await user.click(within(openCard()).getByRole('button', { name: '图生模型' }))
      await user.click(screen.getByRole('menuitemradio', { name }))
    }
    await pickModel('wan3.0-video')
    expect(duration()).toHaveAttribute('aria-valuemin', '2')
    act(() => duration().focus())
    await user.keyboard('{Home}')
    expect(currentDuration()).toHaveTextContent(/^2\s*秒$/)
    await pickModel('vendor-a-seedance-2-5-flash')

    expect(currentDuration()).toHaveTextContent(/^2\s*秒$/)
    expect(duration()).toHaveAttribute('aria-valuemin', '4')
    expect(duration()).toHaveAttribute('aria-valuemax', '30')
    expect(within(openCard()).getByText(/图生时长须为 4–30 秒/)).toBeVisible()
    expect(generateButton()).toBeDisabled()
    act(() => duration().focus())
    await user.keyboard('{Home}')
    expect(currentDuration()).toHaveTextContent(/^4\s*秒$/)
    expect(generateButton()).toBeEnabled()
    await user.click(generateButton())
    try {
      await waitFor(() => expect(submitted).toHaveLength(1))
      expect(submitted[0]).toMatchObject({
        mode: 'image',
        model: 'vendor-a-seedance-2-5-flash',
        seconds: 4,
      })
      expect(duration().closest('[aria-disabled]')).toHaveAttribute('aria-disabled', 'true')
      fireEvent.keyDown(duration(), { key: 'End' })
      expect(currentDuration()).toHaveTextContent(/^4\s*秒$/)
    } finally {
      await act(async () => accept())
    }
    await waitFor(() =>
      expect(duration().closest('[aria-disabled]')).toHaveAttribute('aria-disabled', 'false'),
    )
  })

  it('图生 1 张图作首帧：粘贴自动上传，正文不写引用，删除的图不发送，插入首帧后保持原地址', async () => {
    const sourceUrl = 'https://test.oss-cn-hangzhou.aliyuncs.com/source.mp4'
    files.set(sourceUrl, { keyframes: [0, 1, 2, 3, 4], duration: 5 })
    serveChain([])
    const submitted: Record<string, unknown>[] = []
    server.use(
      http.post('*/api/generations/video-edits', async ({ request }) => {
        submitted.push((await request.json()) as Record<string, unknown>)
        return HttpResponse.json(
          { generation: editSegment({ status: 'submitted', outputUrl: null }) },
          { status: 202 },
        )
      }),
    )
    const user = userEvent.setup()
    await renderEditor(makeGenerationJob({ ...root, outputUrl: sourceUrl }))
    await user.click(await shot(2))
    await user.click(within(openCard()).getByRole('radio', { name: '图生' }))
    const image = (name: string) => new File(['png'], name, { type: 'image/png' })
    pasteFilesIntoComposer(requestBox(), [image('保留.png')])
    await waitFor(() => expect(within(requestBox()).queryByRole('progressbar')).toBeNull())
    expect(generateButton()).toBeDisabled()
    fireEvent.keyDown(requestBox(), { key: 'Enter' })
    expect(submitted).toHaveLength(0)
    pasteTextIntoComposer(requestBox(), '人物转身 ')
    await waitFor(() => expect(generateButton()).toBeEnabled())
    pasteFilesIntoComposer(requestBox(), [image('删除.png')])
    await waitFor(() => expect(generateButton()).toBeEnabled())
    fireEvent.keyDown(requestBox(), { key: 'Backspace', keyCode: 8 })
    expect(within(requestBox()).queryByText('删除.png')).toBeNull()
    expect(within(requestBox()).getByText('保留.png')).toBeVisible()
    expect(within(requestBox()).queryByText('选区首帧')).toBeNull()
    await user.click(generateButton())
    await waitFor(() => expect(submitted).toHaveLength(1))
    expect(submitted[0]?.['reference_image_urls']).toEqual([expect.stringMatching(/\/mock-oss\//)])
    expect(submitted[0]?.['prompt']).toBe('人物转身')
    expect(submitted[0]?.['mode']).toBe('image')
    expect(submitted[0]?.['source_job_id']).toBe(ROOT_ID)
    await waitFor(() => expect(generateButton()).toBeEnabled())

    await user.click(await shot(3))
    act(() => requestBox().focus())
    await user.keyboard('{Control>}a{/Control}{Backspace}')
    expect(requestBox().textContent).toBe('')
    await user.keyboard('@选区首帧{Enter}')
    expect(within(requestBox()).getByText('选区首帧')).toBeVisible()
    pasteTextIntoComposer(requestBox(), '人物走开')
    await user.click(await shot(4))
    await user.click(generateButton())
    await waitFor(() => expect(submitted).toHaveLength(2))
    expect(submitted[1]?.['reference_image_urls']).toEqual([
      `${sourceUrl}?x-oss-process=video/snapshot,t_2000,f_jpg,w_1280,h_0`,
    ])
    expect(submitted[1]?.['prompt']).toBe('人物走开')
    expect(submitted[1]?.['mode']).toBe('image')
  })

  it.each([
    {
      name: '画幅与原片不同，按默认框裁好另传',
      image: { width: 1280, height: 720 },
      cropped: true,
    },
    { name: '画幅与原片相同，原样发送', image: { width: 720, height: 1280 }, cropped: false },
  ])('图生 1 张图作首帧：$name', async ({ image, cropped }) => {
    imageSize = image
    const drawn: number[][] = []
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage: (_image: CanvasImageSource, ...rect: number[]) => drawn.push(rect),
    } as unknown as CanvasRenderingContext2D)
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((callback) =>
      callback(new Blob(['jpg-bytes'], { type: 'image/jpeg' })),
    )
    const uploads: { contentType: string; url: string }[] = []
    server.events.on('response:mocked', async ({ request, response }) => {
      if (!/\/api\/uploads\/[^/]+\/confirm$/.test(request.url)) return
      uploads.push((await response.clone().json()) as { contentType: string; url: string })
    })
    serveChain([])
    const submitted: Record<string, unknown>[] = []
    server.use(
      http.post('*/api/generations/video-edits', async ({ request }) => {
        submitted.push((await request.json()) as Record<string, unknown>)
        return HttpResponse.json(
          { generation: editSegment({ status: 'submitted', outputUrl: null }) },
          { status: 202 },
        )
      }),
    )
    const user = userEvent.setup()
    await renderEditor()
    await user.click(await shot(2))
    await user.click(within(openCard()).getByRole('radio', { name: '图生' }))
    pasteTextIntoComposer(requestBox(), '人物转身')
    pasteFilesIntoComposer(requestBox(), [new File(['png'], '首帧.png', { type: 'image/png' })])
    await waitFor(() => expect(generateButton()).toBeEnabled())

    if (cropped) {
      const tip = await screen.findByRole('tooltip')
      expect(within(tip).getByText('首帧 · 已裁成 9:16 · 图片偏小')).toBeVisible()
      expect(within(tip).getByRole('group', { name: '拖动选择保留的部分' })).toBeVisible()
      expect(within(requestBox()).getByRole('img', { name: '已裁切' })).toBeVisible()
    } else {
      expect(within(requestBox()).queryByRole('img', { name: '已裁切' })).toBeNull()
    }
    await user.click(generateButton())
    await waitFor(() => expect(submitted).toHaveLength(1))

    const [original, croppedUpload] = uploads
    if (cropped) {
      expect(drawn).toEqual([[438, 0, 405, 720, 0, 0, 405, 720]])
      expect(croppedUpload?.contentType).toBe('image/jpeg')
      expect(submitted[0]?.['reference_image_urls']).toEqual([croppedUpload?.url])
    } else {
      expect(drawn).toEqual([])
      expect(uploads).toHaveLength(1)
      expect(submitted[0]?.['reference_image_urls']).toEqual([original?.url])
    }
    expect(submitted[0]?.['prompt']).toBe('人物转身')
  })

  it('参考图上限取模型返回的张数：Seedance 2.5 图生可引用 11 张并全部提交', async () => {
    server.use(http.get('*/api/generations/video-models', () => HttpResponse.json(VIDEO_MODELS)))
    serveChain([])
    const submitted: Record<string, unknown>[] = []
    server.use(
      http.post('*/api/generations/video-edits', async ({ request }) => {
        submitted.push((await request.json()) as Record<string, unknown>)
        return HttpResponse.json(
          { generation: editSegment({ status: 'submitted', outputUrl: null }) },
          { status: 202 },
        )
      }),
    )
    const user = userEvent.setup()
    await renderEditor()
    await user.click(await shot(2))
    await user.click(within(openCard()).getByRole('radio', { name: '图生' }))
    pasteFilesIntoComposer(
      requestBox(),
      Array.from(
        { length: 11 },
        (_, index) => new File(['png'], `参考${index + 1}.png`, { type: 'image/png' }),
      ),
    )

    await waitFor(() => expect(generateButton()).toBeEnabled())
    expect(within(requestBox()).getAllByText(/^参考\d+\.png$/)).toHaveLength(11)
    expect(within(openCard()).queryByText(/最多/)).toBeNull()
    await user.click(generateButton())
    await waitFor(() => expect(submitted).toHaveLength(1))
    expect(submitted[0]?.['model']).toBe('vendor-a-seedance-2-5')
    expect(submitted[0]?.['reference_image_urls']).toHaveLength(11)
  })

  it('模型清单读不到时不套用参考图上限，也不能生成', async () => {
    server.use(
      http.get('*/api/generations/video-models', () =>
        HttpResponse.json({ detail: '模型清单读不到' }, { status: 500 }),
      ),
    )
    serveChain([])
    const user = userEvent.setup()
    await renderEditor()
    await user.click(await shot(2))
    await user.click(within(openCard()).getByRole('radio', { name: '图生' }))
    expect(await within(openCard()).findByText(/模型清单读不到/)).toBeVisible()
    pasteFilesIntoComposer(
      requestBox(),
      Array.from(
        { length: 11 },
        (_, index) => new File(['png'], `参考${index + 1}.png`, { type: 'image/png' }),
      ),
    )

    await waitFor(() =>
      expect(within(requestBox()).getAllByText(/^参考\d+\.png$/)).toHaveLength(11),
    )
    expect(within(openCard()).queryByText(/最多/)).toBeNull()
    expect(within(openCard()).getByText('暂无可用的视频模型', { selector: 'p' })).toBeVisible()
    expect(generateButton()).toBeDisabled()
  })

  it('图生 1–2 张图与编辑都必须写文字，3 张及以上的图生只有图片也能提交，按钮与 Enter 遵循同一条件', async () => {
    serveChain([])
    const submitted: Record<string, unknown>[] = []
    server.use(
      http.post('*/api/generations/video-edits', async ({ request }) => {
        submitted.push((await request.json()) as Record<string, unknown>)
        return HttpResponse.json(
          { generation: editSegment({ status: 'submitted', outputUrl: null }) },
          { status: 202 },
        )
      }),
    )
    const user = userEvent.setup()
    await renderEditor()
    await user.click(await shot(2))
    await user.click(within(openCard()).getByRole('radio', { name: '图生' }))
    const image = (name: string) => new File(['png'], name, { type: 'image/png' })
    pasteFilesIntoComposer(requestBox(), [image('参考1.png')])
    await waitFor(() => expect(within(requestBox()).queryByRole('progressbar')).toBeNull())
    expect(generateButton()).toBeDisabled()
    pasteFilesIntoComposer(requestBox(), [image('参考2.png'), image('参考3.png')])
    await waitFor(() => expect(generateButton()).toBeEnabled())

    await user.click(within(openCard()).getByRole('radio', { name: '编辑' }))
    expect(generateButton()).toBeDisabled()
    pasteTextIntoComposer(requestBox(), '   ')
    fireEvent.keyDown(requestBox(), { key: 'Enter' })
    expect(generateButton()).toBeDisabled()
    expect(submitted).toHaveLength(0)

    pasteTextIntoComposer(requestBox(), '调整灯光')
    expect(generateButton()).toBeEnabled()
    fireEvent.keyDown(requestBox(), { key: 'Enter' })
    await waitFor(() => expect(submitted).toHaveLength(1))
    expect(submitted[0]?.['prompt']).toMatch(/^@Image1@Image2@Image3\s+调整灯光$/)
    const uploaded = expect.stringMatching(/\/mock-oss\//) as unknown
    expect(submitted[0]?.['reference_image_urls']).toEqual([uploaded, uploaded, uploaded])
    expect(submitted[0]?.['mode']).toBe('edit')
  })

  it.each(['图生', '编辑'] as const)(
    '%s 提交后保留输入；结果出现在编辑轨上，同样镜头在跑时不能再生成，完成后可再交一次',
    async (mode) => {
      server.use(
        http.get('*/api/generations/video-models', () =>
          HttpResponse.json({
            ...VIDEO_MODELS,
            default: 'wan3.0-video',
            items: ['wan3.0-video'],
            clipModels: VIDEO_MODELS.clipModels.filter((model) => model.id === 'wan3.0-video'),
          }),
        ),
      )
      const chain: GenerationJob[] = []
      const confirmedImages: string[] = []
      server.events.on('response:mocked', async ({ request, response }) => {
        if (!/\/api\/uploads\/[^/]+\/confirm$/.test(request.url)) return
        const body = (await response.clone().json()) as { contentType: string; url: string }
        if (body.contentType.startsWith('image/')) confirmedImages.push(body.url)
      })
      const submitted: Record<string, unknown>[] = []
      serveJobs(() => chain)
      server.use(
        http.post('*/api/generations/video-edits', async ({ request }) => {
          submitted.push((await request.json()) as Record<string, unknown>)
          const created = editSegment({
            status: 'submitted',
            outputUrl: null,
            durationMs: null,
            rangeStartMs: 1000,
            rangeEndMs: 3000,
            createdAt: new Date(Date.UTC(2026, 8, 16, 10, 2, chain.length)).toISOString(),
          })
          chain.push(created)
          return HttpResponse.json({ generation: created }, { status: 202 })
        }),
      )
      const user = userEvent.setup()
      const view = await renderEditor()
      await user.click(await shot(2))
      await user.keyboard('{Shift>}')
      await user.click(await shot(3))
      await user.keyboard('{/Shift}')
      await waitFor(() =>
        expect(within(openCard()).getByRole('button', { name: '编辑模型' })).toHaveTextContent(
          'wan3.0-video',
        ),
      )
      await user.click(within(openCard()).getByRole('radio', { name: mode }))
      const prompt = (text: string) =>
        mode === '图生'
          ? text
          : text.replace('光线参考', '光线参考@Image1').replace('构图参考', '构图参考@Image2')

      const image = (name: string) => new File(['png-bytes'], `${name}.png`, { type: 'image/png' })
      pasteTextIntoComposer(requestBox(), '光线参考')
      pasteFilesIntoComposer(requestBox(), [image('光线')])
      await waitFor(() => expect(generateButton()).toBeEnabled())
      await waitFor(() => expect(confirmedImages).toHaveLength(1))
      pasteTextIntoComposer(requestBox(), '，构图参考')
      pasteFilesIntoComposer(requestBox(), [image('构图')])
      expect(generateButton()).toBeDisabled()
      await waitFor(() => expect(generateButton()).toBeEnabled())
      await user.click(generateButton())

      await waitFor(() => expect(submitted).toHaveLength(1))
      expect(submitted[0]).toMatchObject({
        source_job_id: ROOT_ID,
        range_start_ms: 1000,
        range_end_ms: 3000,
        model: 'wan3.0-video',
        prompt: prompt('光线参考，构图参考'),
      })
      await waitFor(() => expect(confirmedImages).toHaveLength(2))
      expect(submitted[0]?.['reference_image_urls']).toEqual(confirmedImages)

      expect(
        await within(editTrack()).findByRole('button', { name: '镜头 2–3 · 生成中' }),
      ).toBeVisible()
      expect(await shot(2)).toHaveAttribute('aria-pressed', 'true')
      expect(requestBox()).toHaveTextContent('光线参考光线.png，构图参考构图.png')
      expect(within(openCard()).queryByRole('alert')).toBeNull()
      expect(
        within(openCard()).getByText('这几个镜头正在生成，无法再次生成；请等待生成完成'),
      ).toBeVisible()
      expect(generateButton()).toBeDisabled()

      act(() => requestBox().focus())
      pasteTextIntoComposer(requestBox(), '，镜头缓慢推进')
      fireEvent.keyDown(requestBox(), { key: 'Enter' })
      expect(submitted).toHaveLength(1)

      chain.splice(
        0,
        chain.length,
        ...chain.map((job) => ({
          ...job,
          status: 'completed' as const,
          outputUrl: EDITED_URL,
          durationMs: 2000,
        })),
      )
      await act(() => view.queryClient.invalidateQueries())
      await waitFor(() => expect(generateButton()).toBeEnabled())
      await user.click(generateButton())
      await waitFor(() => expect(submitted).toHaveLength(2))
      expect(submitted[1]).toMatchObject({
        prompt: prompt('光线参考，构图参考，镜头缓慢推进'),
        reference_image_urls: confirmedImages,
      })
      expect(
        await within(editTrack()).findByRole('button', { name: '镜头 2–3 · 第 2 次 · 生成中' }),
      ).toBeVisible()
      expect(partEye('镜头 2–3 第 1 次生成的编辑片段 · 第 1 段 · 1.0 秒')).toHaveAccessibleName(
        '选用该片段',
      )

      await user.click(await shot(1))
      expect(requestBox()).toHaveTextContent('光线参考光线.png，构图参考构图.png，镜头缓慢推进')
    },
  )

  it('草稿里选用了编辑段时，编辑仍按原片上的选区提交', async () => {
    storeWholeEdit()
    serveChain([editSegment({ id: EDIT_ID })])
    const submitted: Record<string, unknown>[] = []
    server.use(
      http.post('*/api/generations/video-edits', async ({ request }) => {
        submitted.push((await request.json()) as Record<string, unknown>)
        return HttpResponse.json(
          { generation: editSegment({ status: 'submitted', outputUrl: null }) },
          { status: 202 },
        )
      }),
    )
    const user = userEvent.setup()
    await renderEditor()
    await waitFor(() => expect(shotEye(3)).toHaveAccessibleName('开启镜头 3'))
    await user.click(await shot(2))
    await user.keyboard('{Shift>}')
    await user.click(await shot(3))
    await user.click(await shot(4))
    await user.keyboard('{/Shift}')
    expect(within(openCard()).getByText('镜头 2–4 · 视频生成')).toBeVisible()
    pasteTextIntoComposer(requestBox(), '整体调暖')
    await waitFor(() => expect(generateButton()).toBeEnabled())
    await user.click(generateButton())

    await waitFor(() => expect(submitted).toHaveLength(1))
    expect(submitted[0]).toMatchObject({
      mode: 'edit',
      source_job_id: ROOT_ID,
      range_start_ms: 1000,
      range_end_ms: 4000,
    })
  })

  it('多次复制镜头提示词依次追加，保留已有文字和参考图，浮窗保持打开', async () => {
    serveChain([])
    const user = userEvent.setup()
    await renderEditor(rootWithShotPrompts)
    await user.click(await shot(2))
    pasteTextIntoComposer(requestBox(), '换成黄昏')
    pasteFilesIntoComposer(requestBox(), [
      new File(['png-bytes'], '参考光线.png', { type: 'image/png' }),
    ])
    await waitFor(() => expect(generateButton()).toBeEnabled())
    await user.click(screen.getByRole('button', { name: '镜头提示词' }))
    const panel = screen.getByRole('dialog', { name: '镜头提示词' })

    await user.click(within(panel).getByRole('button', { name: '复制镜头 1 到输入框' }))
    await user.click(within(panel).getByRole('button', { name: '复制镜头 2 到输入框' }))
    await user.click(within(panel).getByRole('button', { name: '复制镜头 1 到输入框' }))

    expect(requestBox()).toHaveTextContent(/换成黄昏.*推着单车走过\s*停在面包店门口\s*推着单车走过/)
    expect(requestBox().textContent?.match(/推着单车走过/g)).toHaveLength(2)
    expect(within(requestBox()).getByText('参考光线.png')).toBeVisible()
    expect(panel).toBeVisible()
  })

  it('输入卡收起后复制会展开并追加，Escape 只关闭镜头提示词浮窗', async () => {
    serveChain([])
    const user = userEvent.setup()
    await renderEditor(rootWithShotPrompts)
    await user.click(await shot(2))
    pasteTextIntoComposer(requestBox(), '换成黄昏')
    await user.keyboard('{Escape}')
    expect(card()).toBeNull()

    await user.click(screen.getByRole('button', { name: '镜头提示词' }))
    await user.click(screen.getByRole('button', { name: '复制镜头 2 到输入框' }))
    expect(requestBox()).toHaveTextContent(/换成黄昏\s*停在面包店门口/)
    expect(screen.getByRole('dialog', { name: '镜头提示词' })).toBeVisible()
    await user.keyboard('{Escape}')

    expect(screen.queryByRole('dialog', { name: '镜头提示词' })).toBeNull()
    expect(openCard()).toBeVisible()
    expect(requestBox()).toHaveTextContent(/换成黄昏\s*停在面包店门口/)
    expect(screen.getByRole('dialog', { name: /编辑视频/ })).toBeVisible()
  })
})

describe('AI 改段卡参考图重引用与模型上限切换', () => {
  const FIRST_FRAME = 'https://example.com/first-frame.jpg'
  const REFERENCE = 'https://example.com/reference.jpg'
  const wanModel = () => {
    const model = VIDEO_CLIP_MODELS.find((item) => item.id === 'wan3.0-video')
    if (model === undefined) throw new Error('测试模型缺失')
    return model
  }
  const MODEL = wanModel()
  const imagePart = (url: string, name: string): ComposerPart => ({
    kind: 'media',
    media: readyAttachment({ kind: 'image', name, url }),
  })
  function Card({
    initialDraft,
    referenceLimit = MODEL.maxReferenceImages,
    onGenerate,
  }: {
    initialDraft: readonly ComposerPart[]
    referenceLimit?: number
    onGenerate: (submission: ComposerSubmission) => void
  }) {
    const anchorRef = useRef<HTMLDivElement>(null)
    const [draft, setDraft] = useState(initialDraft)
    const [mode, setMode] = useState<'image' | 'edit'>('image')
    return (
      <div>
        <div ref={anchorRef} />
        <AiEditCard
          alerts={null}
          anchorRef={anchorRef}
          canGenerate
          detail="00:00.00–00:05.00 · 5 秒"
          detailFailed={false}
          draft={draft}
          durationControl={null}
          firstFrameReferenceUrl={FIRST_FRAME}
          frames={{ first: FIRST_FRAME, last: FIRST_FRAME }}
          generating={false}
          generationBlockOf={(referenceImageCount) =>
            clipGenerationBlock(MODEL, { mode, seconds: 5, referenceImageCount })
          }
          mode={mode}
          modelPicker={null}
          onCollapse={() => {}}
          onDraftChange={setDraft}
          onExpand={() => {}}
          onGenerate={onGenerate}
          onModeChange={setMode}
          onUploadsDropped={() => undefined}
          open
          positions="镜头 1"
          referenceLimit={referenceLimit}
        />
      </div>
    )
  }

  it('已上传的参考图可从 @ 重引用，达到上限时相同图片不再占用名额', async () => {
    const user = userEvent.setup()
    const initialDraft = Array.from({ length: MODEL.maxReferenceImages }, (_, index) =>
      imagePart(
        index === 0 ? REFERENCE : `https://example.com/ref-${index}.jpg`,
        `参考图${index + 1}`,
      ),
    )
    await renderWithProviders(<Card initialDraft={initialDraft} onGenerate={vi.fn()} />)
    const editor = screen.getByRole('textbox', { name: '修改要求' })
    act(() => editor.focus())
    await user.keyboard('@')

    expect(screen.getByRole('option', { name: /选区首帧/ })).toHaveAttribute(
      'aria-disabled',
      'true',
    )
    const reusable = screen.getByRole('option', { name: '参考图1' })
    expect(reusable).not.toHaveAttribute('aria-disabled')
    await user.click(reusable)
    expect(within(editor).getAllByText('参考图1')).toHaveLength(2)
    expect(screen.getByRole('button', { name: '生成视频' })).toBeEnabled()
  })

  it('切到最多 9 图的模型保留已有 10 张图片并阻止生成，删除到 9 张后可提交', async () => {
    const user = userEvent.setup()
    const onGenerate = vi.fn<(submission: ComposerSubmission) => void>()
    const initialDraft = Array.from({ length: 10 }, (_, index) =>
      imagePart(`https://example.com/ref-${index}.jpg`, `参考图${index + 1}`),
    )
    const view = await renderWithProviders(
      <Card initialDraft={initialDraft} onGenerate={onGenerate} />,
    )
    const editor = screen.getByRole('textbox', { name: '修改要求' })
    const generate = screen.getByRole('button', { name: '生成视频' })
    expect(generate).toBeEnabled()

    view.rerender(<Card initialDraft={initialDraft} onGenerate={onGenerate} referenceLimit={9} />)
    expect(within(editor).getAllByText(/^参考图\d+$/)).toHaveLength(10)
    expect(screen.getByRole('alert')).toHaveTextContent('最多支持 9 张参考图，已引用 10 张')
    expect(generate).toBeDisabled()
    fireEvent.keyDown(editor, { key: 'Enter' })
    expect(onGenerate).not.toHaveBeenCalled()

    act(() => editor.focus())
    fireEvent.keyDown(editor, { key: 'Backspace', keyCode: 8 })
    await waitFor(() => expect(within(editor).getAllByText(/^参考图\d+$/)).toHaveLength(9))
    expect(generate).toBeEnabled()
    await user.click(generate)
    expect(onGenerate).toHaveBeenCalledTimes(1)
    expect(onGenerate.mock.calls[0]?.[0].media.map((image) => image.url)).toEqual(
      Array.from({ length: 9 }, (_, index) => `https://example.com/ref-${index}.jpg`),
    )
  })
})
