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

export const CONVERSATION = 'conversation-1'
export const ROOT_URL = 'https://example.com/root.mp4'
export const EDITED_URL = 'https://example.com/edited.mp4'
export const OTHER_URL = 'https://example.com/other.mp4'
export const COMPOSITE_URL = 'https://example.com/composite.mp4'
export const ROOT_ID = '0f6a2c9e-8d4b-4c1e-9a7f-3b5d6e8f1a2b'
export const EDIT_ID = '1a2b3c4d-1111-4111-8111-111111111111'
export const SECOND_EDIT_ID = '2b3c4d5e-2222-4222-8222-222222222222'
export const COMPOSITE_ID = '3c4d5e6f-3333-4333-8333-333333333333'

export const root = makeGenerationJob({ id: ROOT_ID, outputUrl: ROOT_URL, shotIndex: 1 })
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
  files.set(ROOT_URL, { keyframes: [0, 1, 2, 3, 4, 5, 6, 7], duration: 8 })
  files.set(COMPOSITE_URL, { keyframes: [0, 2, 5], duration: 9 })
  files.set(EDITED_URL, { keyframes: [0, 1, 2], duration: 3 })
  files.set(OTHER_URL, { keyframes: [0], duration: 1.5 })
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
      conversationId={CONVERSATION}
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
    rootJobId: ROOT_ID,
    sourceJobId: ROOT_ID,
    rangeStartMs: 2000,
    rangeEndMs: 4000,
    outputUrl: EDITED_URL,
    durationMs: 3000,
    shotIndex: 1,
    request: { prompt: '把背景换成海边' },
    createdAt: '2026-09-16T10:02:00Z',
    ...overrides,
  })

export const composite = (overrides: Partial<GenerationJob> = {}) =>
  makeGenerationJob({
    operation: 'compose',
    rootJobId: ROOT_ID,
    sourceJobId: ROOT_ID,
    outputUrl: COMPOSITE_URL,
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

export const timeline = () => screen.findByRole('region', { name: '视频编辑时间线' })
export const originalTrack = async () =>
  within(await timeline()).getByRole('group', { name: '原片' })
export const shot = async (no: number) =>
  within(await originalTrack()).getByRole('button', { name: new RegExp(`^镜头 ${no} ·`) })
export const editTrack = () => screen.getByRole('group', { name: '编辑片段' })
export const block = (name: RegExp | string) => within(editTrack()).getByRole('button', { name })
export const partEye = (name: RegExp | string) =>
  within(within(editTrack()).getByRole('group', { name })).getByRole('button', {
    name: /选用该片段$/,
  })
export const shotEye = (no: number) =>
  within(screen.getByRole('group', { name: '原片' })).getByRole('button', {
    name: new RegExp(`^(关闭|开启)镜头 ${no}$`),
  })
export const storeWholeEdit = () =>
  window.localStorage.setItem(
    draftStorageKey(CONVERSATION, ROOT_ID),
    JSON.stringify({
      entries: [
        ...[1, 2].map((no) => ({ kind: 'shot', no, t0: no - 1, t1: no })),
        ...[1, 2, 3].map((seg) => ({ kind: 'edit', editId: EDIT_ID, seg, t0: seg - 1, t1: seg })),
        ...[5, 6, 7, 8].map((no) => ({ kind: 'shot', no, t0: no - 1, t1: no })),
      ],
      closed: [],
    }),
  )
export const draftTrack = () => screen.getByRole('group', { name: '草稿' })
export const draftNames = () =>
  within(draftTrack())
    .getAllByRole('button')
    .map((button) => button.getAttribute('aria-label'))

export const card = () => screen.queryByRole('region', { name: 'AI 改段' })
export const openCard = () => screen.getByRole('region', { name: 'AI 改段' })
export const smallCard = (name: RegExp | string) => screen.getByRole('region', { name })
export const requestBox = () => within(openCard()).getByLabelText('修改要求')
export const generateButton = () => within(openCard()).getByRole('button', { name: '生成视频' })
export const viewButton = (name: '版本' | '剪辑') =>
  within(screen.getByRole('group', { name: '查看方式' })).getByRole('button', { name })
export const versionRows = () => screen.getByRole('group', { name: '视频版本' })
export const versionButton = (label: string) =>
  within(versionRows()).getByRole('button', { name: label })
export const findVersion = async (label: string) =>
  within(await screen.findByRole('group', { name: '视频版本' })).findByRole('button', {
    name: label,
  })
export const controls = () => screen.getByRole('group', { name: '播放控件' })
export const failureNotice = () => within(controls()).queryByRole('button', { name: /失败：/ })
export const buttonNames = (container: HTMLElement) =>
  within(container)
    .getAllByRole('button')
    .map((button) => button.getAttribute('aria-label') ?? button.textContent)
export const composeButton = () =>
  within(controls()).getByRole('button', { name: /合成新版本|正在合成/ })
export const playhead = () => screen.getByRole('slider', { name: '时间线播放位置' })
export const playButton = () => screen.getByRole('button', { name: '播放' })
export const readyToPlay = () =>
  waitFor(() => expect(playButton()).not.toHaveAttribute('aria-disabled'))
