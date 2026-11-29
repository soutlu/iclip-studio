import { openComposition } from '@hyperframes/sdk'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Toaster, toast } from '@/shared/ui/toast'
import { fixtureCatalog, host, mainFile, video } from '@/testing/final-cut'
import {
  CAPTION_CANVAS,
  CONVERSATION,
  SCENE_FILE,
  WRITE_URL,
  editorRoot,
  keepRealSaveDelay,
  openEditor,
  previewPages,
  previewSettled,
  progress,
  putFilm,
  savedClips,
  savedFilm,
  savedSceneLines,
  sceneLine,
  serveGenerations,
  setUpEditorCase,
  shot,
  takes,
  tearDownEditorCase,
  toolbar,
  twoVideos,
  undoButton,
  waitSaved,
} from '@/testing/final-cut-editor'
import { itemFileContent, server } from '@/testing/mocks/server'
import { mockProjectMain, putMockProjectMain } from '@/testing/mocks/whole-film'
import { mockWorkspaceFile, putMockWorkspaceFile } from '@/testing/mocks/workspace'
import { renderWithProviders } from '@/testing/render'
import { WithHeaderSlot } from '@/testing/workbench-header-slot'
import { captionsScene } from './composition/captions'
import {
  LOCALE_BINDINGS,
  localeBindingsAttribute,
  localeVariableId,
} from './composition/locale-text'
import { FinalCutEditor } from './final-cut-editor'

vi.mock('mediabunny', async () => (await import('@/testing/final-cut-media')).mediabunnyMock())

vi.setConfig({ testTimeout: 15_000 })

beforeEach(setUpEditorCase)
afterEach(() => {
  toast.dismiss()
  tearDownEditorCase()
})

const MAIN_PATH = 'final-cut/index.html'
const EN_PATH = 'final-cut/locales/en.json'
const DE_PATH = 'final-cut/locales/de.json'
const CREATE_URL = '*/api/conversations/:conversationId/final-cut/files'
const STALE_TEXT = 'final-cut 已在别处修改，已切换到最新版本；未保存的改动已放弃'

const side = () => screen.getByRole('complementary', { name: '镜头、元素、模板、配乐、字幕和属性' })
const openTab = (user: ReturnType<typeof userEvent.setup>, name: string | RegExp) =>
  user.click(within(side()).getByRole('tab', { name }))
const languages = () => within(toolbar()).getByRole('radiogroup', { name: '语言' })
const notifyChanged = (
  socket: Awaited<ReturnType<typeof openEditor>>['socket'],
  path: string,
  change: 'created' | 'modified' | 'deleted' = 'modified',
) =>
  act(() =>
    socket.deliver({
      payload: { changes: [{ change, path }] },
      session_id: CONVERSATION,
      timestamp: '2026-11-19T08:00:00+00:00',
      type: 'event.fs.changed',
    }),
  )

const recordWrites = () => {
  const writes: { path: string; expectedVersion: number | null; content: string }[] = []
  server.use(
    http.post(CREATE_URL, async ({ request }) => {
      const body = (await request.clone().json()) as { path: string; content: string }
      writes.push({ path: `final-cut/${body.path}`, expectedVersion: null, content: body.content })
    }),
    http.put(WRITE_URL, async ({ request }) => {
      const body = (await request.clone().json()) as {
        path: string
        expectedVersion: number
        content: string
      }
      writes.push(body)
    }),
  )
  return writes
}

const countMainReads = () => {
  const reads = { count: 0 }
  server.events.on('request:start', ({ request }) => {
    if (
      request.method === 'GET' &&
      new URL(request.url).pathname.endsWith('/workspace/file') &&
      new URL(request.url).searchParams.get('path') === MAIN_PATH
    )
      reads.count += 1
  })
  return reads
}

