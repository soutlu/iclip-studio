import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { expect } from 'vitest'
import { USER_QUERY_KEY } from '@/shared/auth/session'
import { Toaster } from '@/shared/ui/toast'
import type { ArtifactRendererProps } from '@/shared/workbench'
import type { Shot, ShotsDocument } from '@/features/storyboard/shot-document'
import type { GenerationJob } from '@/features/storyboard/storyboard.api'
import { StoryboardReader } from '@/features/storyboard/components/storyboard-reader'
import { pasteFilesIntoComposer, pasteTextIntoComposer } from './editor'
import { makeGenerationJob } from './generation-job'
import { server } from './mocks/server'
import { renderWithProviders } from './render'

export const STORYBOARD_CONVERSATION_ID = 'ff2c1c0e-6c4f-4f0e-9a2b-0f2f3a4b5c6d'
export const STORYBOARD_PATH = 'video_shot.json'

const STORYBOARD_ARTIFACT: ArtifactRendererProps['artifact'] = {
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
  request: { prompt: '历史提示词', shot: STORYBOARD_HISTORY_SHOT },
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

export const deferred = () => {
  let release = () => {}
  const promise = new Promise<void>((resolve) => {
    release = resolve
  })
  return { promise, release }
}

export const provideStoryboard = (
  content: ShotsDocument | string = STORYBOARD_DOC,
  version = 1,
) => {
  let stored = typeof content === 'string' ? content : JSON.stringify(content)
  let storedVersion = version
  let failure: string | undefined
  let saveDelay: Promise<void> | undefined
  let readDelay: Promise<void> | undefined
  const reads: number[] = []
  const writes: { content: string; expectedVersion: number; path: string }[] = []
  server.use(
    http.get('*/api/conversations/:conversationId/workspace/files', () =>
      HttpResponse.json({ files: [{ path: STORYBOARD_PATH, version: storedVersion }] }),
    ),
    http.get('*/api/conversations/:conversationId/workspace/file', async () => {
      const snapshot = { content: stored, path: STORYBOARD_PATH, version: storedVersion }
      reads.push(snapshot.version)
      await readDelay
      return HttpResponse.json({ file: snapshot })
    }),
    http.put('*/api/conversations/:conversationId/workspace/file', async ({ request }) => {
      const body = (await request.json()) as {
        content: string
        expectedVersion: number
        path: string
      }
      writes.push(body)
      await saveDelay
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
    reads,
    writes,
    snapshot: () => JSON.parse(stored) as ShotsDocument,
    failSave: (message: string | undefined) => {
      failure = message
    },
    delaySave: (delay: Promise<void> | undefined) => {
      saveDelay = delay
    },
    delayRead: (delay: Promise<void> | undefined) => {
      readDelay = delay
    },
    mutateRemote: (update: (doc: ShotsDocument) => ShotsDocument) => {
      stored = JSON.stringify(update(JSON.parse(stored) as ShotsDocument))
      storedVersion += 1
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
  const gate = deferred()
  server.use(
    http.put('*/mock-oss/:uploadId', async () => {
      await gate.promise
      return new HttpResponse(null, { status })
    }),
  )
  return gate.release
}

export const renderStoryboardReader = async (
  initialPath = '/?shot=1&content=scene:1',
  readOnly = false,
  saveDelayMs = 20,
) => {
  const rendered = await renderWithProviders(
    <>
      <StoryboardReader
        artifact={STORYBOARD_ARTIFACT}
        conversationId={STORYBOARD_CONVERSATION_ID}
        readOnly={readOnly}
        saveDelayMs={saveDelayMs}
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

export const patchShot1 = (doc: ShotsDocument, patch: (shot: Shot) => Shot): ShotsDocument => ({
  ...doc,
  shots: doc.shots.map((shot) => (shot.index === 1 ? patch(shot) : shot)),
})

export const openShot = async (index: number) => {
  await userEvent.click(groupPill())
  const list = await screen.findByRole('menu', { name: '镜头组列表' })
  await userEvent.click(
    within(list).getByRole('menuitemradio', { name: new RegExp(`^第 ${index} 组`) }),
  )
}

export const videoModelButton = () =>
  within(screen.getByRole('group', { name: '出片工具栏' })).getByRole('button', {
    name: '视频模型',
  })

/** 打开出片栏的视频模型菜单；菜单项的 title 是完整模型 id。 */
export const openVideoModelMenu = async () => {
  await userEvent.click(videoModelButton())
  return screen.findByRole('menu', { name: '视频模型' })
}

export const pickVideoModel = async (model: string) => {
  await userEvent.click(within(await openVideoModelMenu()).getByTitle(model))
}
