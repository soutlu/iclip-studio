import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { expect } from 'vitest'
import { USER_QUERY_KEY } from '@/shared/auth/session'
import { Toaster } from '@/shared/ui/toast'
import type { ArtifactRendererProps } from '@/shared/workbench'
import type { ShotsDocument } from '@/features/storyboard/shot-document'
import type { GenerationJob } from '@/features/storyboard/storyboard.api'
import { StoryboardReader } from '@/features/storyboard/components/storyboard-reader'
import { pasteFilesIntoComposer, pasteTextIntoComposer } from './editor'
import { makeGenerationJob } from './generation-job'
import { server } from './mocks/server'
import { renderWithProviders } from './render'

export const STORYBOARD_CONVERSATION_ID = 'ff2c1c0e-6c4f-4f0e-9a2b-0f2f3a4b5c6d'
export const STORYBOARD_PATH = 'video_shot.json'

export const STORYBOARD_ARTIFACT: ArtifactRendererProps['artifact'] = {
  id: `file:${STORYBOARD_PATH}`,
  source: { kind: 'file', path: STORYBOARD_PATH, version: 1 },
  title: '分镜',
  type: 'storyboard',
}

export const STORYBOARD_DOC: ShotsDocument = {
  aspect_ratio: '9:16',
  shots: [
    {
      index: 1,
      seconds: 8,
      image_urls: [
        'https://example.com/one.png',
        'https://example.com/two.png',
        'https://example.com/unassigned.png',
      ],
      prompt: {
        global_settings: '  人物和产品保持一致。\n剪辑形式：硬切。\n',
        timeline: [
          {
            timestamps: [0, 2.5],
            prompt: '  模特走出门厅 @Image2，再看向鞋面 @Image1。\n',
            image_indexes: [2, 1],
          },
          {
            timestamps: [3.25, 5],
            prompt: '共用同一帧继续动作 @Image2，再次看向 @Image1。',
            image_indexes: [2, 1],
          },
          { timestamps: [5, 6], prompt: '这里保留旁白，没有图片引用。', image_indexes: [] },
        ],
      },
    },
    {
      index: 2,
      seconds: 4,
      image_urls: ['https://example.com/other-group.png'],
      prompt: {
        global_settings: '第二组保持固定机位。',
        timeline: [
          { timestamps: [0, 4], prompt: '第二组展示穿着效果 @Image1。', image_indexes: [1] },
        ],
      },
    },
  ],
}

export const STORYBOARD_JOBS: GenerationJob[] = [
  makeGenerationJob({
    id: 'aba2268d-b27b-4fb5-a592-d952f4483b88',
    createdAt: '2026-09-01T10:00:00Z',
    outputUrl: 'https://example.com/take.mp4',
    request: { prompt: '本组生成时使用的历史描述。' },
    shotIndex: 1,
  }),
  makeGenerationJob({
    id: 'cdf9d301-fe78-4c9b-a4f7-c936621179f0',
    createdAt: '2026-09-01T10:01:00Z',
    request: { prompt: '另一组的历史描述。' },
    shotIndex: 2,
  }),
]

const historyPrompt = [
  '根据下面的全局设定要求和镜头描述生成一段写实视频。',
  '',
  '历史版参考锁定：人物和产品保持一致。',
  '剪辑形式：硬切。',
  '',
  '镜头：',
  '0–2.5秒 历史版：模特走出门厅 @Image2。',
  '2.5–6秒 历史版：转身看向鞋面 @Image1。',
  '不要生成字幕，不要生成背景音乐。',
].join('\n')

export const STORYBOARD_HISTORY_SHOT = {
  global_settings: '  历史版参考锁定：人物和产品保持一致。\n剪辑形式：硬切。\n',
  timeline: [
    { image_indexes: [2], prompt: '  历史版：模特走出门厅 @Image2。\n', timestamps: [0, 2.5] },
    { image_indexes: [1], prompt: '历史版：转身看向鞋面 @Image1。', timestamps: [2.5, 6] },
  ],
}

export const STORYBOARD_EDITABLE_JOB = makeGenerationJob({
  id: 'e5b1c0de-6c1e-4f1a-9b3d-8c0a1f2e3d40',
  createdAt: '2026-09-01T10:02:00Z',
  outputUrl: 'https://example.com/history.mp4',
  request: { prompt: historyPrompt, shot: STORYBOARD_HISTORY_SHOT },
  shotIndex: 1,
})

export const STORYBOARD_RUNNING_JOB = makeGenerationJob({
  id: 'b7e0f4c2-3d1a-4e5b-9c6d-7e8f9a0b1c2d',
  createdAt: '2026-09-01T10:03:00Z',
  request: { prompt: '刚提交的这一版。' },
  shotIndex: 1,
  status: 'submitted',
})

export const EMPTY_STORYBOARD_DOC: ShotsDocument = {
  aspect_ratio: '9:16',
  shots: [
    {
      index: 1,
      image_urls: [],
      seconds: 6,
      prompt: {
        global_settings: '人物和场景保持一致。',
        timeline: [
          { timestamps: [0, 3], prompt: '无图镜头一。', image_indexes: [] },
          { timestamps: [3, 6], prompt: '无图镜头二。', image_indexes: [] },
        ],
      },
    },
  ],
}