describe('final-cut 编辑器 · 持久同步、版本冲突与外部变更', () => {
  it('编辑中主文件在别处被删掉：放下工程、说明已删除，没存的改动不再写回', async () => {
    keepRealSaveDelay()
    putMockProjectMain(CONVERSATION, twoVideos())
    let writes = 0
    server.use(
      http.put(WRITE_URL, () => {
        writes += 1
        return undefined
      }),
    )
    const user = userEvent.setup()
    const { socket } = await openEditor()
    await user.click(await shot(/^出片 A 镜头 1，/))
    await user.keyboard('{Enter}')
    await waitFor(() =>
      expect(
        within(screen.getByRole('group', { name: '画面 1' })).getAllByRole('group'),
      ).toHaveLength(3),
    )

    server.use(
      http.get(WRITE_URL, ({ request }) =>
        new URL(request.url).searchParams.get('path') === MAIN_PATH
          ? HttpResponse.json({ detail: '文件不存在' }, { status: 404 })
          : undefined,
      ),
    )
    notifyChanged(socket, MAIN_PATH, 'deleted')

    expect(await screen.findByText('final-cut 已删除')).toBeVisible()
    expect(screen.queryByRole('toolbar', { name: '剪辑工具' })).toBeNull()
    await new Promise((resolve) => setTimeout(resolve, 1_000))
    expect(writes).toBe(0)
  })

  it('同一时刻只有一次保存在途：在途时继续编辑合并为下一次保存，带上新版本号且不误报冲突', async () => {
    putMockProjectMain(CONVERSATION, mainFile([video()], CAPTION_CANVAS))
    let releaseFirst = () => {}
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })
    const writes: { expectedVersion: number; content: string }[] = []
    server.use(
      http.put(WRITE_URL, async ({ request }) => {
        const body = (await request.clone().json()) as {
          path: string
          expectedVersion: number
          content: string
        }
        if (body.path !== MAIN_PATH) return undefined
        writes.push(body)
        if (writes.length === 1) await firstGate
        return undefined
      }),
    )
    const user = userEvent.setup()
    await openEditor()
    await user.click(await shot(/^出片 A 镜头 1，/))
    await user.keyboard('{Enter}')
    await waitFor(() => expect(writes).toHaveLength(1))

    await user.click(await shot(/^出片 A 镜头 2，/))
    await user.keyboard('{Enter}')
    await user.click(await shot(/^出片 B 镜头 1，/))
    await user.keyboard('{Enter}')
    expect(writes).toHaveLength(1)

    releaseFirst()
    await waitSaved(() => expect(writes).toHaveLength(2))
    expect(writes[0]?.expectedVersion).toBe(1)
    expect(writes[1]?.expectedVersion).toBe(2)
    expect(writes[1]?.content.match(/<video /g)).toHaveLength(4)
    expect(screen.queryByText(STALE_TEXT)).toBeNull()
  })

  it('主文件保存遇到 409 冲突：切换到工作区最新版本、清空撤销历史并提示', async () => {
    putMockProjectMain(CONVERSATION, mainFile([video()], CAPTION_CANVAS))
    const user = userEvent.setup()
    await openEditor()

    // 外部写入把版本推进到 2
    putMockProjectMain(
      CONVERSATION,
      mainFile([video({ id: 'theirs', duration: 4_000 })], CAPTION_CANVAS),
    )
    await user.click(await shot(/^出片 A 镜头 1，/))
    await user.keyboard('{Enter}')

    expect(await screen.findByText(STALE_TEXT)).toBeVisible()
    await waitFor(() => expect(savedClips()).toHaveLength(1))
    expect(savedFilm()).toContain('id="theirs"')
    expect(undoButton()).toHaveAttribute('aria-disabled', 'true')
  })

  it('自己保存触发的主文件通知不误报冲突、撤销仍可用；外部修改通知放弃未保存改动并重载', async () => {
    putMockProjectMain(CONVERSATION, mainFile([video()], CAPTION_CANVAS))
    const user = userEvent.setup()
    const { socket } = await openEditor()

    await user.click(await shot(/^出片 A 镜头 1，/))
    await user.keyboard('{Enter}')
    await waitSaved(() => expect(mockProjectMain(CONVERSATION)?.version).toBe(2))

    notifyChanged(socket, MAIN_PATH)
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(screen.queryByText(STALE_TEXT)).toBeNull()
    expect(undoButton()).not.toHaveAttribute('aria-disabled', 'true')

    // 外部新版本到达
    putMockProjectMain(
      CONVERSATION,
      mainFile([video({ id: 'from-other', duration: 5_000 })], CAPTION_CANVAS),
    )
    notifyChanged(socket, MAIN_PATH)
    expect(await screen.findByText(STALE_TEXT)).toBeVisible()
    expect(await screen.findByRole('button', { name: /^选中：A · 镜头 1，5\.0 秒/ })).toBeVisible()
    expect(undoButton()).toHaveAttribute('aria-disabled', 'true')
  })

  it('元素的组件文件在别处改了：预览重新加载，主文件不重读、不提示，未保存改动和撤销都在', async () => {
    keepRealSaveDelay()
    const compPath = 'final-cut/compositions/fixtures/fixture-fields.html'
    const component = itemFileContent('compositions/fixtures/fixture-fields.html')
    putMockWorkspaceFile(CONVERSATION, compPath, component)
    putMockProjectMain(CONVERSATION, mainFile([host()], CAPTION_CANVAS))
    const user = userEvent.setup()
    const { close, socket } = await openEditor()
    await previewSettled()

    await user.click(await shot(/^出片 A 镜头 1，/))
    await user.keyboard('{Enter}')
    const loads = () =>
      previewPages.latest().commands.filter((command) => command.type === 'load').length
    const beforeLoads = loads()
    const reads = countMainReads()

    putMockWorkspaceFile(CONVERSATION, compPath, `${component}<!-- 别处改过 -->\n`)
    notifyChanged(socket, compPath)

    await waitFor(() => expect(loads()).toBeGreaterThan(beforeLoads))
    expect(reads.count).toBe(0)
    expect(screen.queryByText(STALE_TEXT)).toBeNull()
    expect(undoButton()).not.toHaveAttribute('aria-disabled', 'true')

    close()
    await waitSaved(() => expect(mockProjectMain(CONVERSATION)?.version).toBe(2))
  })

  it('条目文件新建 409 时保留已有文件并继续拷旁挂文件；拷贝 503 失败提示原因且不加片段', async () => {
    const mainItemPath = 'final-cut/compositions/fixture-sidecar/fixture-sidecar.html'
    const sidecarPath = 'final-cut/compositions/fixture-sidecar/assets/fixture-sidecar.json'
    putMockWorkspaceFile(CONVERSATION, mainItemPath, '我改过的')
    putMockProjectMain(CONVERSATION, mainFile([video()], CAPTION_CANVAS))
    const user = userEvent.setup()
    await openEditor()

    await openTab(user, /^模板/)
    await user.click(
      within(within(side()).getByRole('list')).getByRole('button', { name: /^测试旁挂文件，/ }),
    )
    await waitSaved(() => expect(savedFilm()).toContain('fixture-sidecar.html'))
    expect(mockWorkspaceFile(CONVERSATION, mainItemPath)?.content).toBe('我改过的')
    expect(mockWorkspaceFile(CONVERSATION, sidecarPath)?.content).toBe(
      itemFileContent('compositions/fixture-sidecar/assets/fixture-sidecar.json'),
    )

    server.use(
      http.post(
        CREATE_URL,
        () => HttpResponse.json({ detail: '工作区写不进去' }, { status: 503 }),
        {
          once: true,
        },
      ),
    )
    await openTab(user, /^元素/)
    await user.click(
      within(within(side()).getByRole('list')).getByRole('button', { name: /^测试可填项，/ }),
    )
    expect(await screen.findByText('final-cut 保存失败：工作区写不进去')).toBeVisible()
    expect(savedFilm()).not.toContain('fixture-fields.html')
  })

  it('切开视频保留原元素额外属性与子元素；含 <script> 的元素拒绝切开并提示', async () => {
    const extraHtml = mainFile(
      [video({ id: 'v', start: 0, duration: 4_000, playbackRate: 2 })],
      CAPTION_CANVAS,
    )
      .replace('<video ', '<div class="backdrop"></div>\n<video data-agent-note="保留" ')
      .replace('</video>', '<track kind="captions" src="captions.vtt"></video>')
    putMockProjectMain(CONVERSATION, extraHtml)
    const user = userEvent.setup()
    await openEditor()
    await user.click(screen.getByRole('button', { name: /^选中：A · 镜头 1，/ }))
    fireEvent.keyDown(progress(), { key: 'ArrowRight', shiftKey: true })
    editorRoot().focus()
    await user.keyboard('s')

    await waitSaved(() => expect(savedClips()).toHaveLength(2))
    const parsed = new DOMParser().parseFromString(savedFilm(), 'text/html')
    const videos = [...parsed.querySelectorAll('video')]
    expect(videos[1]?.getAttribute('data-agent-note')).toBe('保留')
    expect(videos[1]?.querySelector('track')?.getAttribute('src')).toBe('captions.vtt')
  })

  it('含 <script> 的元素片段拒绝切开：提示原因、文件不变且不记撤销', async () => {
    const scriptHtml = mainFile([host({ id: 't', duration: 4_000 })], CAPTION_CANVAS).replace(
      '></div>\n</div>',
      '><script>window.note = 1</script></div>\n</div>',
    )
    putMockProjectMain(CONVERSATION, scriptHtml)
    const user = userEvent.setup()
    await openEditor()
    await user.click(screen.getByRole('button', { name: /^选中：测试可填项，/ }))
    fireEvent.keyDown(progress(), { key: 'ArrowRight', shiftKey: true })
    editorRoot().focus()
    await user.keyboard('s')

    expect(await screen.findByRole('status')).toBeVisible()
    expect(savedFilm()).toBe(scriptHtml)
    expect(undoButton()).toHaveAttribute('aria-disabled', 'true')
  })
})

