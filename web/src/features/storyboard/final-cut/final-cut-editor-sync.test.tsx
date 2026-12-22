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

beforeEach(setUpEditorCase)
afterEach(() => {
  toast.dismiss()
  tearDownEditorCase()
})

const MAIN_PATH = 'final-cut/index.html'
const EN_PATH = 'final-cut/locales/en.json'
const DE_PATH = 'final-cut/locales/de.json'
const CREATE_URL = '*/api/conversations/:conversationId/final-cut/files'
const STALE_PATTERN = /已在别处修改/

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

describe('final-cut 编辑器 · 持久同步、版本冲突与外部变更', () => {
  it('保存进行中的改动合并成下一次写回，版本号递增；主文件被外部删除后放下工程', async () => {
    // 1. 单在途保存串行合并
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
    const { socket } = await openEditor()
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
    expect(writes.map((w) => w.expectedVersion)).toEqual([1, 2])
    expect(writes[1]?.content.match(/<video /g)).toHaveLength(4)
    expect(screen.queryByText(STALE_PATTERN)).toBeNull()

    // 2. 外部删除主文件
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
  })

  it('保存还没返回就撤销：返回后接着存上撤销后的样子', async () => {
    putMockProjectMain(CONVERSATION, mainFile([video()], CAPTION_CANVAS))
    let release = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let writes = 0
    server.use(
      http.put(WRITE_URL, async () => {
        writes += 1
        if (writes === 1) await gate
      }),
    )
    const user = userEvent.setup()
    await openEditor()
    await user.click(await shot(/^出片 A 镜头 1，/))
    await user.keyboard('{Enter}')
    await waitFor(() => expect(writes).toBe(1))
    await user.click(undoButton())

    release()
    await waitSaved(() => expect(writes).toBe(2))
    await waitSaved(() => expect(savedClips()).toHaveLength(1))
  })

  it('自保存通知不误报冲突并保留撤销；外部版本变更与写回 409 均切到最新并清空撤销', async () => {
    putMockProjectMain(CONVERSATION, mainFile([video()], CAPTION_CANVAS))
    const user = userEvent.setup()
    const { socket } = await openEditor()

    // 自保存后的 WS 通知不误报
    await user.click(await shot(/^出片 A 镜头 1，/))
    await user.keyboard('{Enter}')
    await waitSaved(() => expect(mockProjectMain(CONVERSATION)?.version).toBe(2))
    notifyChanged(socket, MAIN_PATH)
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(screen.queryByText(STALE_PATTERN)).toBeNull()
    expect(undoButton()).not.toHaveAttribute('aria-disabled', 'true')

    // 外部修改推进版本后通知触发重载
    putMockProjectMain(
      CONVERSATION,
      mainFile([video({ id: 'from-other', duration: 5_000 })], CAPTION_CANVAS),
    )
    notifyChanged(socket, MAIN_PATH)
    expect(await screen.findByText(STALE_PATTERN)).toBeVisible()
    expect(await screen.findByRole('button', { name: /^选中：A · 镜头 1，5\.0 秒/ })).toBeVisible()
    expect(undoButton()).toHaveAttribute('aria-disabled', 'true')

    // 再次由外部推进版本并在本地编辑触发 PUT 409：切到外部最新版并清空撤销
    putMockProjectMain(
      CONVERSATION,
      mainFile([video({ id: 'theirs', duration: 4_000 })], CAPTION_CANVAS),
    )
    await user.click(await shot(/^出片 B 镜头 1，/))
    await user.keyboard('{Enter}')
    expect(await screen.findByRole('button', { name: /^选中：A · 镜头 1，4\.0 秒/ })).toBeVisible()
    await waitFor(() => expect(undoButton()).toHaveAttribute('aria-disabled', 'true'))
    expect((await screen.findAllByText(STALE_PATTERN)).length).toBeGreaterThan(0)
  })

  it('组件外部变更重载预览；旁挂条目 409 保留原文件继续拷旁挂，503 失败不入轨', async () => {
    keepRealSaveDelay()
    const compPath = 'final-cut/compositions/fixtures/fixture-fields.html'
    const component = itemFileContent('compositions/fixtures/fixture-fields.html')
    const mainItemPath = 'final-cut/compositions/fixture-sidecar/fixture-sidecar.html'
    const sidecarPath = 'final-cut/compositions/fixture-sidecar/assets/fixture-sidecar.json'
    putMockWorkspaceFile(CONVERSATION, compPath, component)
    putMockWorkspaceFile(CONVERSATION, mainItemPath, '我改过的')
    putMockProjectMain(CONVERSATION, mainFile([host()], CAPTION_CANVAS))

    const user = userEvent.setup()
    const { socket } = await openEditor()
    await previewSettled()
    const loads = () =>
      previewPages.latest().commands.filter((command) => command.type === 'load').length
    const beforeLoads = loads()

    // 外部修改组件文件触发预览重载
    putMockWorkspaceFile(CONVERSATION, compPath, `${component}<!-- changed -->\n`)
    notifyChanged(socket, compPath)
    await waitFor(() => expect(loads()).toBeGreaterThan(beforeLoads))

    // 旁挂模板主文件 409 保留已有修改并继续拷旁挂文件；503 拷贝失败不加片段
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
        { once: true },
      ),
    )
    await openTab(user, /^元素/)
    await user.click(
      within(within(side()).getByRole('list')).getByRole('button', { name: /^测试叠加，/ }),
    )
    expect(await screen.findByText(/工作区写不进去/)).toBeVisible()
    expect(savedFilm()).not.toContain('fixture-overlay.html')
  })

  it('切开视频保留额外属性与子元素；含 <script> 元素拒切；切开随语言元素克隆独立变量与译文并可撤销', async () => {
    const main = await openComposition(
      mainFile(
        [
          video({ id: 'v', start: 0, duration: 4_000, playbackRate: 2 }),
          host({ id: 't1', start: 0, duration: 4_000, track: 1, values: { text: '新品上市' } }),
          host({ id: 't2', label: '脚本块', start: 0, duration: 4_000, track: 2 }),
        ],
        CAPTION_CANVAS,
      )
        .replace('<video ', '<video data-agent-note="保留" ')
        .replace('</video>', '<track kind="captions" src="captions.vtt"></video>'),
    )
    const varId = localeVariableId('t1', 'text')
    main.declareVariable({ id: varId, label: '文字', type: 'string', default: '新品上市' })
    main.setAttribute('t1', LOCALE_BINDINGS, localeBindingsAttribute({ text: varId }) ?? '')
    const htmlWithScript = main
      .serialize()
      .replace(/(id="t2"[^>]*>)<\/div>/, '$1<script>window.note = 1</script></div>')
    putMockProjectMain(CONVERSATION, htmlWithScript)
    putMockWorkspaceFile(CONVERSATION, EN_PATH, JSON.stringify({ [varId]: 'New in' }))

    const user = userEvent.setup()
    await openEditor()

    // 1. 含 <script> 的元素拒绝切开
    await user.click(screen.getByRole('button', { name: /^选中：脚本块，/ }))
    fireEvent.keyDown(progress(), { key: 'ArrowRight', shiftKey: true })
    editorRoot().focus()
    await user.keyboard('s')
    expect(undoButton()).toHaveAttribute('aria-disabled', 'true')

    // 2. 切开视频保留属性与 <track> 子元素
    await user.click(screen.getByRole('button', { name: /^选中：A · 镜头 1，/ }))
    editorRoot().focus()
    await user.keyboard('s')
    await waitSaved(() => expect(savedClips()).toHaveLength(2))
    const videos = [
      ...new DOMParser().parseFromString(savedFilm(), 'text/html').querySelectorAll('video'),
    ]
    expect(videos[1]?.getAttribute('data-agent-note')).toBe('保留')
    expect(videos[1]?.querySelector('track')?.getAttribute('src')).toBe('captions.vtt')

    // 3. 切开随语言元素克隆独立变量与译文，撤销清理
    await user.click(screen.getByRole('button', { name: /^选中：测试可填项，/ }))
    editorRoot().focus()
    await user.keyboard('s')
    await waitSaved(() => {
      const enValues = JSON.parse(
        mockWorkspaceFile(CONVERSATION, EN_PATH)?.content ?? '{}',
      ) as Record<string, string>
      expect(Object.values(enValues)).toEqual(['New in', 'New in'])
    })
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

describe('final-cut 编辑器 · 字幕与多语言同步边界', () => {
  it('新建字幕场景按序写入并在 409 时复用服务端版本；场景写回 409 与外部通知联动同步', async () => {
    putMockProjectMain(CONVERSATION, twoVideos())
    const user = userEvent.setup()
    const { socket } = await openEditor()
    // 模拟打开后工作区已存在两版孤儿场景文件（触发新建 409 复用 version=2）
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
    expect(screen.queryByText(STALE_PATTERN)).toBeNull()

    // 外部覆盖字幕和主文件后本地编辑触发 409 重载，随后外部 WS 变更同步起止时间
    await putFilm(
      [video({ duration: 4_000 })],
      [{ ...sceneLine('z9', 500, 1_000), text: '别处写的' }],
    )
    const box = within(screen.getByRole('tabpanel', { name: /^字幕/ })).getByRole('textbox', {
      name: /^字幕文字 /,
    })
    await user.type(box, '本地')
    expect(await screen.findByText(STALE_PATTERN)).toBeVisible()
    await waitFor(() => expect(savedSceneLines()[0]?.[0]).toBe('别处写的'))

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

  it('字幕场景 404 时按无字幕打开；语言文件非法 JSON 报错重试，添加 409 采用服务端版本，外部新增语言同步', async () => {
    await putFilm([video()], [sceneLine('a1', 0, 1_000)])
    putMockWorkspaceFile(CONVERSATION, EN_PATH, 'not-json')
    server.use(
      http.get(WRITE_URL, ({ request }) =>
        new URL(request.url).searchParams.get('path') === SCENE_FILE
          ? HttpResponse.json({ detail: '文件不存在' }, { status: 404 })
          : undefined,
      ),
    )
    serveGenerations(takes)
    const rendered = await renderWithProviders(
      <>
        <WithHeaderSlot>
          <FinalCutEditor conversationId={CONVERSATION} saveDelayMs={10} />
        </WithHeaderSlot>
        <Toaster />
      </>,
    )
    expect(await screen.findByRole('alert')).toHaveTextContent(/语言文件格式有误/)

    // 修正 EN JSON 后重试打开（此时场景仍 404 → 按无字幕打开）
    putMockWorkspaceFile(CONVERSATION, EN_PATH, '{}')
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: '重试' }))
    await screen.findByRole('toolbar', { name: '剪辑工具' })
    expect(screen.queryByRole('group', { name: '字幕' })).toBeNull()

    // 恢复正常字幕场景并添加已存在的 DE 语言（409 沿用服务端内容）
    const theirs = '{"cap_a1": "Hallo"}'
    putMockWorkspaceFile(CONVERSATION, DE_PATH, theirs)
    await user.click(within(toolbar()).getByRole('button', { name: '添加语言' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Deutsch（DE）' }))
    await waitFor(() =>
      expect(within(languages()).getByRole('radio', { name: 'Deutsch（DE）' })).toBeChecked(),
    )
    expect(mockWorkspaceFile(CONVERSATION, DE_PATH)?.content).toBe(theirs)

    // 外部新增 FR 语言通过 WS 通知自动出现
    putMockWorkspaceFile(CONVERSATION, 'final-cut/locales/fr.json', '{}')
    notifyChanged(rendered.socket, 'final-cut/locales/fr.json', 'created')
    expect(await within(languages()).findByRole('radio', { name: 'Français（FR）' })).toBeVisible()
  })
})
