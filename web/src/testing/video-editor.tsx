import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { expect, vi } from 'vitest'
import { Toaster } from '@/shared/ui/toast'
import type { GenerationJob } from '@/features/storyboard/storyboard.api'
import { draftStorageKey } from '@/features/storyboard/video-editor/use-draft'
import { VideoEditor } from '@/features/storyboard/video-editor/video-editor'
import { makeGenerationJob } from './generation-job'
import { stubIntersectionObserver } from './intersection-observer'
import { server } from './mocks/server'
import { renderWithProviders } from './render'
import { VIDEO_MODELS } from './video-models'

export const FIX = {
  conversation: 'conversation-1',
  rootUrl: 'https://example.com/root.mp4',
  editedUrl: 'https://example.com/edited.mp4',
  otherUrl: 'https://example.com/other.mp4',
  compositeUrl: 'https://example.com/composite.mp4',
  rootId: '0f6a2c9e-8d4b-4c1e-9a7f-3b5d6e8f1a2b',
  editId: '1a2b3c4d-1111-4111-8111-111111111111',
  secondEditId: '2b3c4d5e-2222-4222-8222-222222222222',
  compositeId: '3c4d5e6f-3333-4333-8333-333333333333',
} as const

export const root = makeGenerationJob({ id: FIX.rootId, outputUrl: FIX.rootUrl, shotIndex: 1 })
export const rootWithShotPrompts = makeGenerationJob({
  ...root,
  request: {
    shot: {
      global_settings: '写实',
      timeline: [
        { timestamps: [0, 2], prompt: '推着单车走过', image_indexes: [] },
        { timestamps: [2, 8], prompt: '停在面包店门口', image_indexes: [] },
      ],
    },
  },
})

let stageNetworkState: number = HTMLMediaElement.NETWORK_LOADING

export const stopVideoDownload = () => {
  stageNetworkState = HTMLMediaElement.NETWORK_IDLE
  fireEvent.suspend(screen.getByLabelText('视频播放器'))
}

export const setupVideoEditorEnv = (
  files: Map<string, { keyframes: number[]; duration: number }>,
) => {
  server.use(
    http.get('*/api/generations/video-models', () =>
      HttpResponse.json({ ...VIDEO_MODELS, default: 'wan3.0-video' }),
    ),
  )
  files.set(FIX.rootUrl, { keyframes: [0, 1, 2, 3, 4, 5, 6, 7], duration: 8 })
  files.set(FIX.compositeUrl, { keyframes: [0, 2, 5], duration: 9 })
  files.set(FIX.editedUrl, { keyframes: [0, 1, 2], duration: 3 })
  files.set(FIX.otherUrl, { keyframes: [0], duration: 1.5 })
  window.localStorage.clear()
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
  const src = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'src')
  vi.spyOn(HTMLMediaElement.prototype, 'src', 'set').mockImplementation(function (
    this: HTMLMediaElement,
    url: string,
  ) {
    src?.set?.call(this, url)
    if (!this.isConnected) queueMicrotask(() => this.dispatchEvent(new Event('loadedmetadata')))
  })
  vi.spyOn(HTMLVideoElement.prototype, 'videoWidth', 'get').mockReturnValue(720)
  vi.spyOn(HTMLVideoElement.prototype, 'videoHeight', 'get').mockReturnValue(1280)
  stubIntersectionObserver()
  stageNetworkState = HTMLMediaElement.NETWORK_LOADING
  vi.spyOn(HTMLMediaElement.prototype, 'networkState', 'get').mockImplementation(
    () => stageNetworkState,
  )
}

export const editorOf = (video = root) => (
  <>
    <VideoEditor
      conversationId={FIX.conversation}
      loading={false}
      onClose={() => {}}
      shotIndex={1}
      video={video}
    />
    <Toaster />
  </>
)

export const renderEditor = (video = root) =>
  renderWithProviders(editorOf(video), { initialPath: '/c/test' })

export const editSegment = (overrides: Partial<GenerationJob> = {}) =>
  makeGenerationJob({
    rootJobId: FIX.rootId,
    sourceJobId: FIX.rootId,
    rangeStartMs: 2000,
    rangeEndMs: 4000,
    outputUrl: FIX.editedUrl,
    durationMs: 3000,
    shotIndex: 1,
    request: { prompt: '把背景换成海边' },
    createdAt: '2026-09-16T10:02:00Z',
    ...overrides,
  })

export const composite = (overrides: Partial<GenerationJob> = {}) =>
  makeGenerationJob({
    operation: 'compose',
    rootJobId: FIX.rootId,
    sourceJobId: FIX.rootId,
    outputUrl: FIX.compositeUrl,
    shotIndex: 1,
    createdAt: '2026-09-16T10:05:00Z',
    finishedAt: '2026-09-16T10:06:00Z',
    ...overrides,
  })

export const serveJobs = (items: () => readonly GenerationJob[]) =>
  server.use(
    http.get('*/api/generations', ({ request }) => {
      const rootJobId = new URL(request.url).searchParams.get('rootJobId')
      return HttpResponse.json({
        items: items().filter((job) => rootJobId === null || job.rootJobId === rootJobId),
      })
    }),
  )

export const serveChain = (items: readonly GenerationJob[]) => serveJobs(() => items)

