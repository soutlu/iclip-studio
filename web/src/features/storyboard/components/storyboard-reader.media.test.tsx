import type { QueryClient } from '@tanstack/react-query'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PERMISSION } from '@/shared/auth'
import type { VideoGenerationIn } from '@/shared/api/generated/types.gen'
import { toast } from '@/shared/ui/toast'
import { workspaceQueryKeys } from '@/shared/workbench'
import { pasteFilesIntoComposer, pasteTextIntoComposer } from '@/testing/editor'
import { makeGenerationJob } from '@/testing/generation-job'
import { loginAs, mockAuthUser } from '@/testing/mocks/handlers'
import { server } from '@/testing/mocks/server'
import { openAddImage } from '@/testing/storyboard'
import {
  STORYBOARD_CONVERSATION_ID as CONVERSATION_ID,
  countSigns,
  deferred,
  delayedUpload,
  STORYBOARD_DOC as document,
  STORYBOARD_EDITABLE_JOB as editableJob,
  editorOf,
  EMPTY_STORYBOARD_DOC as emptyDocument,
  fileTransfer,
  findChip,
  findTakes,
  STORYBOARD_HISTORY_SHOT as historyShot,
  imageFile,
  STORYBOARD_JOBS as jobs,
  openShot,
  pasteImage,
  patchShot1,
  STORYBOARD_PATH as PATH,
  pickVideoModel,
  provideStoryboard as provide,
  renderStoryboardReader as renderReader,
  retryChip,
  STORYBOARD_RUNNING_JOB as runningJob,
  segmentOf,
  takeCard,
  takeTimes,
} from '@/testing/storyboard-reader'
import { VIDEO_MODELS } from '@/testing/video-models'
import { sessionEnvelope } from '@/testing/ws'
import type { GenerationJob } from '../storyboard.api'

const mediaFiles = vi.hoisted(
  () =>
    new Map([
      ['https://example.com/take.mp4', { keyframes: [0], duration: 8 }],
      ['https://example.com/history.mp4', { keyframes: [0, 2.5], duration: 6 }],
      ['https://example.com/v2.mp4', { keyframes: [0], duration: 7 }],
    ]),
)
vi.mock('mediabunny', async () => {
  const { createMediaReaderMock } = await import('@/testing/media-reader')
  class AudioSampleSink {}
  return { ...createMediaReaderMock(mediaFiles), AudioSampleSink }
})

type Store = ReturnType<typeof provide>
const shot0 = (s: Store) => s.snapshot().shots[0]
const imgs = (s: Store) => shot0(s)?.image_urls ?? []
const promptAt = (s: Store) => shot0(s)?.prompt.timeline[0]?.prompt
const withImages = (n: number) =>
  patchShot1(document, (s) => ({
    ...s,
    image_urls: Array.from({ length: n }, (_, i) => s.image_urls[i] ?? `https://ex.com/${i}.png`),
  }))
const waitConfirm = (count = 1) => {
  const gate = deferred()
  let seen = 0
  server.events.on('response:mocked', ({ request }) => {
    if (request.method === 'POST' && request.url.endsWith('/confirm') && ++seen >= count)
      gate.release()
  })
  return gate.promise
}
const cardOf = async (job: GenerationJob) => {
  const take = (await findTakes()).find((el) => takeTimes([el])[0] === job.createdAt)
  if (take === undefined) throw new Error('素材片区缺这条记录')
  return takeCard(take)
}
const shot1 = () => screen.findByRole('region', { name: '镜头组 1' })
const btn = (root: HTMLElement, name: string | RegExp) => within(root).getByRole('button', { name })
const bar = () => screen.getByRole('group', { name: '出片工具栏' })
const png = (name: string) => new File(['img'], name, { type: 'image/png' })
const click = userEvent.click
const pickTake = async (job: GenerationJob) => click(await cardOf(job))
const openAdd = (page: HTMLElement, name = '镜头 1 的描述') => openAddImage(editorOf(page, name))
const stageVideo = (page: HTMLElement) =>
  within(page).getByLabelText('生成的视频', { selector: 'video' })
const reloadDoc = (qc: QueryClient) =>
  act(() => qc.invalidateQueries({ queryKey: workspaceQueryKeys.file(CONVERSATION_ID, PATH) }))
