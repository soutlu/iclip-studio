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
import * as VE from '@/testing/video-editor'
import { VIDEO_CLIP_MODELS, VIDEO_MODELS } from '@/testing/video-models'
import type { GenerationJob } from '../storyboard.api'
import { AiEditCard } from './ai-edit-card'
import { clipGenerationBlock } from './clip-generation'

const { FIX, ui } = VE
const files = vi.hoisted(() => new Map<string, { keyframes: number[]; duration: number }>())
vi.mock('mediabunny', async () => {
  const { createMediaReaderMock } = await import('@/testing/media-reader')
  return createMediaReaderMock(files)
})

const imgFile = (name: string) => new File(['png-bytes'], `${name}.png`, { type: 'image/png' })
const manyImgs = (n: number) => Array.from({ length: n }, (_, i) => imgFile(`参考${i + 1}`))
const inCard = () => within(ui.openCard())
const radio = (name: '图生' | '编辑') => inCard().getByRole('radio', { name })

beforeEach(() => VE.setupVideoEditorEnv(files))
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  files.clear()
})

describe('AI 改段卡', () => {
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
        set src(_u: string) {
          queueMicrotask(() => this.onload?.())
        }
      },
    )
  })

  it('模型不可编辑回退；清单失败可重试、不限贴图但禁生成', async () => {
    const user = userEvent.setup()
    const ids = ['happywan', 'vendor-a-seedance-2-5-flash']
    const clipModels = VIDEO_MODELS.clipModels
      .filter((m) => ids.includes(m.id))
      .map((m) => (m.id === ids[1] ? { ...m, edit: null } : m))
    server.use(
      http.get('*/api/generations/video-models', () =>
        HttpResponse.json({ ...VIDEO_MODELS, default: ids[1], items: ids, clipModels }),
      ),
    )
    VE.serveChain([])
    const fallback = await VE.renderEditor()
    await user.click(await ui.shot(2))
    await waitFor(() =>
      expect(inCard().getByRole('button', { name: '编辑模型' })).toHaveTextContent('happywan'),
    )
    fallback.unmount()

    let reqs = 0
    server.use(
      http.get(
        '*/api/generations/video-models',
        () => ((reqs += 1), HttpResponse.json({ detail: '模型清单读不到' }, { status: 500 })),
      ),
    )
    await VE.renderEditor()
    await user.click(await ui.shot(2))
    expect(await inCard().findByText(/模型清单读不到/)).toBeVisible()
    await user.click(inCard().getByRole('button', { name: '重新加载模型' }))
    await waitFor(() => expect(reqs).toBe(2))
    await user.click(radio('图生'))
    pasteFilesIntoComposer(ui.requestBox(), manyImgs(11))
    await waitFor(() =>
      expect(within(ui.requestBox()).getAllByText(/^参考\d+\.png$/)).toHaveLength(11),
    )
    expect(ui.generateButton()).toBeDisabled()
  })

  it('所在组还没有分配视频模型：改段卡写明原因并禁生成', async () => {
    const user = userEvent.setup()
    server.use(
      http.get('*/api/generations/video-models', () =>
        HttpResponse.json({ clipModels: [], default: null, draftModels: [], items: [] }),
      ),
    )
    VE.serveChain([])
    await VE.renderEditor()
    await user.click(await ui.shot(2))
    expect(await inCard().findByText('所在组还没有分配视频模型，请联系管理员')).toBeVisible()
    pasteTextIntoComposer(ui.requestBox(), '调光')
    expect(ui.generateButton()).toBeDisabled()
  })

  it('点占位选镜头、拖选区冻结首尾帧松手更新，键盘修剪保留输入并按选区提交', async () => {
    const ossRoot = 'https://bucket.oss-cn-hangzhou.aliyuncs.com/root.mp4'
    files.set(ossRoot, { keyframes: [0, 1, 2, 3, 4, 5, 6, 7], duration: 8 })
    VE.mockRect(800)
    VE.serveChain([])
    const submitted = VE.captureVideoEdits()
    const user = userEvent.setup()
    await VE.renderEditor(makeGenerationJob({ ...VE.root, outputUrl: ossRoot }))

    await user.click(await ui.findEditBtn('生成镜头 2'))
    expect(await ui.shot(2)).toHaveAttribute('aria-pressed', 'true')
    const opened = ui.openCard()
    const thumbs = () =>
      inCard()
        .getAllByRole('presentation')
        .map((i) => i.getAttribute('src'))
    const pressed = thumbs()
    const end = ui.dragSlider('裁剪结尾', 1, 200, 250)
    expect(thumbs()).toEqual(pressed)
    fireEvent.pointerUp(end, { pointerId: 1 })
    expect(thumbs()).toEqual([
      expect.stringContaining('t_1000,'),
      expect.stringContaining('t_2400,'),
    ])

    pasteTextIntoComposer(ui.requestBox(), '换成黄昏的暖光')
    act(() => screen.getByRole('slider', { name: '裁剪开头' }).focus())
    await user.keyboard('{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}')
    expect(ui.openCard()).toBe(opened)
    expect(ui.requestBox()).toHaveTextContent('换成黄昏的暖光')
    expect(thumbs()).toEqual([
      expect.stringContaining('t_500,'),
      expect.stringContaining('t_2400,'),
    ])
    await waitFor(() => expect(ui.generateButton()).toBeEnabled())
    await user.click(ui.generateButton())
    await waitFor(() => expect(submitted).toHaveLength(1))
    expect(submitted[0]).toMatchObject({ mode: 'edit', range_start_ms: 500, range_end_ms: 2500 })
  })

  it('Seedance 编辑门槛、图生滑杆（切模型越界/提交锁定）与收起丢弃未传完图', async () => {
    server.use(http.get('*/api/generations/video-models', () => HttpResponse.json(VIDEO_MODELS)))
    VE.serveChain([])
    const submitted: Record<string, unknown>[] = []
    let accept = () => {}
    const acceptance = new Promise<void>((r) => (accept = r))
    server.use(
      http.post('*/api/generations/video-edits', async ({ request }) => {
        submitted.push((await request.json()) as Record<string, unknown>)
        await acceptance
        return HttpResponse.json(
          { generation: VE.editSegment({ status: 'submitted', outputUrl: null }) },
          { status: 202 },
        )
      }),
    )
    const user = userEvent.setup()
    const main = await VE.renderEditor()
    await user.click(await ui.shot(2))
    pasteTextIntoComposer(ui.requestBox(), '调光')
    expect(await inCard().findByText(/编辑至少需要 4 秒/)).toBeVisible()
    expect(ui.generateButton()).toBeDisabled()
    await user.keyboard('{Shift>}')
    for (const no of [3, 4, 5]) await user.click(await ui.shot(no))
    await user.keyboard('{/Shift}')
    expect(ui.generateButton()).toBeEnabled()

    await user.click(radio('图生'))
    pasteFilesIntoComposer(ui.requestBox(), [imgFile('人物')])
    await waitFor(() => expect(ui.generateButton()).toBeEnabled())
    const slider = () => inCard().getByRole('slider', { name: '生成时长（秒）' })
    const pickModel = async (name: string) => {
      await user.click(inCard().getByRole('button', { name: '图生模型' }))
      await user.click(screen.getByRole('menuitemradio', { name }))
    }
    await pickModel('happywan')
    act(() => slider().focus())
    await user.keyboard('{Home}')
    await pickModel('vendor-a-seedance-2-5-flash')
    expect(inCard().getByText(/图生时长须为 4–30 秒/)).toBeVisible()
    expect(ui.generateButton()).toBeDisabled()
    act(() => slider().focus())
    await user.keyboard('{Home}')
    await user.click(ui.generateButton())
    try {
      await waitFor(() => expect(submitted).toHaveLength(1))
      expect(submitted[0]).toMatchObject({
        mode: 'image',
        model: 'vendor-a-seedance-2-5-flash',
        seconds: 4,
      })
      expect(slider().closest('[aria-disabled]')).toHaveAttribute('aria-disabled', 'true')
    } finally {
      await act(async () => accept())
    }
    main.unmount()

    server.use(http.post('*/api/uploads/sign', () => delay('infinite')))
    await VE.renderEditor()
    await user.click(await ui.shot(2))
    pasteTextIntoComposer(ui.requestBox(), '色调参考')
    pasteFilesIntoComposer(ui.requestBox(), [imgFile('黄昏')])
    await user.keyboard('{Escape}')
    expect(ui.card()).toBeNull()
    await user.click(screen.getByRole('button', { name: /^展开镜头 2 · 视频生成/ }))
    expect(inCard().getByText(/有 1 张图片收起时尚未上传完成/)).toBeVisible()
    pasteTextIntoComposer(ui.requestBox(), '，暖一点')
    expect(inCard().queryByText(/尚未上传完成/)).toBeNull()
  })

  it('图生首帧与参考图规则：删图、@选区首帧、3 图纯图、编辑 @ImageN 与异/同画幅裁切', async () => {
    const srcUrl = 'https://test.oss-cn-hangzhou.aliyuncs.com/source.mp4'
    files.set(srcUrl, { keyframes: [0, 1, 2, 3, 4], duration: 5 })
    const drawn: number[][] = []
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage: (_i: CanvasImageSource, ...r: number[]) => drawn.push(r),
    } as unknown as CanvasRenderingContext2D)
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((cb) =>
      cb(new Blob(['jpg'], { type: 'image/jpeg' })),
    )
    const uploads: string[] = []
    server.events.on('response:mocked', async ({ request, response }) => {
      if (/\/api\/uploads\/[^/]+\/confirm$/.test(request.url))
        uploads.push(((await response.clone().json()) as { url: string }).url)
    })
    VE.serveChain([])
    const submitted = VE.captureVideoEdits()
    const user = userEvent.setup()
    const v1 = await VE.renderEditor(makeGenerationJob({ ...VE.root, outputUrl: srcUrl }))
    await user.click(await ui.shot(2))
    await user.click(radio('图生'))

    pasteFilesIntoComposer(ui.requestBox(), [imgFile('保留')])
    await waitFor(() => expect(within(ui.requestBox()).queryByRole('progressbar')).toBeNull())
    expect(ui.generateButton()).toBeDisabled()
    pasteTextIntoComposer(ui.requestBox(), '转身 ')
    pasteFilesIntoComposer(ui.requestBox(), [imgFile('删除')])
    await waitFor(() => expect(ui.generateButton()).toBeEnabled())
    fireEvent.keyDown(ui.requestBox(), { key: 'Backspace', keyCode: 8 })
    await user.click(ui.generateButton())
    await waitFor(() => expect(submitted).toHaveLength(1))
    expect(drawn).toEqual([])
    expect(submitted[0]).toMatchObject({
      mode: 'image',
      prompt: '转身',
      reference_image_urls: [uploads[0]],
    })

    await user.click(await ui.shot(3))
    act(() => ui.requestBox().focus())
    await user.keyboard('{Control>}a{/Control}{Backspace}@选区首帧{Enter}')
    pasteTextIntoComposer(ui.requestBox(), '走开')
    await user.click(await ui.shot(4))
    await waitFor(() => expect(ui.generateButton()).toBeEnabled())
    await user.click(ui.generateButton())
    await waitFor(() => expect(submitted).toHaveLength(2))
    expect(submitted[1]?.['reference_image_urls']).toEqual([
      `${srcUrl}?x-oss-process=video/snapshot,t_2000,f_jpg,w_1280,h_0`,
    ])

    act(() => ui.requestBox().focus())
    await user.keyboard('{Control>}a{/Control}{Backspace}')
    pasteFilesIntoComposer(ui.requestBox(), manyImgs(3))
    await waitFor(() => expect(ui.generateButton()).toBeEnabled())
    // 编辑区间至少 2 秒：把选区从镜头 4 扩到镜头 4–5
    await user.keyboard('{Shift>}')
    await user.click(await ui.shot(5))
    await user.keyboard('{/Shift}')
    await user.click(radio('编辑'))
    expect(ui.generateButton()).toBeDisabled()
    pasteTextIntoComposer(ui.requestBox(), ' 调光')
    fireEvent.keyDown(ui.requestBox(), { key: 'Enter' })
    await waitFor(() => expect(submitted).toHaveLength(3))
    expect(submitted[2]?.['prompt']).toMatch(/^@Image1@Image2@Image3\s+调光$/)
    v1.unmount()

    imageSize = { width: 1280, height: 720 }
    uploads.length = 0
    await VE.renderEditor()
    await user.click(await ui.shot(2))
    await user.click(radio('图生'))
    pasteTextIntoComposer(ui.requestBox(), '转身')
    pasteFilesIntoComposer(ui.requestBox(), [imgFile('横图')])
    await waitFor(() => expect(ui.generateButton()).toBeEnabled())
    expect(
      within(await screen.findByRole('tooltip')).getByText('首帧 · 已裁成 9:16 · 图片偏小'),
    ).toBeVisible()
    await user.click(ui.generateButton())
    await waitFor(() => expect(submitted).toHaveLength(4))
    expect(drawn).toEqual([[438, 0, 405, 720, 0, 0, 405, 720]])
    expect(submitted[3]?.['reference_image_urls']).toEqual([uploads[1]])
  })

  it('提交失败重试、草稿已改仍按原片提交、运行中禁重提/完成后再提与提示词浮窗', async () => {
    const chain: GenerationJob[] = [VE.editSegment({ id: FIX.editId })]
    VE.serveJobs(() => chain)
    VE.storeWholeEdit()
    let failOnce = true
    const submitted: Record<string, unknown>[] = []
    server.use(
      http.post('*/api/generations/video-edits', async ({ request }) => {
        if (failOnce)
          return (
            (failOnce = false),
            HttpResponse.json({ detail: '编辑任务提交失败' }, { status: 503 })
          )
        submitted.push((await request.json()) as Record<string, unknown>)
        const created = VE.editSegment({
          id: FIX.secondEditId,
          status: 'submitted',
          outputUrl: null,
          durationMs: null,
          rangeStartMs: 1000,
          rangeEndMs: 3000,
          createdAt: `2026-09-16T10:02:0${chain.length}Z`,
        })
        chain.push(created)
        return HttpResponse.json({ generation: created }, { status: 202 })
      }),
    )
    const user = userEvent.setup()
    const view = await VE.renderEditor(VE.rootWithShotPrompts)
    await waitFor(() => expect(ui.shotEye(3)).toHaveAccessibleName('开启镜头 3'))
    await user.click(await ui.shot(2))
    await user.keyboard('{Shift>}')
    await user.click(await ui.shot(3))
    await user.keyboard('{/Shift}')
    pasteTextIntoComposer(ui.requestBox(), '光线参考')
    pasteFilesIntoComposer(ui.requestBox(), [imgFile('光线')])
    await waitFor(() => expect(ui.generateButton()).toBeEnabled())
    await user.click(ui.generateButton())
    expect(await inCard().findByText(/编辑任务提交失败/)).toBeVisible()

    await user.click(ui.generateButton())
    await waitFor(() => expect(submitted).toHaveLength(1))
    expect(submitted[0]).toMatchObject({
      source_job_id: FIX.rootId,
      range_start_ms: 1000,
      range_end_ms: 3000,
      prompt: '光线参考@Image1',
    })
    expect(await ui.findEditBtn('镜头 2–3 · 生成中')).toBeVisible()
    expect(ui.generateButton()).toBeDisabled()
    fireEvent.keyDown(ui.requestBox(), { key: 'Enter' })
    expect(submitted).toHaveLength(1)

    const last = chain.at(-1)
    if (last)
      chain[chain.length - 1] = {
        ...last,
        status: 'completed',
        outputUrl: FIX.otherUrl,
        durationMs: 1500,
      }
    await act(() => view.queryClient.invalidateQueries())
    await waitFor(() => expect(ui.generateButton()).toBeEnabled())
    await user.click(ui.generateButton())
    await waitFor(() => expect(submitted).toHaveLength(2))
    expect(await ui.findEditBtn('镜头 2–3 · 第 2 次 · 生成中')).toBeVisible()

    await user.keyboard('{Escape}')
    expect(ui.card()).toBeNull()
    await user.click(screen.getByRole('button', { name: '镜头提示词' }))
    const panel = screen.getByRole('dialog', { name: '镜头提示词' })
    await user.click(within(panel).getByRole('button', { name: '复制镜头 1 到输入框' }))
    await user.click(within(panel).getByRole('button', { name: '复制镜头 2 到输入框' }))
    expect(ui.requestBox()).toHaveTextContent(/推着单车走过\s*停在面包店门口/)
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: '镜头提示词' })).toBeNull()
    expect(ui.openCard()).toBeVisible()
  })

  it('AiEditCard：满额可 @ 重引用已有图；切到 9 图上限禁提交，删至 9 张恢复', async () => {
    const FIRST = 'https://example.com/first.jpg'
    const found = VIDEO_CLIP_MODELS.find((m) => m.id === 'happywan')
    if (!found) throw new Error('missing happywan')
    const MODEL = found
    const mk = (n: number): ComposerPart[] =>
      Array.from({ length: n }, (_, i) => ({
        kind: 'media',
        media: readyAttachment({
          kind: 'image',
          name: `图${i + 1}`,
          url: `https://example.com/r-${i}.jpg`,
        }),
      }))
    const noop = () => {}
    function Card(p: {
      initial: readonly ComposerPart[]
      limit?: number
      onGenerate: (s: ComposerSubmission) => void
    }) {
      const anchorRef = useRef<HTMLDivElement>(null)
      const [draft, setDraft] = useState(p.initial)
      return (
        <div ref={anchorRef}>
          <AiEditCard
            alerts={null}
            anchorRef={anchorRef}
            canGenerate
            detail="5 秒"
            detailFailed={false}
            draft={draft}
            durationControl={null}
            firstFrameReferenceUrl={FIRST}
            frames={{ first: FIRST, last: FIRST }}
            generating={false}
            mode="image"
            generationBlockOf={(n) =>
              clipGenerationBlock(MODEL, { mode: 'image', seconds: 5, referenceImageCount: n })
            }
            modelPicker={null}
            onCollapse={noop}
            onDraftChange={setDraft}
            onExpand={noop}
            onGenerate={p.onGenerate}
            onModeChange={noop}
            onUploadsDropped={() => undefined}
            open
            positions="镜头 1"
            referenceLimit={p.limit ?? MODEL.maxReferenceImages}
          />
        </div>
      )
    }

    const user = userEvent.setup()
    const onGenerate = vi.fn<(s: ComposerSubmission) => void>()
    const view = await renderWithProviders(
      <Card initial={mk(MODEL.maxReferenceImages)} onGenerate={onGenerate} />,
    )
    const ed = screen.getByRole('textbox', { name: '修改要求' })
    act(() => ed.focus())
    await user.keyboard('@')
    expect(screen.getByRole('option', { name: /选区首帧/ })).toHaveAttribute(
      'aria-disabled',
      'true',
    )
    await user.click(screen.getByRole('option', { name: '图1' }))
    expect(within(ed).getAllByText('图1')).toHaveLength(2)
    expect(screen.getByRole('button', { name: '生成视频' })).toBeEnabled()
    view.unmount()

    const ten = mk(10)
    const capped = await renderWithProviders(<Card initial={ten} onGenerate={onGenerate} />)
    capped.rerender(<Card initial={ten} limit={9} onGenerate={onGenerate} />)
    const capEd = screen.getByRole('textbox', { name: '修改要求' })
    const capBtn = screen.getByRole('button', { name: '生成视频' })
    expect(screen.getByRole('alert')).toHaveTextContent('最多支持 9 张参考图，已引用 10 张')
    expect(capBtn).toBeDisabled()
    fireEvent.keyDown(capEd, { key: 'Enter' })
    expect(onGenerate).not.toHaveBeenCalled()
    act(() => capEd.focus())
    fireEvent.keyDown(capEd, { key: 'Backspace', keyCode: 8 })
    await waitFor(() => expect(within(capEd).getAllByText(/^图\d+$/)).toHaveLength(9))
    await user.click(capBtn)
    expect(onGenerate.mock.calls[0]?.[0].media).toHaveLength(9)
  })
})
