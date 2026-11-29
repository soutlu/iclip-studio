import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Toaster } from '@/shared/ui/toast'
import { workspaceQueryKeys, type ArtifactRendererProps } from '@/shared/workbench'
import { pasteFilesIntoComposer, pasteTextIntoComposer } from '@/testing/editor'
import { USER_QUERY_KEY } from '@/shared/auth/session'
import { loginAs, mockAuthUser } from '@/testing/mocks/handlers'
import { server } from '@/testing/mocks/server'
import { renderWithProviders } from '@/testing/render'
import { openAddImage } from '@/testing/storyboard'
import type { ShotsDocument } from '../shot-document'
import { StoryboardReader } from './storyboard-reader'

const PATH = 'video_shot.json'
const CONVERSATION_ID = 'ff2c1c0e-6c4f-4f0e-9a2b-0f2f3a4b5c6d'
const deferred = () => {
  let release = () => {}
  const promise = new Promise<void>((resolve) => {
    release = resolve
  })
  return { promise, release }
}
const artifact: ArtifactRendererProps['artifact'] = {
  id: `file:${PATH}`,
  source: { kind: 'file', path: PATH, version: 1 },
  title: '完全复刻',
  type: 'storyboard',
}
const fixture: ShotsDocument = {
  aspect_ratio: '9:16',
  shots: [
    {
      index: 1,
      seconds: 8,
      image_urls: ['https://example.com/person.png', 'https://example.com/product.png'],
      prompt: {
        global_settings: '人物参照 @Image1。产品参照 @Image2。',
        timeline: [
          { timestamps: [0, 4], prompt: '展示者拿起产品。', image_indexes: [] },
          { timestamps: [4, 8], prompt: '展示者展示产品侧面。', image_indexes: [] },
        ],
      },
    },
  ],
}

const provide = (document = fixture) => {
  let stored = structuredClone(document)
  let version = 1
  let saveError = false
  let saveDelay: Promise<void> | undefined
  let readDelay: Promise<void> | undefined
  const reads: number[] = []
  const writes: { content: string; expectedVersion: number; path: string }[] = []
  const submissions: unknown[] = []
  const events: string[] = []
  server.use(
    http.get('*/api/conversations/:conversationId/workspace/file', async ({ request }) => {
      if (new URL(request.url).searchParams.get('path') !== PATH)
        return HttpResponse.json({ detail: '文件不存在' }, { status: 404 })
      const snapshot = { content: JSON.stringify(stored), path: PATH, version }
      reads.push(snapshot.version)
      await readDelay
      return HttpResponse.json({ file: snapshot })
    }),
    http.put('*/api/conversations/:conversationId/workspace/file', async ({ request }) => {
      const body = (await request.json()) as {
        content: string
        path: string
        expectedVersion: number
      }
      writes.push(body)
      await saveDelay
      if (saveError) return HttpResponse.json({ detail: '写入暂时不可用' }, { status: 503 })
      if (body.expectedVersion !== version)
        return HttpResponse.json({ detail: '版本冲突' }, { status: 409 })
      stored = JSON.parse(body.content) as ShotsDocument
      version += 1
      events.push('save')
      return HttpResponse.json({ file: { path: PATH, content: body.content, version } })
    }),
    http.get('*/api/generations', () => HttpResponse.json({ items: [] })),
    http.get('*/api/generations/video-models', () =>
      HttpResponse.json({
        items: ['seedance_2.0'],
        default: 'seedance_2.0',
        clipModels: [],
        draftModels: [],
      }),
    ),
    http.post('*/api/generations/video', async ({ request }) => {
      submissions.push(await request.json())
      events.push('generate')
      return HttpResponse.json({ task_id: 'a1b2c3d4', status: 'submitted' }, { status: 202 })
    }),
  )
  return {
    reads,
    writes,
    submissions,
    events,
    delayRead: (delay: Promise<void> | undefined) => {
      readDelay = delay
    },
    delaySave: (delay: Promise<void> | undefined) => {
      saveDelay = delay
    },
    removeLastScene: () => {
      stored.shots = stored.shots.map((shot) => ({
        ...shot,
        prompt: { ...shot.prompt, timeline: shot.prompt.timeline.slice(0, -1) },
      }))
      version += 1
    },
    rewriteLastScene: (prompt: string) => {
      stored.shots = stored.shots.map((shot) => ({
        ...shot,
        prompt: {
          ...shot.prompt,
          timeline: shot.prompt.timeline.map((scene, index, all) =>
            index === all.length - 1 ? { ...scene, prompt } : scene,
          ),
        },
      }))
      version += 1
    },
    stored: () => stored,
    failSave: () => {
      saveError = true
    },
    changeAspect: () => {
      stored.aspect_ratio = '16:9'
      version += 1
    },
    changeRemote: (shotIndex?: number) => {
      stored.shots = stored.shots.map((shot) =>
        shotIndex !== undefined && shot.index !== shotIndex
          ? shot
          : {
              ...shot,
              prompt: { ...shot.prompt, global_settings: '远端改动 @Image1。' },
            },
      )
      version += 1
    },
  }
}
const renderReader = async () => {
  const rendered = await renderWithProviders(
    <>
      <StoryboardReader artifact={artifact} conversationId={CONVERSATION_ID} readOnly={false} />
      <Toaster />
    </>,
    { initialPath: '/?shot=1' },
  )
  await waitFor(() => expect(rendered.queryClient.getQueryData(USER_QUERY_KEY)).toBeTruthy())
  return rendered
}
const replaceText = async (editor: HTMLElement, text: string) => {
  editor.focus()
  await userEvent.keyboard('{Control>}a{/Control}')
  pasteTextIntoComposer(editor, text)
}

