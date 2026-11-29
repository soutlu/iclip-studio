import { act, createEvent, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { useState, type ComponentProps } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Toaster, toast } from '@/shared/ui/toast'
import { pasteFilesIntoComposer, pasteTextIntoComposer } from '@/testing/editor'
import { makeGenerationJob } from '@/testing/generation-job'
import { makeMediaUpload } from '@/testing/media-upload'
import { mockAuthUser } from '@/testing/mocks/auth-user'
import { loginAs } from '@/testing/mocks/handlers'
import { server } from '@/testing/mocks/server'
import { renderWithProviders } from '@/testing/render'
import type { GenerationJob } from '../storyboard.api'
import { SUBMIT_HOLD_MS } from '../use-submit-lock'
import { FrameImageEditor } from './frame-image-editor'
import { editDraftKey } from './image-edit-draft'
import type { FrameEditDraft, StoryboardFrameTarget } from './image-edit-types'

const CID = 'ff2c1c0e-6c4f-4f0e-9a2b-0f2f3a4b5c6d'
const target: StoryboardFrameTarget = { conversationId: CID, shotIndex: 1, frameNumber: 1 }
const [BASE, FRAME_2, RESULT] = [
  'https://example.com/original.png',
  'https://example.com/frame-2.png',
  'https://example.com/old-result.png',
]
const draft: FrameEditDraft = { annotations: [], parts: [{ kind: 'text', text: '将衣服改成蓝色' }] }
const job = (over: Partial<GenerationJob> = {}): GenerationJob =>
  makeGenerationJob({
    metadata: { frame: 1, shot: 1 },
    sourceUrl: BASE,
    kind: 'image',
    status: 'pending',
    createdAt: '2026-09-07T12:00:00Z',
    request: { prompt: '将衣服改成蓝色', referenceImageUrls: [BASE] },
    ...over,
  })
const imgFile = () => new File(['img'], '参考.png', { type: 'image/png' })
const btn = (el: HTMLElement, name: string | RegExp) => within(el).getByRole('button', { name })
const fbtn = (el: HTMLElement, name: string | RegExp) => within(el).findByRole('button', { name })
const box = (el: HTMLElement) => within(el).getByRole('textbox', { name: '修改要求' })
const stripOf = (el: HTMLElement) => within(el).findByRole('group', { name: '该帧的图片' })
const radio = (el: HTMLElement, name: string | RegExp) =>
  within(el).getByRole('menuitemradio', { name })
const dtOf = (f: File) => ({
  dropEffect: '',
  files: [f],
  items: [{ kind: 'file', type: f.type, webkitGetAsEntry: () => null }],
  types: ['Files'],
})
const serveList = (fn: (req: Request) => GenerationJob[] | Response) =>
  server.use(
    http.get('*/api/generations', ({ request }) => {
      const res = fn(request)
      return res instanceof Response ? res : HttpResponse.json({ items: res })
    }),
  )
const recordPosts = (make: () => GenerationJob = job) => {
  const posts: Record<string, unknown>[] = []
  server.use(
    http.post('*/api/generations/image', async ({ request }) => {
      posts.push((await request.json()) as Record<string, unknown>)
      return HttpResponse.json({ generation: make() }, { status: 202 })
    }),
  )
  return posts
}

function EditorPage(p: {
  initialKey?: string
  target?: StoryboardFrameTarget
  onApply?: (prev: string | null, url: string | null) => void
  onClose?: (opened: ReadonlySet<string>) => void
  regenerate?: ComponentProps<typeof FrameImageEditor>['regenerate']
}) {
  const [open, setOpen] = useState(true)
  const [frames, setFrames] = useState([BASE, FRAME_2])
  const t = p.target ?? target
  return (
    <>
      {open && (
        <FrameImageEditor
          target={t}
          currentUrl={frames[0]}
          subtitle={`镜头组 ${t.shotIndex} · 帧 @${t.frameNumber}`}
          frames={frames.map((url, i) => ({ name: `帧 @${i + 1}`, url }))}
          aspectRatio="9:16"
          initialKey={p.initialKey}
          regenerate={p.regenerate}
          onClose={(opened) => (p.onClose?.(opened), setOpen(false))}
          onApply={async (prev, url) => {
            p.onApply?.(prev, url)
            if (url !== null) setFrames([url, FRAME_2])
          }}
        />
      )}
      <Toaster />
    </>
  )
}