export const provideStoryboard = (
  content: ShotsDocument | string = STORYBOARD_DOC,
  version = 1,
) => {
  let stored = typeof content === 'string' ? content : JSON.stringify(content)
  let storedVersion = version
  let failure: string | undefined
  const writes: { content: string; expectedVersion: number }[] = []
  server.use(
    http.get('*/api/conversations/:conversationId/workspace/files', () =>
      HttpResponse.json({ files: [{ path: STORYBOARD_PATH, version: storedVersion }] }),
    ),
    http.get('*/api/conversations/:conversationId/workspace/file', () =>
      HttpResponse.json({
        file: { content: stored, path: STORYBOARD_PATH, version: storedVersion },
      }),
    ),
    http.put('*/api/conversations/:conversationId/workspace/file', async ({ request }) => {
      const body = (await request.json()) as { content: string; expectedVersion: number }
      writes.push(body)
      if (failure !== undefined) return HttpResponse.json({ detail: failure }, { status: 503 })
      if (body.expectedVersion !== storedVersion)
        return HttpResponse.json({ detail: '版本冲突' }, { status: 409 })
      stored = body.content
      storedVersion += 1
      return HttpResponse.json({
        file: { content: stored, path: STORYBOARD_PATH, version: storedVersion },
      })
    }),
    http.get('*/api/generations', ({ request }) => {
      const kind = new URL(request.url).searchParams.get('kind')
      return HttpResponse.json({
        items: STORYBOARD_JOBS.filter((job) => kind === null || job.kind === kind),
      })
    }),
  )
  return {
    writes,
    snapshot: () => JSON.parse(stored) as ShotsDocument,
    failSave: (message: string | undefined) => {
      failure = message
    },
  }
}

export const imageFile = () => new File(['image bytes'], '新帧.png', { type: 'image/png' })

export const replaceText = async (editor: HTMLElement, text: string) => {
  editor.focus()
  await userEvent.keyboard('{Control>}a{/Control}')
  pasteTextIntoComposer(editor, text)
}

export const delayedUpload = (status = 200) => {
  let release = () => {}
  const pending = new Promise<void>((resolve) => {
    release = resolve
  })
  server.use(
    http.put('*/mock-oss/:uploadId', async () => {
      await pending
      return new HttpResponse(null, { status })
    }),
  )
  return release
}

export const renderStoryboardReader = async (
  initialPath = '/?shot=1&content=scene:1',
  readOnly = false,
) => {
  const rendered = await renderWithProviders(
    <>
      <StoryboardReader
        artifact={STORYBOARD_ARTIFACT}
        conversationId={STORYBOARD_CONVERSATION_ID}
        readOnly={readOnly}
      />
      <Toaster />
    </>,
    { initialPath },
  )
  await waitFor(() => expect(rendered.queryClient.getQueryData(USER_QUERY_KEY)).toBeTruthy())
  return rendered
}

export const findTakes = async () =>
  within(await screen.findByRole('region', { name: '本组素材片' })).getAllByRole('listitem')

export const takeTimes = (takes: HTMLElement[]) =>
  takes.map((take) => take.querySelector('time')?.getAttribute('datetime'))

export const takeCard = (take: HTMLElement) => within(take).getByRole('button')

export const segmentOf = (page: HTMLElement, name: string) =>
  within(page).getByRole('group', { name })

export const editorOf = (page: HTMLElement, name: string) =>
  within(page).getByRole('textbox', { name })

export const pasteImage = (page: HTMLElement, name: string, file = imageFile()) =>
  pasteFilesIntoComposer(editorOf(page, name), [file])

export const findChip = (page: HTMLElement, name: string, file = '新帧.png') =>
  within(editorOf(page, name)).findByText(file)

export const retryChip = async (page: HTMLElement, name: string, file = '新帧.png') => {
  fireEvent.click(await findChip(page, name, file))
  const card = await screen.findByRole('dialog', { name: `${file}上传失败` })
  await userEvent.click(within(card).getByRole('button', { name: '重试' }))
}

export const fileTransfer = (files: File[]) => ({
  files,
  items: files.map((file) => ({ kind: 'file', type: file.type, webkitGetAsEntry: () => null })),
  types: ['Files'],
})

export const countSigns = () => {
  const counter = { signs: 0 }
  server.events.on('request:start', ({ request }) => {
    if (request.method === 'POST' && request.url.includes('/uploads/sign')) counter.signs += 1
  })
  return counter
}

export const groupPill = () => screen.getByRole('button', { name: /展开镜头组列表/ })

export const openShot = async (index: number) => {
  await userEvent.click(groupPill())
  const list = await screen.findByRole('menu', { name: '镜头组列表' })
  await userEvent.click(
    within(list).getByRole('menuitemradio', { name: new RegExp(`^第 ${index} 组`) }),
  )
}