describe('StoryboardReader 全局设定与参考图', () => {
  beforeEach(() => {
    loginAs(mockAuthUser)
    vi.stubGlobal('createImageBitmap', async () => ({ close: () => {}, height: 800, width: 600 }))
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })
  it('全局设定的图在舞台上逐帧切，切图不修改引用，切到无图镜头后舞台留空', async () => {
    const state = provide()
    await renderReader()
    const global = await screen.findByRole('group', { name: '全局设定' })
    expect(global).toHaveAttribute('aria-current', 'true')
    expect(within(global).getAllByRole('button', { name: /^查看第 \d+ 帧$/ })).toHaveLength(2)
    await userEvent.click(screen.getByRole('button', { name: '下一帧' }))
    expect(await screen.findByRole('img', { name: '镜头组 1 第 2 帧' })).toHaveAttribute(
      'src',
      fixture.shots[0]?.image_urls[1],
    )
    expect(screen.getByRole('textbox', { name: '全局设定' })).toBeVisible()
    expect(state.writes).toEqual([])
    await userEvent.click(screen.getByRole('button', { name: '镜头 1' }))
    expect(screen.getByRole('button', { name: '镜头 1' })).toHaveFocus()
    expect(global).toHaveAttribute('aria-current', 'false')
    expect(screen.getByRole('group', { name: '镜头 1' })).toHaveAttribute('aria-current', 'true')
    expect(screen.getByRole('textbox', { name: '镜头 1 的描述' })).toHaveTextContent(
      '展示者拿起产品。',
    )
    expect(screen.queryByRole('button', { name: '打开原图' })).not.toBeInTheDocument()
    expect(state.writes).toEqual([])
  })
  it('编辑全局设定与镜头正文后先保存再提交同一内容', async () => {
    const state = provide()
    await renderReader()
    await replaceText(
      await screen.findByRole('textbox', { name: '全局设定' }),
      '新设定 @Image1 与 @Image2。',
    )
    await userEvent.click(screen.getByRole('button', { name: '镜头 2' }))
    await replaceText(screen.getByRole('textbox', { name: '镜头 2 的描述' }), '展示者转动产品。')
    await userEvent.click(screen.getByRole('button', { name: '生成第 1 组' }))
    await waitFor(() => expect(state.submissions).toHaveLength(1))
    expect(state.events.at(-1)).toBe('generate')
    expect(state.events.slice(0, -1)).toContain('save')
    expect(state.writes[0]?.path).toBe(PATH)
    expect(state.stored().shots[0]?.prompt.timeline.map((item) => item.image_indexes)).toEqual([
      [],
      [],
    ])
    expect(state.submissions[0]).toMatchObject({
      shot: state.stored().shots[0]?.prompt,
      reference_image_urls: fixture.shots[0]?.image_urls,
      shot_index: 1,
    })
  })
  it('保存合并远端画幅变化后生成使用已落盘的新画幅', async () => {
    const state = provide()
    await renderReader()
    await userEvent.click(await screen.findByRole('button', { name: '镜头 1' }))
    await replaceText(await screen.findByRole('textbox', { name: '镜头 1 的描述' }), '新动作。')
    state.changeAspect()
    await userEvent.click(screen.getByRole('button', { name: '生成第 1 组' }))
    await waitFor(() => expect(state.submissions).toHaveLength(1))
    expect(state.stored().aspect_ratio).toBe('16:9')
    expect(state.submissions[0]).toMatchObject({
      aspect_ratio: '16:9',
      shot: state.stored().shots[0]?.prompt,
    })
  })

  it('保存失败保留草稿并阻止生成', async () => {
    const state = provide()
    state.failSave()
    await renderReader()
    await userEvent.click(await screen.findByRole('button', { name: '镜头 1' }))
    await replaceText(
      await screen.findByRole('textbox', { name: '镜头 1 的描述' }),
      '未保存的动作。',
    )
    await userEvent.click(screen.getByRole('button', { name: '生成第 1 组' }))
    expect(await screen.findByRole('button', { name: '重试保存' })).toBeInTheDocument()
    expect(state.submissions).toEqual([])
    expect(screen.getByRole('textbox', { name: '镜头 1 的描述' })).toHaveTextContent(
      '未保存的动作。',
    )
  })
  it('远端同组变化时处理冲突后才继续保存', async () => {
    const state = provide()
    await renderReader()
    await userEvent.click(await screen.findByRole('button', { name: '镜头 1' }))
    await replaceText(await screen.findByRole('textbox', { name: '镜头 1 的描述' }), '本地动作。')
    state.changeRemote(1)
    await userEvent.click(screen.getByRole('button', { name: '生成第 1 组' }))
    const dialog = await screen.findByRole('dialog', { name: '分镜版本冲突' })
    expect(state.submissions).toEqual([])
    await userEvent.click(within(dialog).getByRole('button', { name: '保留我的修改' }))
    await waitFor(() =>
      expect(state.stored().shots[0]?.prompt.timeline[0]?.prompt).toBe('本地动作。'),
    )
  })
  it('添加图片只追加全局引用，替换保持编号和时间线', async () => {
    const state = provide()
    await renderReader()
    const global = await screen.findByRole('group', { name: '全局设定' })
    const picker = await openAddImage(screen.getByRole('textbox', { name: '全局设定' }))
    await userEvent.upload(
      within(picker).getByLabelText('选择要上传的图片'),
      new File(['new'], 'new.png', { type: 'image/png' }),
    )
    await waitFor(() => expect(state.stored().shots[0]?.image_urls).toHaveLength(3))
    expect(state.stored().shots[0]?.prompt.global_settings).toContain('@Image3')
    expect(state.stored().shots[0]?.prompt.timeline).toEqual(fixture.shots[0]?.prompt.timeline)
    await userEvent.click(within(global).getByRole('button', { name: '查看第 2 帧' }))
    await userEvent.upload(
      screen.getByLabelText('选择替换图片'),
      new File(['replacement'], 'replacement.png', { type: 'image/png' }),
    )
    await waitFor(() =>
      expect(state.stored().shots[0]?.image_urls[1]).not.toBe(fixture.shots[0]?.image_urls[1]),
    )
    expect(state.stored().shots[0]?.image_urls).toHaveLength(3)
    expect(state.stored().shots[0]?.prompt.timeline).toEqual(fixture.shots[0]?.prompt.timeline)
  })
  it('全局设定无图时仍可编辑，添加首图只修改全局正文', async () => {
    const document = structuredClone(fixture)
    const shot = document.shots[0]
    if (shot === undefined) throw new Error('缺少镜头组')
    shot.image_urls = []
    shot.prompt.global_settings = '自然光，固定机位。'
    const state = provide(document)
    await renderReader()
    expect(await screen.findByRole('textbox', { name: '全局设定' })).toHaveTextContent(
      '自然光，固定机位。',
    )
    expect(screen.queryByRole('button', { name: '打开原图' })).not.toBeInTheDocument()
    const picker = await openAddImage(screen.getByRole('textbox', { name: '全局设定' }))
    await userEvent.upload(
      within(picker).getByLabelText('选择要上传的图片'),
      new File(['image'], 'first.png', { type: 'image/png' }),
    )
    await waitFor(() => expect(state.stored().shots[0]?.image_urls).toHaveLength(1))
    expect(state.stored().shots[0]?.prompt.global_settings).toContain('@Image1')
    expect(state.stored().shots[0]?.prompt.timeline).toEqual(shot.prompt.timeline)
  })

  it('30 张全局参考图逐张可看，共用图片不改变所选内容，上限不阻止引用已有图片', async () => {
    const document = structuredClone(fixture)
    const shot = document.shots[0]
    if (shot === undefined) throw new Error('缺少镜头组')
    shot.image_urls = Array.from({ length: 30 }, (_, i) => `https://example.com/${i + 1}.png`)
    shot.prompt.global_settings = shot.image_urls.map((_, i) => `参考 @Image${i + 1}。`).join('')
    shot.prompt.timeline[0] = {
      timestamps: [0, 4],
      prompt: '展示产品 @Image30。',
      image_indexes: [30],
    }
    const state = provide(document)
    await renderReader()
    const global = await screen.findByRole('group', { name: '全局设定' })
    expect(within(global).getAllByRole('button', { name: /^查看第 \d+ 帧$/ })).toHaveLength(30)
    await userEvent.click(within(global).getByRole('button', { name: '查看第 30 帧' }))
    expect(screen.getByRole('textbox', { name: '全局设定' })).toBeVisible()
    expect(screen.getByRole('img', { name: '镜头组 1 第 30 帧' })).toHaveAttribute(
      'src',
      shot.image_urls[29],
    )
    expect(global).toHaveAttribute('aria-current', 'true')
    expect(state.writes).toEqual([])
    await userEvent.click(screen.getByRole('button', { name: '镜头 1' }))
    expect(global).toHaveAttribute('aria-current', 'false')
    expect(screen.getByRole('textbox', { name: '镜头 1 的描述' })).toBeVisible()
    const picker = await openAddImage(screen.getByRole('textbox', { name: '镜头 1 的描述' }))
    expect(within(picker).getByRole('button', { name: '上传图片' })).toBeDisabled()
    await userEvent.click(within(picker).getByRole('button', { name: '关联第 2 张图片' }))
    await waitFor(() =>
      expect(state.stored().shots[0]?.prompt.timeline[0]?.image_indexes).toEqual([2, 30]),
    )
    expect(state.stored().shots[0]?.image_urls).toHaveLength(30)
    expect(state.stored().shots[0]?.prompt.global_settings).toBe(shot.prompt.global_settings)
  })
  it('上传期间禁止生成：期间改的正文与传好的新图一起写进全局设定，新图落在 @ 处', async () => {
    const state = provide()
    let release = () => {}
    const pending = new Promise<void>((resolve) => {
      release = resolve
    })
    server.use(
      http.put('*/mock-oss/:uploadId', async () => {
        await pending
        return new HttpResponse(null, { status: 200 })
      }),
    )
    await renderReader()
    const editor = await screen.findByRole('textbox', { name: '全局设定' })
    const picker = await openAddImage(editor)
    await userEvent.upload(
      within(picker).getByLabelText('选择要上传的图片'),
      new File(['image'], 'new.png', { type: 'image/png' }),
    )
    expect(await within(editor).findByRole('progressbar', { name: '上传中' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '生成第 1 组' })).toHaveAttribute(
      'aria-disabled',
      'true',
    )
    pasteTextIntoComposer(editor, '新设定。')
    await act(async () => {
      release()
    })
    await waitFor(() => expect(state.stored().shots[0]?.image_urls).toHaveLength(3))
    expect(state.stored().shots[0]?.prompt.global_settings).toBe(
      '@Image3新设定。人物参照 @Image1。产品参照 @Image2。',
    )
    await userEvent.click(screen.getByRole('button', { name: '生成第 1 组' }))
    await waitFor(() => expect(state.submissions).toHaveLength(1))
    expect(state.submissions[0]).toMatchObject({ shot: state.stored().shots[0]?.prompt })
  })
  it.each(['远端移除这一镜', '远端改写这一镜的正文'])(
    '上传期间%s：chip 跟着丢掉，迟到图片不回填，出片恢复',
    async (change) => {
      const state = provide()
      const upload = deferred()
      const registered = deferred()
      server.use(
        http.put('*/mock-oss/:uploadId', async () => {
          await upload.promise
          return new HttpResponse(null, { status: 200 })
        }),
      )
      const onResponse = ({ request }: { request: Request }) => {
        if (request.method === 'POST' && request.url.endsWith('/confirm')) registered.release()
      }
      server.events.on('response:mocked', onResponse)
      try {
        const { queryClient } = await renderReader()
        await userEvent.click(await screen.findByRole('button', { name: '镜头 2' }))
        pasteFilesIntoComposer(screen.getByRole('textbox', { name: '镜头 2 的描述' }), [
          new File(['late'], 'late.png', { type: 'image/png' }),
        ])
        expect(await screen.findByRole('progressbar', { name: '上传中' })).toBeInTheDocument()
        expect(screen.getByRole('button', { name: '生成第 1 组' })).toHaveAttribute(
          'aria-disabled',
          'true',
        )
        await act(async () => {
          if (change === '远端移除这一镜') state.removeLastScene()
          else state.rewriteLastScene('远端改写的第二镜。')
          await queryClient.invalidateQueries()
        })
        if (change === '远端改写这一镜的正文')
          expect(await screen.findByRole('textbox', { name: '镜头 2 的描述' })).toHaveTextContent(
            '远端改写的第二镜。',
          )
        await waitFor(() =>
          expect(screen.queryByRole('progressbar', { name: '上传中' })).not.toBeInTheDocument(),
        )
        await waitFor(() =>
          expect(screen.getByRole('button', { name: '生成第 1 组' })).not.toHaveAttribute(
            'aria-disabled',
          ),
        )
        await act(async () => {
          upload.release()
          await registered.promise
        })
        await act(() => new Promise<void>((resolve) => setTimeout(resolve, 900)))
        expect(state.writes).toEqual([])
        expect(state.stored().shots[0]?.image_urls).toEqual(fixture.shots[0]?.image_urls)
        await userEvent.click(screen.getByRole('button', { name: '生成第 1 组' }))
        await waitFor(() => expect(state.submissions).toHaveLength(1))
        expect(state.submissions[0]).toMatchObject({
          shot: state.stored().shots[0]?.prompt,
          reference_image_urls: fixture.shots[0]?.image_urls,
        })
      } finally {
        upload.release()
        server.events.removeListener('response:mocked', onResponse)
      }
    },
  )
  it('上传期间外部路由切到全局设定：图仍归发起的那一镜，传好落回那里，选区留在全局设定', async () => {
    const state = provide()
    const upload = deferred()
    server.use(
      http.put('*/mock-oss/:uploadId', async () => {
        await upload.promise
        return new HttpResponse(null, { status: 200 })
      }),
    )
    try {
      const { router } = await renderReader()
      await userEvent.click(await screen.findByRole('button', { name: '镜头 2' }))
      pasteFilesIntoComposer(screen.getByRole('textbox', { name: '镜头 2 的描述' }), [
        new File(['late'], 'late.png', { type: 'image/png' }),
      ])
      expect(await screen.findByRole('progressbar', { name: '上传中' })).toBeInTheDocument()
      await act(async () => {
        await router.navigate({
          to: '/',
          search: (previous) => ({ ...previous, shot: 1, content: 'global' }),
        })
      })
      const global = screen.getByRole('group', { name: '全局设定' })
      expect(global).toHaveAttribute('aria-current', 'true')
      expect(screen.getByRole('button', { name: '生成第 1 组' })).toHaveAttribute(
        'aria-disabled',
        'true',
      )
      await act(async () => {
        upload.release()
      })
      await waitFor(() => expect(state.stored().shots[0]?.image_urls).toHaveLength(3))
      expect(state.stored().shots[0]?.prompt.timeline[1]).toEqual({
        timestamps: [4, 8],
        prompt: '@Image3展示者展示产品侧面。',
        image_indexes: [3],
      })
      expect(global).toHaveAttribute('aria-current', 'true')
    } finally {
      upload.release()
    }
  })
  it('生成等待保存时不能新增或替换图片，保存后提交原参考图并恢复操作', async () => {
    const state = provide()
    const save = deferred()
    state.delaySave(save.promise)
    let uploads = 0
    const onRequest = ({ request }: { request: Request }) => {
      if (request.method === 'POST' && request.url.includes('/uploads/sign')) uploads += 1
    }
    server.events.on('request:start', onRequest)
    try {
      await renderReader()
      await replaceText(
        await screen.findByRole('textbox', { name: '全局设定' }),
        '准备生成的设定 @Image1 与 @Image2。',
      )
      const replacementInput = screen.getByLabelText('选择替换图片')
      await userEvent.click(screen.getByRole('button', { name: '生成第 1 组' }))
      await waitFor(() => expect(state.writes).toHaveLength(1))
      expect(state.submissions).toEqual([])
      const globalEditor = screen.getByRole('textbox', { name: '全局设定' })
      expect(globalEditor).toHaveAttribute('contenteditable', 'false')
      act(() => globalEditor.focus())
      await userEvent.keyboard('@')
      expect(screen.queryByRole('listbox', { name: '插入参考图' })).not.toBeInTheDocument()
      pasteFilesIntoComposer(globalEditor, [new File(['p'], 'paste.png', { type: 'image/png' })])
      expect(within(globalEditor).queryByText('paste.png')).not.toBeInTheDocument()
      expect(screen.getByRole('button', { name: '替换图片' })).toBeDisabled()
      fireEvent.change(replacementInput, {
        target: { files: [new File(['late'], 'late.png', { type: 'image/png' })] },
      })
      await act(async () => {
        save.release()
      })
      await waitFor(() => expect(state.submissions).toHaveLength(1))
      expect(uploads).toBe(0)
      expect(state.submissions[0]).toMatchObject({
        shot: state.stored().shots[0]?.prompt,
        reference_image_urls: fixture.shots[0]?.image_urls,
      })
      expect(state.writes).toHaveLength(1)
      await waitFor(() => expect(globalEditor).toHaveAttribute('contenteditable', 'true'))
      expect(await openAddImage(globalEditor)).toBeVisible()
      await waitFor(() => expect(state.writes).toHaveLength(2), { timeout: 3000 })
    } finally {
      save.release()
      server.events.removeListener('request:start', onRequest)
    }
  })

  it('保存期间继续编辑，下一次请求带上新版本号与两次修改', async () => {
    const firstSave = deferred()
    const state = provide()
    await renderReader()
    state.delaySave(firstSave.promise)
    try {
      await userEvent.click(await screen.findByRole('button', { name: '镜头 1' }))
      await replaceText(screen.getByRole('textbox', { name: '镜头 1 的描述' }), '第一次修改。')
      await waitFor(() => expect(state.writes).toHaveLength(1), { timeout: 3000 })
      expect(state.writes[0]?.expectedVersion).toBe(1)

      await userEvent.click(screen.getByRole('button', { name: '镜头 2' }))
      await replaceText(screen.getByRole('textbox', { name: '镜头 2 的描述' }), '保存期间的修改。')
      state.delaySave(undefined)
      firstSave.release()

      await waitFor(() => expect(state.writes).toHaveLength(2), { timeout: 3000 })
      expect(state.writes[1]?.expectedVersion).toBe(2)
      expect(state.stored().shots[0]?.prompt.timeline.map((item) => item.prompt)).toEqual([
        '第一次修改。',
        '保存期间的修改。',
      ])
    } finally {
      state.delaySave(undefined)
      firstSave.release()
    }
  })

  it('远端同组冲突选「采用最新版本」放弃冲突组，并续存其它非冲突组的修改', async () => {
    const firstShot = fixture.shots[0]
    if (firstShot === undefined) throw new Error('测试分镜缺少第一组')
    const twoShots: ShotsDocument = {
      ...fixture,
      shots: [
        firstShot,
        {
          index: 2,
          seconds: 4,
          image_urls: ['https://example.com/group2.png'],
          prompt: {
            global_settings: '第二组设定。',
            timeline: [{ timestamps: [0, 4], prompt: '第二组原动作。', image_indexes: [] }],
          },
        },
      ],
    }
    const state = provide(twoShots)
    await renderReader()
    await userEvent.click(await screen.findByRole('button', { name: '镜头 1' }))
    await replaceText(screen.getByRole('textbox', { name: '镜头 1 的描述' }), '本地第一组。')
    await userEvent.click(screen.getByRole('button', { name: /展开镜头组列表/ }))
    await userEvent.click(
      within(await screen.findByRole('menu', { name: '镜头组列表' })).getByRole('menuitemradio', {
        name: /^第 2 组/,
      }),
    )
    await userEvent.click(await screen.findByRole('button', { name: '镜头 1' }))
    await replaceText(screen.getByRole('textbox', { name: '镜头 1 的描述' }), '本地第二组。')

    state.changeRemote(1)
    await userEvent.click(screen.getByRole('button', { name: '生成第 2 组' }))
    const dialog = await screen.findByRole('dialog', { name: '分镜版本冲突' })
    await userEvent.click(within(dialog).getByRole('button', { name: '采用最新版本' }))

    await waitFor(() => expect(state.writes).toHaveLength(2))
    expect(state.stored().shots[0]?.prompt.global_settings).toBe('远端改动 @Image1。')
    expect(state.stored().shots[1]?.prompt.timeline[0]?.prompt).toBe('本地第二组。')
  })

  it('保存前发出的读取晚于保存返回时仍显示刚保存的内容，接着打字不会把旧正文存回去', async () => {
    const state = provide()
    const { queryClient } = await renderReader()
    const fileKey = workspaceQueryKeys.file(CONVERSATION_ID, PATH)
    const staleRead = deferred()
    try {
      await userEvent.click(await screen.findByRole('button', { name: '镜头 1' }))
      state.delayRead(staleRead.promise)
      void queryClient.invalidateQueries({ queryKey: fileKey })
      await waitFor(() => expect(state.reads).toEqual([1, 1]))

      await replaceText(screen.getByRole('textbox', { name: '镜头 1 的描述' }), '第一次保存。')
      await waitFor(() => expect(state.writes).toHaveLength(1), { timeout: 3000 })

      state.delayRead(undefined)
      staleRead.release()
      await waitFor(() =>
        expect(queryClient.getQueryData<{ file: { version: number } }>(fileKey)?.file.version).toBe(
          1,
        ),
      )
      const box = screen.getByRole('textbox', { name: '镜头 1 的描述' })
      expect(box).toHaveTextContent('第一次保存。')

      await replaceText(box, '第一次保存。接着打字')
      await waitFor(() => expect(state.writes).toHaveLength(2), { timeout: 3000 })
      expect(state.writes[1]?.expectedVersion).toBe(2)
      expect(state.stored().shots[0]?.prompt.timeline[0]?.prompt).toBe('第一次保存。接着打字')
    } finally {
      state.delayRead(undefined)
      staleRead.release()
    }
  })
})