const doneEvent = (payload: Record<string, unknown>) => ({
  ...sessionEnvelope(CONVERSATION_ID),
  type: 'event.generation.changed' as const,
  session_id: CONVERSATION_ID,
  payload: { operation: 'generate', status: 'completed', ...payload },
})

describe('StoryboardReader · 上传、图片编辑、素材片与样片', () => {
  beforeEach(() => {
    sessionStorage.clear()
    loginAs(mockAuthUser)
    vi.stubGlobal('createImageBitmap', async () => ({ close: () => {}, height: 800, width: 600 }))
  })
  afterEach(() => {
    toast.dismiss()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('关联已有图、全局设定加图、空图组上传首图与上传中编辑/禁生成', async () => {
    const files = provide()
    const first = await renderReader()
    const page = await shot1()
    await click(btn(await openAdd(page), '关联第 3 张图片'))
    await waitFor(() => expect(shot0(files)?.prompt.timeline[0]?.image_indexes).toEqual([3, 2, 1]))
    expect(imgs(files)).toEqual(document.shots[0]?.image_urls)

    await userEvent.upload(
      within(await openAdd(page, '全局设定')).getByLabelText('选择要上传的图片'),
      imageFile(),
    )
    await waitFor(() => expect(imgs(files)).toHaveLength(4))
    expect(shot0(files)?.prompt.global_settings).toContain('@Image4')
    first.unmount()

    const emptyFiles = provide(emptyDocument)
    const release = delayedUpload()
    await renderReader()
    const p2 = await shot1()
    await userEvent.upload(
      within(await openAdd(p2)).getByLabelText('选择要上传的图片'),
      imageFile(),
    )
    await findChip(p2, '镜头 1 的描述')
    expect(btn(bar(), '生成第 1 组')).toHaveAttribute('aria-disabled', 'true')
    pasteTextIntoComposer(editorOf(p2, '镜头 1 的描述'), '补字，')
    await screen.findByText('已保存')
    await act(async () => release())
    await waitFor(() => expect(imgs(emptyFiles)).toHaveLength(1))
    expect(promptAt(emptyFiles)).toBe('@Image1补字，无图镜头一。')
  })

  it('并发上传与切段归属；切组、远端改写或远端换图时迟到上传不回填', async () => {
    const files = provide()
    const release = delayedUpload()
    const { queryClient, router } = await renderReader()
    const page = await shot1()
    pasteImage(page, '镜头 1 的描述', png('甲.png'))
    await findChip(page, '镜头 1 的描述', '甲.png')
    pasteImage(page, '镜头 2 的描述', png('乙.png'))
    await findChip(page, '镜头 2 的描述', '乙.png')
    expect(within(page).getAllByRole('progressbar', { name: '上传中' })).toHaveLength(2)
    await act(() => router.navigate({ href: '/?shot=1&content=global' }))
    await act(async () => release())
    await waitFor(() => expect(imgs(files)).toHaveLength(5))
    expect(segmentOf(page, '全局设定')).toHaveAttribute('aria-current', 'true')

    await act(() => router.navigate({ href: '/?shot=1&content=scene:1&frame=2' }))
    const writesBefore = files.writes.length
    const releaseRemote = delayedUpload()
    const confirmedRemote = waitConfirm(2)
    pasteImage(page, '镜头 2 的描述')
    await findChip(page, '镜头 2 的描述')
    await userEvent.upload(within(page).getByLabelText('选择替换图片'), imageFile())
    await within(page).findByText('正在上传…')
    files.mutateRemote((doc) =>
      patchShot1(doc, (s) => ({
        ...s,
        image_urls: s.image_urls.map((u, i) => (i === 1 ? 'https://ex.com/srv.png' : u)),
        prompt: {
          ...s.prompt,
          timeline: s.prompt.timeline.map((seg, i) =>
            i === 1 ? { ...seg, prompt: '远端改写。', image_indexes: [] } : seg,
          ),
        },
      })),
    )
    await reloadDoc(queryClient)
    expect(await within(page).findByRole('textbox', { name: '镜头 2 的描述' })).toHaveTextContent(
      '远端改写。',
    )
    await act(async () => (releaseRemote(), await confirmedRemote))
    expect(files.writes).toHaveLength(writesBefore)
    expect(imgs(files)[1]).toBe('https://ex.com/srv.png')

    const releaseShot = delayedUpload()
    const confirmedShot = waitConfirm()
    pasteImage(page, '镜头 1 的描述')
    await findChip(page, '镜头 1 的描述')
    await openShot(2)
    await act(async () => (releaseShot(), await confirmedShot))
    expect(files.writes).toHaveLength(writesBefore)
  })

  it('30 张上限（含在途占名额）与护栏：多图/文件夹/无权限/舞台粘贴', async () => {
    const files = provide(withImages(29))
    const release = delayedUpload()
    const counter = countSigns()
    const first = await renderReader()
    const page = await shot1()
    const stage = within(page).getByRole('group', { name: '当前帧图片' })
    pasteFilesIntoComposer(stage, [imageFile()])
    fireEvent.drop(stage, { dataTransfer: fileTransfer([imageFile(), imageFile()]) })
    expect(await screen.findByText(/已选择多个文件/)).toBeVisible()
    fireEvent.drop(segmentOf(page, '镜头 2'), {
      dataTransfer: {
        files: [imageFile()],
        items: [{ kind: 'file', type: '', webkitGetAsEntry: () => ({ isDirectory: true }) }],
        types: ['Files'],
      },
    })
    expect(await within(segmentOf(page, '镜头 2')).findByText('无法添加文件夹')).toBeVisible()

    pasteFilesIntoComposer(editorOf(page, '镜头 1 的描述'), [png('甲.png'), png('乙.png')])
    await findChip(page, '镜头 1 的描述', '甲.png')
    expect(within(segmentOf(page, '镜头 1')).getByText(/最多使用 30 张/)).toBeVisible()
    expect(counter.signs).toBe(1)
    await act(async () => release())
    await waitFor(() => expect(imgs(files)).toHaveLength(30))
    const fullPicker = await openAdd(page, '镜头 2 的描述')
    expect(btn(fullPicker, '上传图片')).toBeDisabled()
    await click(btn(fullPicker, '关联第 3 张图片'))
    await waitFor(() => expect(shot0(files)?.prompt.timeline[1]?.image_indexes).toEqual([3, 2, 1]))
    first.unmount()

    const perms = mockAuthUser.permissions.filter((p) => p !== PERMISSION.uploadsWrite)
    loginAs(mockAuthUser, { permissions: perms })
    provide()
    const noPerm = countSigns()
    await renderReader()
    const p2 = await shot1()
    pasteImage(p2, '镜头 1 的描述')
    fireEvent.dragEnter(segmentOf(p2, '镜头 2'), { dataTransfer: fileTransfer([imageFile()]) })
    expect(within(p2).queryByText('松开可添加到镜头 2')).toBeNull()
    expect(btn(await openAdd(p2), '上传图片')).toBeDisabled()
    expect(noPerm.signs).toBe(0)
  })

  it('上传与保存失败恢复、重试不重传，以及上传后/上传中的撤销重做', async () => {
    const files = provide()
    files.failSave('服务暂时不可用')
    const signs = countSigns()
    const first = await renderReader()
    const page = await shot1()
    await userEvent.upload(within(page).getByLabelText('选择替换图片'), imageFile())
    const retry = await screen.findByRole('button', { name: '重试保存' })
    expect(screen.getByRole('alert')).toHaveTextContent('已上传图片，分镜保存失败')
    files.failSave(undefined)
    await click(retry)
    await screen.findByText('已保存')
    expect(signs.signs).toBe(1)

    files.failSave('后续失败')
    await click(btn(await openAdd(page), '关联第 3 张图片'))
    expect(await screen.findByRole('alert')).toHaveTextContent('分镜保存失败')
    expect(screen.queryByText(/已上传图片/)).toBeNull()
    files.failSave(undefined)

    server.use(
      http.put('*/mock-oss/:id', () => new HttpResponse(null, { status: 503 }), { once: true }),
    )
    pasteImage(page, '镜头 1 的描述', new File(['w'], '新帧.webp', { type: 'image/webp' }))
    await within(editorOf(page, '镜头 1 的描述')).findByRole('img', { name: '上传失败' })
    fireEvent.click(within(editorOf(page, '镜头 1 的描述')).getByText('新帧.webp'))
    const failDialog = await screen.findByRole('dialog', { name: '新帧.webp上传失败' })
    expect(failDialog).not.toHaveTextContent('503')
    await click(btn(failDialog, '重试'))
    await waitFor(() => expect(imgs(files)).toHaveLength(4))
    first.unmount()

    const undoFiles = provide(withImages(28))
    const before = promptAt(undoFiles) ?? ''
    const releaseUndo = delayedUpload()
    await renderReader()
    const p2 = await shot1()
    pasteImage(p2, '镜头 1 的描述')
    await findChip(p2, '镜头 1 的描述')
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 600)
    await act(async () => releaseUndo())
    await waitFor(() => expect(promptAt(undoFiles)).toBe(`@Image29${before}`))
    editorOf(p2, '镜头 1 的描述').focus()
    await userEvent.keyboard('{Control>}z{/Control}')
    await waitFor(() => expect(promptAt(undoFiles)).toBe(before))
    await userEvent.keyboard('{Control>}y{/Control}')
    await waitFor(() => expect(promptAt(undoFiles)).toBe(`@Image29${before}`))

    const releaseMid = delayedUpload()
    const confirmedMid = waitConfirm()
    const writesMid = undoFiles.writes.length
    pasteImage(p2, '镜头 1 的描述', png('丙.png'))
    await findChip(p2, '镜头 1 的描述', '丙.png')
    await userEvent.keyboard('{Control>}z{/Control}')
    await act(async () => (releaseMid(), await confirmedMid))
    expect(undoFiles.writes).toHaveLength(writesMid)
    await userEvent.keyboard('{Control>}y{/Control}')
    await waitFor(() => expect(imgs(undoFiles)).toHaveLength(30))
  })

  it('帧图片任务推送与图片编辑应用：排队→有新结果→替换/撤销→失败回滚与外部修改拦截', async () => {
    const [candA, candB] = ['https://ex.com/a.png', 'https://ex.com/b.png']
    const baseImg = {
      kind: 'image' as const,
      metadata: { frame: 2, shot: 1 },
      request: { prompt: '换色' },
    }
    const pending = makeGenerationJob({
      ...baseImg,
      createdAt: '2026-09-01T10:05:00Z',
      status: 'pending',
    })
    const jobB = makeGenerationJob({
      ...baseImg,
      createdAt: '2026-09-01T10:04:00Z',
      outputUrl: candB,
    })
    const files = provide()
    let imgReads = 0
    server.use(
      http.get('*/api/generations', ({ request }) => {
        if (new URL(request.url).searchParams.get('kind') !== 'image')
          return HttpResponse.json({ items: jobs })
        const items =
          ++imgReads === 1
            ? [pending]
            : [{ ...pending, outputUrl: candA, status: 'completed' }, jobB]
        return HttpResponse.json({ items })
      }),
    )
    const { queryClient, socket } = await renderReader()
    const page = await shot1()
    expect(await within(page).findByText('排队中')).toBeVisible()
    act(() =>
      socket.deliver(doneEvent({ id: pending.id, kind: 'image', metadata: { frame: 2, shot: 1 } })),
    )
    await click(await within(page).findByRole('button', { name: '有新结果 · 查看' }))
    const editor = await screen.findByRole('dialog', { name: '编辑图片 镜头组 1 · 帧 @2' })
    const strip = within(editor).getByRole('group', { name: '该帧的图片' })
    expect(within(editor).getByRole('slider', { name: '对比分割线' })).toBeVisible()

    await click(btn(editor, '替换当前帧'))
    expect(await within(editor).findByText('已替换')).toBeVisible()
    expect(imgs(files)[1]).toBe(candA)
    await click(btn(editor, '撤销'))
    await waitFor(() => expect(imgs(files)[1]).toBe('https://example.com/two.png'))

    files.failSave('保存失败')
    await click(btn(editor, '替换当前帧'))
    await within(editor).findByText(/图片尚未保存/)
    files.failSave(undefined)
    const [slotA, slotB] = await within(strip).findAllByRole('button', { name: /^结果 · / })
    if (slotA === undefined || slotB === undefined) throw new Error('缺少候选结果')
    await click(slotB)
    await click(btn(editor, '替换当前帧'))
    await waitFor(() => expect(imgs(files)[1]).toBe(candB))

    await click(slotA)
    const writesBefore = files.writes.length
    files.mutateRemote((doc) =>
      patchShot1(doc, (s) => ({
        ...s,
        image_urls: s.image_urls.map((u, i) => (i === 1 ? 'https://ex.com/ext.png' : u)),
      })),
    )
    await reloadDoc(queryClient)
    await click(btn(editor, '替换当前帧'))
    expect(await within(editor).findByText(/该图片已发生变化/)).toBeVisible()
    expect(files.writes).toHaveLength(writesBefore)
    await click(btn(editor, '关闭图片编辑'))
    await waitFor(() => expect(btn(page, '编辑图片')).toHaveFocus())
    expect(within(page).queryByRole('button', { name: '有新结果 · 查看' })).toBeNull()
  })

  it('素材片推送/状态/回填、合成版播与下载上报、视频编辑器与播视频时上传交互', async () => {
    const failedJob = makeGenerationJob({
      createdAt: '2026-09-01T10:04:00Z',
      errorMessage: '上游返回了空结果。',
      request: { prompt: '失败版', shot: historyShot },
      shotIndex: 1,
      status: 'failed',
    })
    const composite = makeGenerationJob({
      createdAt: '2026-09-01T10:20:00Z',
      durationMs: 7000,
      finishedAt: '2026-09-01T10:21:00Z',
      operation: 'compose',
      outputUrl: 'https://example.com/v2.mp4',
      rootJobId: editableJob.id,
      shotIndex: 1,
      sourceJobId: editableJob.id,
    })
    const files = provide()
    let videoReads = 0
    let emptyTakes = false
    const tracking: unknown[] = []
    server.use(
      http.get('*/api/generations', ({ request }) => {
        const q = new URL(request.url).searchParams
        if (q.get('kind') === 'image' || emptyTakes) return HttpResponse.json({ items: [] })
        const rootId = q.get('rootJobId')
        if (rootId !== null)
          return HttpResponse.json({
            items: [composite, editableJob].filter((j) => j.rootJobId === rootId),
          })
        const live =
          ++videoReads === 1
            ? runningJob
            : { ...runningJob, outputUrl: 'https://ex.com/new.mp4', status: 'completed' as const }
        return HttpResponse.json({ items: [...jobs, live, failedJob, editableJob, composite] })
      }),
      http.post('*/api/tracking/events', async ({ request }) => {
        tracking.push(await request.json())
        return new HttpResponse(null, { status: 204 })
      }),
      http.get(
        composite.outputUrl ?? '',
        () =>
          new HttpResponse(new Uint8Array([1, 2]), { headers: { 'Content-Type': 'video/mp4' } }),
      ),
    )
    vi.stubGlobal(
      'URL',
      class extends URL {
        static override createObjectURL = () => 'blob:v'
        static override revokeObjectURL() {}
      },
    )
    const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    const { queryClient, router, socket } = await renderReader('/?shot=1&content=scene:1&frame=1')
    const page = await shot1()
    const player = () => within(page).queryByRole('group', { name: '播放器：生成的视频' })

    await pickTake(runningJob)
    expect(within(page).getByRole('status', { name: /^生成中，已用 [\d:]+$/ })).toBeVisible()
    act(() => socket.deliver(doneEvent({ id: runningJob.id, kind: 'video', shot_index: 1 })))
    await waitFor(() => expect(stageVideo(page)).toHaveAttribute('src', 'https://ex.com/new.mp4'))

    await pickTake(failedJob)
    expect(within(page).getByRole('alert')).toHaveTextContent('上游返回了空结果')
    act(() => btn(page, '下载视频').focus())
    expect(await screen.findByRole('tooltip')).toHaveTextContent('生成失败，无法下载视频')
    await click(btn(page, '回填提示词'))
    await waitFor(() =>
      expect(shot0(files)?.prompt.global_settings).toBe(historyShot.global_settings),
    )

    await pickTake(editableJob)
    expect(stageVideo(page)).toHaveAttribute('src', composite.outputUrl)
    await click(btn(page, '下载视频'))
    await waitFor(() =>
      expect(tracking).toEqual([{ jobId: composite.id, name: 'video.downloaded' }]),
    )
    expect(anchorClick).toHaveBeenCalledTimes(1)

    await click(btn(page, '编辑视频'))
    const dlg = await screen.findByRole('dialog', { name: /^编辑视频/ })
    await click(btn(await within(dlg).findByRole('group', { name: '查看方式' }), '版本'))
    const vList = within(await within(dlg).findByRole('group', { name: '视频版本' })).getAllByRole(
      'button',
    )
    expect(vList.map((b) => b.getAttribute('aria-label'))).toEqual(['V4', 'V2 原片'])
    await act(() => router.navigate({ href: '/?shot=1&content=scene:1&frame=1' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /^编辑视频/ })).toBeNull())

    fireEvent.dragEnter(player() ?? page, { dataTransfer: fileTransfer([imageFile()]) })
    expect(within(page).queryByText('松开可替换当前图片')).toBeNull()
    const releaseFail = delayedUpload(503)
    pasteImage(page, '镜头 1 的描述', png('失败.png'))
    await findChip(page, '镜头 1 的描述', '失败.png')
    await pickTake(editableJob)
    await act(async () => releaseFail())
    await within(editorOf(page, '镜头 1 的描述')).findByRole('img', { name: '上传失败' })
    expect(player()).toBeVisible()
    server.use(http.put('*/mock-oss/:id', () => new HttpResponse(null, { status: 200 })))
    await retryChip(page, '镜头 1 的描述', '失败.png')
    await waitFor(() => expect(imgs(files)).toHaveLength(4))

    await pickTake(editableJob)
    emptyTakes = true
    await act(() => queryClient.invalidateQueries())
    await waitFor(() => expect(player()).toBeNull())
  })

  it('样片分辨率分段、出片参数与转 1080p 状态流转、去重提交和错误提示', async () => {
    const M = 'vendor-a-seedance-2-5'
    const mk = (t: string, req: Record<string, unknown>, extra: Partial<GenerationJob> = {}) =>
      makeGenerationJob({
        createdAt: `2026-09-01T${t}Z`,
        outputUrl: 'https://ex.com/t.mp4',
        request: { model: M, ...req },
        shotIndex: 1,
        ...extra,
      })
    const draftTake = mk('10:00:00', { provider_options: { draft: true }, resolution: '480p' })
    const plainTake = mk('09:00:00', { resolution: '720p' })
    const run1080 = mk(
      '10:05:00',
      { draft_job_id: draftTake.id, resolution: '1080p' },
      { outputUrl: null, status: 'submitted' },
    )
    const done1080 = {
      ...run1080,
      outputUrl: 'https://ex.com/1080.mp4',
      status: 'completed' as const,
    }
    const videos: VideoGenerationIn[] = []
    const completions: unknown[] = []
    let currentJobs: GenerationJob[] = [plainTake, draftTake]
    let draftModels = VIDEO_MODELS.draftModels
    const holdConvert = deferred()
    let failConvert = false

    provide()
    server.use(
      http.get('*/api/generations', () => HttpResponse.json({ items: currentJobs })),
      http.get('*/api/generations/video-models', () =>
        HttpResponse.json({ ...VIDEO_MODELS, draftModels }),
      ),
      http.post('*/api/generations/video', async ({ request }) => {
        videos.push((await request.json()) as VideoGenerationIn)
        return HttpResponse.json({ task_id: runningJob.id }, { status: 202 })
      }),
      http.post('*/api/generations/video-draft-completions', async ({ request }) => {
        completions.push(await request.json())
        if (failConvert)
          return HttpResponse.json({ detail: '样片已过期，无法转 1080p' }, { status: 422 })
        await holdConvert.promise
        currentJobs = [plainTake, draftTake, run1080]
        return HttpResponse.json({ generation: run1080 }, { status: 202 })
      }),
    )

    const first = await renderReader('/?shot=1')
    const page = await shot1()
    const radio = (g: string, n: string) =>
      within(within(bar()).getByRole('radiogroup', { name: g })).getByRole('radio', { name: n })

    await waitFor(() => expect(radio('分辨率', '样片')).toBeVisible())
    await click(radio('分辨率', '样片'))
    await pickVideoModel('vendor-a-seedance-2-5-flash')
    expect(radio('分辨率', '720p')).toBeChecked()
    await click(radio('分辨率', '样片'))
    expect(await screen.findByRole('tooltip')).toHaveTextContent('该模型不支持样片')
    await pickVideoModel(M)
    await click(radio('分辨率', '样片'))
    await click(btn(bar(), '生成第 1 组'))
    await waitFor(() =>
      expect(videos[0]).toMatchObject({
        model: M,
        resolution: '480p',
        provider_options: { draft: true },
      }),
    )

    expect(within(await cardOf(draftTake)).getByText('样片')).toBeVisible()
    await pickTake(plainTake)
    expect(within(page).queryByRole('button', { name: /1080p$/ })).toBeNull()

    await pickTake(draftTake)
    const convert = btn(page, '转 1080p')
    await click(convert)
    await click(convert)
    await waitFor(() => expect(completions).toHaveLength(1))
    holdConvert.release()
    expect(completions).toEqual([{ conversationId: CONVERSATION_ID, draftJobId: draftTake.id }])
    await click(await within(page).findByRole('button', { name: '正在转 1080p' }))
    expect(await cardOf(run1080)).toHaveAttribute('aria-pressed', 'true')

    currentJobs = [draftTake, done1080]
    await act(() => first.queryClient.invalidateQueries())
    await pickTake(draftTake)
    await click(await within(page).findByRole('button', { name: '查看 1080p' }))
    expect(await cardOf(done1080)).toHaveAttribute('aria-pressed', 'true')

    failConvert = true
    currentJobs = [draftTake]
    await act(() => first.queryClient.invalidateQueries())
    await pickTake(draftTake)
    await click(btn(page, '转 1080p'))
    expect(await within(bar()).findByRole('alert', { name: /样片已过期/ })).toBeVisible()
    first.unmount()

    draftModels = []
    currentJobs = [draftTake, done1080]
    await renderReader('/?shot=1', true)
    const resGroup = within(bar()).getByRole('radiogroup', { name: '分辨率' })
    expect(
      within(resGroup)
        .getAllByRole('radio')
        .map((r) => r.textContent),
    ).toEqual(['480p', '720p'])
    await pickTake(draftTake)
    expect(btn(await shot1(), '查看 1080p')).toBeVisible()
  })

  it('素材片卡左上显示模型短名，标题栏摘要跟随选中与悬停的卡', async () => {
    const SD = 'vendor-a-seedance-2-5'
    const mk = (t: string, request: Record<string, unknown>, extra: Partial<GenerationJob> = {}) =>
      makeGenerationJob({
        createdAt: `2026-09-01T${t}Z`,
        outputUrl: 'https://ex.com/t.mp4',
        request,
        shotIndex: 1,
        ...extra,
      })
    const sdTake = mk('10:00:00', { model: SD, resolution: '720p' })
    const wanTake = mk('10:01:00', { model: 'happywan', resolution: '1080p' })
    const noModelTake = mk('10:02:00', { resolution: '480p' })
    const failedTake = mk('10:03:00', { model: SD }, { outputUrl: null, status: 'failed' })
    provide()
    server.use(
      http.get('*/api/generations', () =>
        HttpResponse.json({ items: [sdTake, wanTake, noModelTake, failedTake] }),
      ),
    )
    await renderReader('/?shot=1')
    const tray = await screen.findByRole('region', { name: '本组素材片' })
    const summaryOf = (model: string) => within(tray).getByTitle(model).closest('p')

    expect(within(await cardOf(sdTake)).getByText('SD2.5')).toBeVisible()
    expect(within(await cardOf(wanTake)).getByText('HappyWan')).toBeVisible()
    expect(within(await cardOf(noModelTake)).getByText('480p')).toBeVisible()

    await pickTake(sdTake)
    expect(summaryOf(SD)).toHaveTextContent('SD2.5 · 720p')
    await userEvent.hover(await cardOf(wanTake))
    expect(summaryOf('happywan')).toHaveTextContent('HappyWan · 1080p')
    await userEvent.unhover(await cardOf(wanTake))
    expect(summaryOf(SD)).toHaveTextContent('SD2.5 · 720p')

    await pickTake(failedTake)
    expect(summaryOf(SD)).toHaveTextContent('SD2.5 · 生成失败')
  })
})