describe('final-cut 编辑器 · 字幕与多语言同步边界', () => {
  it('加第一句字幕：先新建并保存场景文件，再保存主文件；孤儿场景文件或新建 409 直接复用不误报', async () => {
    putMockProjectMain(CONVERSATION, mainFile([video({ duration: 3_000 })], CAPTION_CANVAS))
    const writes = recordWrites()
    const user = userEvent.setup()
    await openEditor()
    await openTab(user, /^字幕/)
    await user.click(
      within(screen.getByRole('tabpanel', { name: /^字幕/ })).getByRole('button', {
        name: '在播放头处添加字幕',
      }),
    )
    await waitSaved(() =>
      expect(writes.map((write) => [write.path, write.expectedVersion])).toEqual([
        [SCENE_FILE, null],
        [SCENE_FILE, 1],
        [MAIN_PATH, 1],
      ]),
    )
  })

  it('新建字幕场景遇到 409 时沿用已有版本继续写入，不误报冲突', async () => {
    putMockProjectMain(CONVERSATION, mainFile([video({ duration: 3_000 })], CAPTION_CANVAS))
    const user = userEvent.setup()
    await openEditor()
    // 打开后工作区才出现两版场景文件
    putMockWorkspaceFile(CONVERSATION, SCENE_FILE, captionsScene(CAPTION_CANVAS, fixtureCatalog))
    putMockWorkspaceFile(CONVERSATION, SCENE_FILE, captionsScene(CAPTION_CANVAS, fixtureCatalog))
    const writes = recordWrites()

    await openTab(user, /^字幕/)
    await user.click(
      within(screen.getByRole('tabpanel', { name: /^字幕/ })).getByRole('button', {
        name: '在播放头处添加字幕',
      }),
    )
    await waitSaved(() =>
      expect(writes.map((write) => [write.path, write.expectedVersion])).toEqual([
        [SCENE_FILE, null],
        [SCENE_FILE, 2],
        [MAIN_PATH, 1],
      ]),
    )
    expect(screen.queryByText(STALE_TEXT)).toBeNull()
  })

  it('宿主挂载的字幕场景 404 时按没有字幕打开并提示', async () => {
    await putFilm([video()], [sceneLine('a1', 0, 1_000)])
    server.use(
      http.get(WRITE_URL, ({ request }) =>
        new URL(request.url).searchParams.get('path') === SCENE_FILE
          ? HttpResponse.json({ detail: '文件不存在' }, { status: 404 })
          : undefined,
      ),
    )
    await openEditor()
    expect(await screen.findByText('字幕文件不存在，已按没有字幕打开 final-cut')).toBeVisible()
    expect(screen.queryByRole('group', { name: '字幕' })).toBeNull()
  })

  it('字幕场景保存 409 与外部变更：主文件与字幕一起切到最新版本并清空撤销', async () => {
    await putFilm([video()], [sceneLine('a1', 0, 1_000)])
    const user = userEvent.setup()
    const { socket } = await openEditor()

    // 外部更新字幕与主文件，触发写回 409
    await putFilm(
      [video({ duration: 4_000 })],
      [{ ...sceneLine('z9', 500, 1_000), text: '别处写的' }],
    )
    await openTab(user, /^字幕/)
    const box = within(screen.getByRole('tabpanel', { name: /^字幕/ })).getByRole('textbox', {
      name: /^字幕文字 /,
    })
    await user.type(box, '本地改的')

    expect(await screen.findByText(STALE_TEXT)).toBeVisible()
    await waitFor(() => expect(savedSceneLines()[0]?.[0]).toBe('别处写的'))
    expect(undoButton()).toHaveAttribute('aria-disabled', 'true')

    // WS 场景变更同步（起止时间更新为 0.2s）
    putMockWorkspaceFile(
      CONVERSATION,
      SCENE_FILE,
      captionsScene(CAPTION_CANVAS, fixtureCatalog, [
        { ...sceneLine('z9', 200, 800), text: '别处写的' },
      ]),
    )
    notifyChanged(socket, SCENE_FILE)
    expect(await screen.findByText('00:00.20 – 00:01.00')).toBeVisible()
  })

  it('语言值表非法 JSON 打开报错，修正重试后打开；添加语言遇到 409 时直接采用已有值表', async () => {
    await putFilm([video()], [sceneLine('a1', 0, 1_000)])
    putMockWorkspaceFile(CONVERSATION, EN_PATH, 'not-json')
    serveGenerations(takes)
    await renderWithProviders(
      <>
        <WithHeaderSlot>
          <FinalCutEditor conversationId={CONVERSATION} saveDelayMs={10} />
        </WithHeaderSlot>
        <Toaster />
      </>,
    )
    expect(await screen.findByRole('alert')).toHaveTextContent(/语言文件格式有误/)

    // 修正后点重试，验证添加语言遇到 409 沿用服务端版本
    putMockWorkspaceFile(CONVERSATION, EN_PATH, '{"cap_a1": "One"}')
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: '重试' }))
    await screen.findByRole('toolbar', { name: '剪辑工具' })

    const theirs = '{"cap_a1": "Hallo"}'
    putMockWorkspaceFile(CONVERSATION, DE_PATH, theirs)
    await user.click(within(toolbar()).getByRole('button', { name: '添加语言' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Deutsch（DE）' }))
    await waitFor(() =>
      expect(within(languages()).getByRole('radio', { name: 'Deutsch（DE）' })).toBeChecked(),
    )
    expect(mockWorkspaceFile(CONVERSATION, DE_PATH)?.content).toBe(theirs)
    expect(screen.queryByText(STALE_TEXT)).toBeNull()
  })

  it('语言值表保存 409 切到最新；自己保存值表的通知不误报，外部新增语言通知重载并列出', async () => {
    await putFilm([video()], [sceneLine('a1', 0, 1_000)])
    putMockWorkspaceFile(CONVERSATION, EN_PATH, '{}')
    const user = userEvent.setup()
    const { socket } = await openEditor()
    await openTab(user, /^字幕/)
    await user.click(within(languages()).getByRole('radio', { name: 'English（EN）' }))

    // 自己保存后收到通知不误报
    const box = within(screen.getByRole('tabpanel', { name: /^字幕/ })).getByRole('textbox', {
      name: /^字幕文字 /,
    })
    await user.type(box, 'Hello')
    await waitSaved(() =>
      expect(mockWorkspaceFile(CONVERSATION, EN_PATH)?.content).toContain('Hello'),
    )
    notifyChanged(socket, EN_PATH)
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(screen.queryByText(STALE_TEXT)).toBeNull()
    expect(undoButton()).not.toHaveAttribute('aria-disabled', 'true')

    // 外部新增 DE 语言通知
    putMockWorkspaceFile(CONVERSATION, DE_PATH, '{}')
    notifyChanged(socket, DE_PATH, 'created')
    expect(await within(languages()).findByRole('radio', { name: 'Deutsch（DE）' })).toBeVisible()

    // 值表写回 409
    putMockWorkspaceFile(CONVERSATION, EN_PATH, '{"cap_a1": "Theirs"}')
    await user.type(box, ' local')
    expect(await screen.findByText(STALE_TEXT)).toBeVisible()
    await waitFor(() => expect(box).toHaveValue('Theirs'))
    expect(undoButton()).toHaveAttribute('aria-disabled', 'true')
  })

  it('切开随语言的元素：后半段克隆独立根变量和各语言值，两半各自编辑与撤销互不干扰', async () => {
    const main = await openComposition(
      mainFile([host({ id: 't1', duration: 4_000, values: { text: '新品上市' } })], CAPTION_CANVAS),
    )
    const varId = localeVariableId('t1', 'text')
    main.declareVariable({ id: varId, label: '文字', type: 'string', default: '新品上市' })
    main.setAttribute('t1', LOCALE_BINDINGS, localeBindingsAttribute({ text: varId }) ?? '')
    putMockProjectMain(CONVERSATION, main.serialize())
    putMockWorkspaceFile(CONVERSATION, EN_PATH, JSON.stringify({ [varId]: 'New in' }))

    const user = userEvent.setup()
    await openEditor()
    await user.click(screen.getByRole('button', { name: /^选中：测试可填项，/ }))
    fireEvent.keyDown(progress(), { key: 'ArrowRight', shiftKey: true })
    editorRoot().focus()
    await user.keyboard('s')

    await waitSaved(() => {
      const vars = JSON.parse(
        new DOMParser()
          .parseFromString(savedFilm(), 'text/html')
          .documentElement.getAttribute('data-composition-variables') ?? '[]',
      ) as { id: string; default: string }[]
      expect(vars).toHaveLength(2)
      expect(vars.map((item) => item.default)).toEqual(['新品上市', '新品上市'])
    })
    const enValues = JSON.parse(
      mockWorkspaceFile(CONVERSATION, EN_PATH)?.content ?? '{}',
    ) as Record<string, string>
    expect(Object.values(enValues)).toEqual(['New in', 'New in'])

    await user.click(undoButton())
    await waitSaved(() =>
      expect(
        Object.keys(
          JSON.parse(mockWorkspaceFile(CONVERSATION, EN_PATH)?.content ?? '{}') as Record<
            string,
            string
          >,
        ),
      ).toEqual([varId]),
    )
  })
})