export const captureVideoEdits = (
  onSubmit?: (body: Record<string, unknown>) => GenerationJob | void,
) => {
  const submitted: Record<string, unknown>[] = []
  server.use(
    http.post('*/api/generations/video-edits', async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>
      submitted.push(body)
      const generation =
        onSubmit?.(body) ?? editSegment({ status: 'submitted', outputUrl: null, durationMs: null })
      return HttpResponse.json({ generation }, { status: 202 })
    }),
  )
  return submitted
}

export const videoFile = () => new HttpResponse(new Uint8Array([1, 2, 3]))
export const downloaded = (jobId: string) => ({ jobId, name: 'video.downloaded' })
export const watchDownloads = (respond: () => Response | Promise<Response> = videoFile) => {
  const calls: unknown[] = []
  server.use(
    http.get('https://example.com/:file', ({ request }) => {
      calls.push(request.url)
      return respond()
    }),
    http.post('*/api/tracking/events', async ({ request }) => {
      calls.push(await request.json())
      return new HttpResponse(null, { status: 204 })
    }),
  )
  vi.stubGlobal(
    'URL',
    class extends URL {
      static override createObjectURL = () => 'blob:http://localhost/video'
      static override revokeObjectURL() {}
    },
  )
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  return calls
}

export const storeWholeEdit = () =>
  window.localStorage.setItem(
    draftStorageKey(FIX.conversation, FIX.rootId),
    JSON.stringify({
      entries: [
        ...[1, 2].map((no) => ({ kind: 'shot', no, t0: no - 1, t1: no })),
        ...[1, 2, 3].map((seg) => ({
          kind: 'edit',
          editId: FIX.editId,
          seg,
          t0: seg - 1,
          t1: seg,
        })),
        ...[5, 6, 7, 8].map((no) => ({ kind: 'shot', no, t0: no - 1, t1: no })),
      ],
      closed: [],
    }),
  )

export const mockRect = (width: number, height = 200) =>
  vi
    .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
    .mockReturnValue(DOMRect.fromRect({ x: 0, y: 0, width, height }))

export const ui = {
  timeline: () => screen.findByRole('region', { name: '视频编辑时间线' }),
  originalTrack: async () => within(await ui.timeline()).getByRole('group', { name: '原片' }),
  shot: async (no: number) =>
    within(await ui.originalTrack()).getByRole('button', { name: new RegExp(`^镜头 ${no} ·`) }),
  editTrack: () => screen.getByRole('group', { name: '编辑片段' }),
  findEditBtn: async (name: RegExp | string) => {
    await ui.originalTrack()
    return within(ui.editTrack()).findByRole('button', { name })
  },
  block: (name: RegExp | string) => within(ui.editTrack()).getByRole('button', { name }),
  partEye: (name: RegExp | string) =>
    within(within(ui.editTrack()).getByRole('group', { name })).getByRole('button', {
      name: /选用该片段$/,
    }),
  shotEye: (no: number) =>
    within(screen.getByRole('group', { name: '原片' })).getByRole('button', {
      name: new RegExp(`^(关闭|开启)镜头 ${no}$`),
    }),
  draftTrack: () => screen.getByRole('group', { name: '草稿' }),
  draftBtn: (name: RegExp | string) => within(ui.draftTrack()).getByRole('button', { name }),
  draftNames: () =>
    within(ui.draftTrack())
      .getAllByRole('button')
      .map((btn) => btn.getAttribute('aria-label')),
  stageVideo: () => screen.getByLabelText<HTMLVideoElement>('视频播放器'),
  stageLabel: () => screen.queryByText(/^原片 · 镜头/),
  card: () => screen.queryByRole('region', { name: 'AI 改段' }),
  openCard: () => screen.getByRole('region', { name: 'AI 改段' }),
  smallCard: (name: RegExp | string) => screen.getByRole('region', { name }),
  requestBox: () => within(ui.openCard()).getByLabelText('修改要求'),
  generateButton: () => within(ui.openCard()).getByRole('button', { name: '生成视频' }),
  viewButton: (name: '版本' | '剪辑') =>
    within(screen.getByRole('group', { name: '查看方式' })).getByRole('button', { name }),
  versionRows: () => screen.getByRole('group', { name: '视频版本' }),
  versionButton: (label: string) => within(ui.versionRows()).getByRole('button', { name: label }),
  findVersion: async (label: string) =>
    within(await screen.findByRole('group', { name: '视频版本' })).findByRole('button', {
      name: label,
    }),
  controls: () => screen.getByRole('group', { name: '播放控件' }),
  failureNotice: () => within(ui.controls()).queryByRole('button', { name: /失败：/ }),
  buttonNames: (container: HTMLElement) =>
    within(container)
      .getAllByRole('button')
      .map((btn) => btn.getAttribute('aria-label') ?? btn.textContent),
  composeButton: () => within(ui.controls()).getByRole('button', { name: /合成新版本|正在合成/ }),
  playhead: () => screen.getByRole('slider', { name: '时间线播放位置' }),
  playButton: () => screen.getByRole('button', { name: '播放' }),
  readyToPlay: () => waitFor(() => expect(ui.playButton()).not.toHaveAttribute('aria-disabled')),
  dragSlider: (name: string, id: number, fromX: number, toX: number) => {
    const handle = Object.assign(screen.getByRole('slider', { name }), {
      setPointerCapture: () => undefined,
      hasPointerCapture: () => true,
      releasePointerCapture: () => undefined,
    })
    fireEvent.pointerDown(handle, { pointerId: id, button: 0, clientX: fromX })
    fireEvent.pointerMove(handle, { pointerId: id, clientX: toX })
    return handle
  },
}