function loadAndTap(ed: HTMLElement) {
  vi.stubGlobal(
    'PointerEvent',
    class extends MouseEvent {
      pointerId = 1
    },
  )
  const img = within(ed).getByRole('img', { name: '当前编辑帧' })
  Object.defineProperties(img, { naturalWidth: { value: 400 }, naturalHeight: { value: 800 } })
  fireEvent.load(img)
  const canvas = Object.assign(within(ed).getByRole('group', { name: '图片标注画布' }), {
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 800 }),
    setPointerCapture: () => {},
    hasPointerCapture: () => false,
    releasePointerCapture: () => {},
  })
  fireEvent.pointerDown(canvas, { clientX: 400, clientY: 400, button: 0 })
  fireEvent.pointerUp(canvas, { clientX: 400, clientY: 400, button: 0 })
}

describe('FrameImageEditor', () => {
  beforeEach(() => {
    vi.stubGlobal('createImageBitmap', async () => ({ close: () => {}, height: 1200, width: 800 }))
    sessionStorage.clear()
    sessionStorage.setItem(editDraftKey(target), JSON.stringify({ [BASE]: draft }))
  })
  afterEach(() => {
    vi.useRealTimers()
    toast.dismiss()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('渠道切换、无渠道模型分辨率选项与不支持画幅模型置灰', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    const mdl = (model: string, label: string, over = {}) => ({
      model,
      label,
      aspectRatios: ['9:16'],
      resolutions: ['1k', '2k'],
      channels: [],
      ...over,
    })
    server.use(
      http.get('*/api/generations/image-models', () =>
        HttpResponse.json({
          default: 'nano_banana_pro',
          items: [
            mdl('nano_banana_pro', 'Nano Banana Pro', { channels: ['dev', 'pro'] }),
            mdl('seedream_v5_pro', 'Seedream 5.0 Pro'),
            mdl('square_only', 'Square Only', { aspectRatios: ['1:1'], resolutions: ['1k'] }),
          ],
        }),
      ),
    )
    const posts = recordPosts()
    await renderWithProviders(<EditorPage />)
    await user.click(await screen.findByRole('button', { name: '更多生成设置' }))
    await user.click(radio(await screen.findByRole('group', { name: '图片生成渠道' }), 'pro'))
    await user.click(screen.getByRole('button', { name: '生成图片' }))
    await waitFor(() => expect(posts).toHaveLength(1))
    expect(posts[0]?.['channel']).toBe('pro')

    await user.click(screen.getByRole('button', { name: '图片模型' }))
    const menu = await screen.findByRole('menu', { name: '图片模型' })
    expect(radio(menu, /^Square Only/)).toHaveAttribute('aria-disabled', 'true')
    await user.click(radio(menu, 'Seedream 5.0 Pro'))
    expect(screen.queryByRole('button', { name: '更多生成设置' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '图片分辨率' }))
    const res = await screen.findByRole('menu', { name: '图片分辨率' })
    expect(
      within(res)
        .getAllByRole('menuitemradio')
        .map((o) => o.textContent),
    ).toEqual(['1K', '2K'])
    await user.keyboard('{Escape}')
    act(() => {
      vi.advanceTimersByTime(SUBMIT_HOLD_MS)
    })
    await user.click(await screen.findByRole('button', { name: '生成图片' }))
    await waitFor(() => expect(posts).toHaveLength(2))
    expect(posts[1]).toMatchObject({
      model: 'seedream_v5_pro',
      sourceUrl: BASE,
      metadata: { frame: 1, shot: 1 },
    })
    expect(posts[1]?.['channel']).toBeUndefined()
  })

  it('版本条「更早」、存储/刷新报错不阻塞提交；按格拉取与绿点清零', async () => {
    const twenty = Array.from({ length: 20 }, (_, i) =>
      job({
        status: 'completed',
        outputUrl: i === 0 ? RESULT : BASE,
        createdAt: `2026-09-07T12:${String(i).padStart(2, '0')}:00Z`,
      }),
    )
    const running = job({
      status: 'submitted',
      createdAt: new Date(Date.now() - 12_000).toISOString(),
    })
    let reads = 0
    serveList(() =>
      (reads += 1) === 1 ? twenty : HttpResponse.json({ detail: '记录刷新失败' }, { status: 503 }),
    )
    recordPosts(() => running)
    const v1 = await renderWithProviders(<EditorPage />)
    const ed = await screen.findByRole('dialog')
    const strip = await stripOf(ed)
    expect(btn(strip, '更早')).toBeVisible()
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError')
    })
    pasteTextIntoComposer(box(ed), '，领口不变')
    expect(await screen.findByText(/编辑草稿无法暂存/)).toBeVisible()
    await userEvent.click(btn(ed, '生成图片'))
    expect(await fbtn(strip, /^生成中 · /)).toHaveTextContent(/0:1\d/)
    expect(btn(strip, '当前帧')).toHaveAttribute('aria-pressed', 'true')
    expect(await within(ed).findByText(/记录刷新失败/)).toBeVisible()
    vi.restoreAllMocks()
    v1.unmount()

    const meta = { shot: 2, frame: 1 }
    const live = job({ status: 'submitted', metadata: meta })
    let landed = false
    const queries: URLSearchParams[] = []
    serveList((req) => {
      queries.push(new URL(req.url).searchParams)
      return [
        landed
          ? { ...live, status: 'completed', outputUrl: 'https://example.com/fresh.png' }
          : live,
      ]
    })
    const { queryClient } = await renderWithProviders(
      <EditorPage target={{ ...target, shotIndex: 2 }} />,
    )
    const ed2 = await screen.findByRole('dialog')
    const strip2 = await stripOf(ed2)
    await fbtn(strip2, /^生成中 · /)
    expect(JSON.parse(queries[0]?.get('metadata') ?? 'null')).toEqual(meta)
    landed = true
    await act(() => queryClient.invalidateQueries())
    const fresh = await fbtn(strip2, /^结果 · .* · 新结果$/)
    await userEvent.click(fresh)
    expect(fresh).not.toHaveAccessibleName(/新结果/)
    expect(within(ed2).getByRole('slider', { name: '对比分割线' })).toBeInTheDocument()
  })

  it('对比滑杆、替换与撤销写回、关窗仅汇报查看过的任务；运行中并发与失败原因展开', async () => {
    const opened = job({ status: 'completed', outputUrl: RESULT })
    const skipped = job({
      status: 'completed',
      outputUrl: 'https://example.com/s.png',
      createdAt: '2026-09-07T11:00:00Z',
    })
    const failed = job({
      status: 'failed',
      errorMessage: '图像服务拒绝（400）',
      createdAt: '2026-09-07T10:00:00Z',
    })
    serveList(() => [opened, skipped, failed])
    const [onApply, onClose] = [vi.fn(), vi.fn()]
    const v1 = await renderWithProviders(
      <EditorPage initialKey={opened.id} onApply={onApply} onClose={onClose} />,
    )
    const ed = await screen.findByRole('dialog')
    const slider = await within(ed).findByRole('slider', { name: '对比分割线' })
    act(() => slider.focus())
    await userEvent.keyboard('{ArrowRight}{ArrowLeft}{ArrowLeft}')
    expect(slider).toHaveAttribute('aria-valuenow', '45')
    await userEvent.click(btn(ed, '替换当前帧'))
    expect(onApply).toHaveBeenLastCalledWith(BASE, RESULT)
    expect(btn(ed, '撤销')).toHaveFocus()
    await userEvent.keyboard('{Enter}')
    expect(onApply).toHaveBeenLastCalledWith(RESULT, BASE)
    await userEvent.click(btn(ed, '关闭图片编辑'))
    expect([...(onClose.mock.calls[0]?.[0] as ReadonlySet<string>)]).toEqual([opened.id])
    v1.unmount()

    const existing = job({ status: 'submitted' })
    const nextJob = job({ createdAt: '2026-09-07T12:01:00Z' })
    const posts = recordPosts(() => nextJob)
    serveList(() => (posts.length === 0 ? [existing, failed] : [nextJob, existing, failed]))
    await renderWithProviders(<EditorPage initialKey={existing.id} />)
    const ed2 = await screen.findByRole('dialog')
    const strip2 = await stripOf(ed2)
    const selected = await fbtn(strip2, /^生成中 · /)
    await waitFor(() => expect(btn(ed2, '生成图片')).toBeEnabled())
    await userEvent.click(btn(ed2, '生成图片'))
    await waitFor(() =>
      expect(within(strip2).getAllByRole('button', { name: /^(排队中|生成中) · / })).toHaveLength(
        2,
      ),
    )
    expect(selected).toHaveAttribute('aria-pressed', 'true')
    await userEvent.click(btn(strip2, /失败/))
    expect(await within(ed2).findByRole('alert')).toHaveTextContent('生成失败')
    await userEvent.click(btn(ed2, '查看原因'))
    expect(within(ed2).getByText('图像服务拒绝（400）')).toBeVisible()
    await userEvent.keyboard('{Escape}')
    expect(within(ed2).getByText('图像服务拒绝（400）')).not.toBeVisible()
    expect(screen.getByRole('dialog')).toBeInTheDocument()
  })

  it('+ 插帧、@ 标注失效拦截、10 图上限、拖拽防穿透、上传不锁窗、恢复输入与坏草稿重置', async () => {
    const posts = recordPosts()
    const v1 = await renderWithProviders(<EditorPage />)
    const ed = await screen.findByRole('dialog')
    await waitFor(() => expect(btn(ed, '图片模型')).toBeEnabled())
    loadAndTap(ed)
    act(() => box(ed).focus())
    await userEvent.keyboard('@标注{Enter}')
    const mark = within(ed)
      .getAllByRole('button', { name: '标注 1' })
      .find((el) => !box(ed).contains(el))
    fireEvent.click(btn(box(ed), '标注 1'))
    expect(mark).toHaveAttribute('aria-pressed', 'true')
    await userEvent.click(btn(ed, '删除此标注'))
    expect(within(box(ed)).getByText('标注 1 已删除')).toBeInTheDocument()
    fireEvent.keyDown(box(ed), { key: 'Enter' })
    expect(await within(ed).findByText(/已删除的标注/)).toBeVisible()
    act(() => box(ed).focus())
    fireEvent.keyDown(box(ed), { key: 'Backspace', keyCode: 8 })

    const addDlg = () => screen.findByRole('dialog', { name: '添加参考图' })
    await userEvent.click(btn(ed, '添加参考图'))
    await userEvent.click(btn(await addDlg(), '插入帧 @2'))
    fireEvent.keyDown(box(ed), { key: 'Enter' })
    await waitFor(() => expect(posts).toHaveLength(1))
    expect(posts[0]).toMatchObject({
      prompt: '将衣服改成蓝色@图片2',
      referenceImageUrls: [BASE, FRAME_2],
    })
    v1.unmount()

    loginAs(mockAuthUser)
    let release = () => {}
    const held = new Promise<void>((r) => (release = r))
    const req = {
      prompt: '保留人物，参考@图片2',
      referenceImageUrls: [BASE, 'https://example.com/ref.png'],
    }
    serveList(() => [job({ status: 'completed', outputUrl: RESULT, request: req })])
    server.use(
      http.post(
        '*/api/uploads/:uploadId/confirm',
        async () => (
          await held,
          HttpResponse.json(makeMediaUpload({ url: 'https://example.com/up.png' }))
        ),
      ),
    )
    const nine = Array.from({ length: 9 }, (_, i) => ({
      kind: 'image' as const,
      name: `图${i}.png`,
      url: `https://example.com/${i}.png`,
    }))
    sessionStorage.setItem(
      editDraftKey(target),
      JSON.stringify({ [BASE]: { annotations: [], parts: [...draft.parts, ...nine] } }),
    )
    const v2 = await renderWithProviders(<EditorPage />)
    const cEd = await screen.findByRole('dialog')
    await waitFor(() => expect(cEd.querySelector('input[type="file"]')).not.toBeNull())
    await userEvent.click(btn(cEd, '添加参考图'))
    expect(btn(await addDlg(), '插入帧 @2')).toBeDisabled()
    await userEvent.keyboard('{Escape}')
    pasteFilesIntoComposer(box(cEd), [imgFile()])
    expect(within(cEd).getByText(/最多引用 10 张图片/)).toBeVisible()

    const dt = dtOf(imgFile())
    const stage = within(cEd).getByRole('img', { name: '当前编辑帧' })
    fireEvent.dragOver(stage, { dataTransfer: dt })
    const badDrop = createEvent.drop(stage, { dataTransfer: dt })
    fireEvent(stage, badDrop)
    expect([dt.dropEffect, badDrop.defaultPrevented]).toEqual(['none', true])

    await userEvent.click(await fbtn(await stripOf(cEd), /^结果 · /))
    await userEvent.click(btn(cEd, '图片历史操作'))
    await userEvent.click(await screen.findByRole('menuitem', { name: '恢复本次输入' }))
    expect(box(cEd)).toHaveTextContent('保留人物，参考ref.png')
    await userEvent.click(btn(cEd, '生成图片'))
    await waitFor(() => expect(posts).toHaveLength(2))
    expect(posts[1]).toMatchObject(req)

    const seen: boolean[] = []
    const onWin = (e: Event) => seen.push(e.defaultPrevented)
    const evs = ['dragenter', 'dragover', 'drop']
    for (const ev of evs) window.addEventListener(ev, onWin)
    fireEvent.dragEnter(box(cEd), { dataTransfer: dt })
    fireEvent.dragOver(box(cEd), { dataTransfer: dt })
    expect(within(cEd).getByTestId('composer-drop-overlay')).toBeInTheDocument()
    fireEvent.drop(box(cEd), { dataTransfer: dt })
    for (const ev of evs) window.removeEventListener(ev, onWin)
    expect(seen).toEqual([true, true, true])
    await userEvent.click(btn(cEd, '关闭图片编辑'))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    release()
    v2.unmount()

    sessionStorage.setItem(editDraftKey(target), JSON.stringify({ [BASE]: { annotations: 1 } }))
    await renderWithProviders(<EditorPage />)
    const bEd = await screen.findByRole('dialog')
    loadAndTap(bEd)
    await userEvent.click(btn(bEd, '重新开始'))
    expect(within(bEd).queryByRole('button', { name: '标注 1' })).toBeNull()
    expect(btn(bEd, '撤销标注')).toHaveAttribute('aria-disabled', 'true')
  })

  it('改图与再生成受理停留期锁定（含换底图保锁），失败不锁可立即重试', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    serveList(() => [job({ status: 'completed', outputUrl: RESULT })])
    const posts = recordPosts()
    const v1 = await renderWithProviders(<EditorPage />)
    const ed = await screen.findByRole('dialog')
    await waitFor(() => expect(btn(ed, '生成图片')).toBeEnabled())
    await user.click(btn(ed, '生成图片'))
    expect(await fbtn(ed, '已提交')).toBeDisabled()
    fireEvent.keyDown(box(ed), { key: 'Enter' })
    expect(posts).toHaveLength(1)

    await user.click(await fbtn(await stripOf(ed), /^结果 · /))
    pasteTextIntoComposer(box(ed), '换成红色')
    expect(btn(ed, '已提交')).toBeDisabled()
    act(() => {
      vi.advanceTimersByTime(SUBMIT_HOLD_MS)
    })
    const unlocked = await fbtn(ed, '生成图片')
    await waitFor(() => expect(unlocked).toBeEnabled())
    await user.click(unlocked)
    await waitFor(() => expect(posts).toHaveLength(2))
    expect(posts[1]?.['sourceUrl']).toBe(RESULT)
    v1.unmount()

    const regen = vi.fn().mockRejectedValueOnce(new Error('拒绝')).mockResolvedValueOnce(undefined)
    await renderWithProviders(
      <EditorPage regenerate={{ parts: [{ kind: 'text', text: '特写' }], submit: regen }} />,
    )
    const rEd = await screen.findByRole('dialog')
    const rStrip = await stripOf(rEd)
    await user.click(btn(rStrip, '再生成'))
    const rSend = () => {
      const f = within(rEd)
        .getAllByRole('button', { name: '再生成' })
        .find((b) => !rStrip.contains(b))
      if (!f) throw new Error('missing regen')
      return f
    }
    await waitFor(() => expect(rSend()).toBeEnabled())
    await user.click(rSend())
    expect(await within(rEd).findByText('再生成提交失败')).toBeVisible()
    await waitFor(() => expect(rSend()).toBeEnabled())
    await user.click(rSend())
    expect(await fbtn(rEd, '已提交')).toBeDisabled()
    expect(regen).toHaveBeenCalledTimes(2)
  })
})
