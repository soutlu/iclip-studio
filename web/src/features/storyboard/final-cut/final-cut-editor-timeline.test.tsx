import { parseAutomation } from '@hyperframes/core/audio-automation'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { audio, host, mainFile, video } from '@/testing/final-cut'
import {
  CONVERSATION,
  TAKE_A,
  URL_A,
  URL_B,
  URL_SILENT,
  URL_UNREADABLE,
  WRITE_URL,
  openEditor,
  previewPages,
  previewSettled,
  progress,
  quietTakes,
  savedClips,
  savedFilm,
  savedVersion,
  serveGenerations,
  setUpEditorCase,
  shot,
  takes,
  tearDownEditorCase,
  toolbar,
  transport,
  twoVideos,
  undoButton,
  waitSaved,
} from '@/testing/final-cut-editor'
import { files } from '@/testing/final-cut-media'
import { makeGenerationJob } from '@/testing/generation-job'
import { server } from '@/testing/mocks/server'
import { putMockProjectMain } from '@/testing/mocks/whole-film'
import { renderWithProviders } from '@/testing/render'
import { FinalCutEditor } from './final-cut-editor'

vi.mock('mediabunny', async () => (await import('@/testing/final-cut-media')).mediabunnyMock())
vi.setConfig({ testTimeout: 15_000 })

beforeEach(setUpEditorCase)
afterEach(tearDownEditorCase)

const timeline = () => screen.getByRole('group', { name: '画面 1' })
const clip = (name: RegExp) => within(timeline()).getByRole('button', { name })
const playheadText = () =>
  screen.getByRole('slider', { name: '时间线播放位置' }).getAttribute('aria-valuetext')
const lastSeekMs = () => {
  const seek = previewPages.latest().commands.findLast((command) => command.type === 'seek')
  return seek?.type === 'seek' ? seek.ms : undefined
}
const placeLine = (x = 0) =>
  vi.spyOn(screen.getByTestId('timeline-playhead'), 'getBoundingClientRect').mockReturnValue({
    x: x - 1,
    y: 0,
    left: x - 1,
    right: x + 1,
    top: 0,
    bottom: 400,
    width: 2,
    height: 400,
    toJSON: () => ({}),
  })
const dragPlayhead = (ms: number) => {
  placeLine()
  const body = clip(/2\.0 秒$/)
  fireEvent.pointerDown(body, { button: 0, pointerId: 1, clientX: 0, clientY: 60 })
  fireEvent.pointerMove(body, { pointerId: 1, clientX: ms / 10, clientY: 60 })
  return () => fireEvent.pointerUp(body, { pointerId: 1, clientX: ms / 10, clientY: 60 })
}

describe('final-cut 编辑器 · 素材加入与镜头页签', () => {
  it('空工程禁用播放与导出、不自动保存；选镜头按 Enter 或点「加入轨道」入轨并支持 Esc 清空与撤销重做', async () => {
    const user = userEvent.setup()
    await openEditor()
    expect(within(transport()).getByRole('button', { name: '播放' })).toHaveAttribute(
      'aria-disabled',
      'true',
    )
    expect(screen.getByRole('button', { name: '导出' })).toHaveAttribute('aria-disabled', 'true')
    expect(savedVersion()).toBe(1)

    // 跨两条原作多选并点击「加入轨道」按面板先后首尾相接，加入后清空选区
    await user.click(await shot(/^出片 B 镜头 1，/))
    await user.click(await shot(/^出片 A 镜头 2，/))
    const dock = screen.getByRole('group', { name: '已选 2 段 · 4.0s' })
    await user.click(within(dock).getByRole('button', { name: '加入轨道' }))
    await waitSaved(() => expect(savedClips()).toHaveLength(2))
    const [second, first] = savedClips()
    expect(first).toContain(`src="${URL_A}"`)
    expect(first).toMatch(/data-start="0" data-duration="2.5"[^>]* data-media-start="2"/)
    expect(second).toContain(`src="${URL_B}"`)
    expect(second).toMatch(/data-start="2.5" data-duration="1.5"[^>]* data-media-start="0"/)
    expect(screen.queryByRole('group', { name: /^已选/ })).toBeNull()

    // 撤销、重做、⌘Z
    await user.click(undoButton())
    await waitSaved(() => expect(savedClips()).toHaveLength(0))
    await user.click(within(toolbar()).getByRole('button', { name: '重做' }))
    await waitSaved(() => expect(savedClips()).toHaveLength(2))
    await user.keyboard('{Meta>}z{/Meta}')
    await waitSaved(() => expect(savedClips()).toHaveLength(0))

    // 素材预览下 Esc 先退出预览再清空选区
    await user.click(await shot(/^出片 A 镜头 2，/))
    expect(screen.getByRole('region', { name: /^素材 · / })).toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('region', { name: /^素材 · / })).toBeNull()
    expect(screen.getByRole('group', { name: '已选 1 段 · 2.5s' })).toBeVisible()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('group', { name: /^已选/ })).toBeNull()
  })

  it('素材有声探测决定是否静音；读写主文件失败支持重试恢复', async () => {
    // 1. 读主文件失败点击重试打开
    const user = userEvent.setup()
    putMockProjectMain(CONVERSATION, twoVideos())
    server.use(
      http.get(WRITE_URL, () => HttpResponse.json({ detail: '服务暂时不可用' }, { status: 503 }), {
        once: true,
      }),
    )
    serveGenerations([...takes, ...quietTakes])
    await renderWithProviders(<FinalCutEditor conversationId={CONVERSATION} saveDelayMs={10} />)
    expect(await screen.findByText(/服务暂时不可用/)).toBeVisible()
    await user.click(screen.getByRole('button', { name: '重试' }))
    await screen.findByRole('toolbar', { name: '剪辑工具' })

    // 2. 保存被拒后点重新保存成功，同时验证有声/无声/不可读素材标记
    server.use(
      http.put(
        WRITE_URL,
        () => HttpResponse.json({ detail: '工作区暂时写不进去' }, { status: 503 }),
        { once: true },
      ),
    )
    await user.click(await shot(/^出片 C 镜头 1，/))
    await user.keyboard('{Enter}')
    expect(await screen.findByText(/工作区暂时写不进去/)).toBeVisible()
    await user.click(screen.getByRole('button', { name: '重新保存' }))
    await waitSaved(() => expect(savedClips()).toHaveLength(3))

    await user.click(await shot(/^出片 D 镜头 1，/))
    await user.keyboard('{Enter}')
    await waitSaved(() => expect(savedClips()).toHaveLength(4))
    const clipOf = (url: string) => savedClips().find((item) => item.includes(`src="${url}"`))
    expect(clipOf(URL_A)).not.toContain('muted')
    for (const url of [URL_SILENT, URL_UNREADABLE]) {
      expect(clipOf(url)).toContain(' muted="true"')
      expect(clipOf(url)).not.toContain('data-has-audio')
    }
  })

  it('镜头页签支持全部/未用/已用筛选、组折叠展开、版本切换与整条加入轨道', async () => {
    const URL_A_EDIT = 'https://media.test/take-a-edit.mp4'
    const URL_C = 'https://media.test/take-c.mp4'
    files.set(URL_A_EDIT, { keyframes: [0, 1.5], duration: 3 })
    files.set(URL_C, { keyframes: [0, 1], duration: 2 })
    const records = [
      ...takes,
      makeGenerationJob({
        operation: 'compose',
        createdAt: '2026-09-01T10:10:00Z',
        outputUrl: URL_A_EDIT,
        shotIndex: 1,
        rootJobId: TAKE_A,
        sourceJobId: TAKE_A,
        durationMs: 3000,
      }),
      makeGenerationJob({
        createdAt: '2026-09-01T10:15:00Z',
        outputUrl: URL_C,
        shotIndex: 2,
        durationMs: 2000,
      }),
    ]
    putMockProjectMain(CONVERSATION, mainFile([video({ src: URL_A, duration: 2_000 })]))
    const user = userEvent.setup()
    await openEditor(records)
    await shot(/^出片 A 镜头 1，0\.0–1\.5 秒/)

    const group = (index: number) => screen.getByRole('group', { name: `镜头组 ${index}` })
    const card = (index: number, take: string) =>
      within(group(index)).getByRole('article', { name: `出片 ${take}` })
    const filterButton = (name: string) =>
      within(screen.getByRole('radiogroup', { name: '素材筛选' })).getByRole('radio', { name })

    // 筛选全部/未用/已用
    await user.click(filterButton('已用'))
    expect(screen.queryByRole('group', { name: '镜头组 2' })).toBeNull()
    expect(within(group(1)).getAllByRole('article')).toHaveLength(1)
    await user.click(filterButton('未用'))
    expect(within(group(1)).getByRole('article', { name: '出片 B' })).toBeVisible()
    await user.click(filterButton('全部'))

    // 组折叠展开
    const head = within(group(1)).getByRole('button', { name: /^镜头组 1/ })
    await user.click(head)
    expect(within(group(1)).queryByRole('article')).toBeNull()
    await user.click(head)

    // 版本切换 V2 → V1 显示已用与 6.0s
    const versions = within(card(1, 'A')).getByRole('radiogroup', { name: '出片 A 的版本' })
    await user.click(within(versions).getByRole('radio', { name: 'V1 原片，已用' }))
    expect(await shot(/^出片 A 镜头 3，4\.5–6\.0 秒/)).toBeVisible()

    // 卡片「+」把出片 B 整条接在末尾（保留别处选区）
    await user.click(await shot(/^出片 A 镜头 1，0\.0–2\.0 秒/))
    await user.click(within(card(1, 'B')).getByRole('button', { name: '整条加入轨道' }))
    await waitSaved(() => expect(savedClips()).toHaveLength(3))
    expect(screen.getByRole('group', { name: '已选 1 段 · 2.0s' })).toBeVisible()
  })
})

describe('final-cut 编辑器 · 时间线轨道、裁剪与播放头交互', () => {
  it('多轨道命名、行头隐藏与配乐静音落盘，仅含元素的工程也可播放', async () => {
    putMockProjectMain(
      CONVERSATION,
      mainFile(
        [
          host({ start: 0, duration: 2_000, track: 0 }),
          video({ label: 'A · 镜头 2', src: URL_A, duration: 2_000, track: 1 }),
          audio({ duration: 2_000, track: 0 }),
          audio({ id: 'audio-2', label: '音效', duration: 1_000, track: 1 }),
        ],
        { width: 720, height: 1280 },
      ),
    )
    const user = userEvent.setup()
    await openEditor()
    expect(within(transport()).getByRole('button', { name: '播放' })).not.toHaveAttribute(
      'aria-disabled',
      'true',
    )
    expect(screen.getByRole('group', { name: '画面 2' })).toBeVisible()
    expect(screen.getByRole('group', { name: '配乐 1' })).toBeVisible()
    expect(screen.getByRole('group', { name: '配乐 2' })).toBeVisible()

    await user.click(screen.getByRole('button', { name: '隐藏画面 2' }))
    await waitSaved(() => expect(savedFilm()).toContain('data-hidden'))
    await user.click(screen.getByRole('button', { name: '静音配乐 1' }))
    await waitSaved(() => expect(savedFilm().match(/data-hidden=""/g)).toHaveLength(2))
    await user.click(screen.getByRole('button', { name: '显示画面 2' }))
    await user.click(screen.getByRole('button', { name: '取消静音配乐 1' }))
    await waitSaved(() => expect(savedFilm()).not.toContain('data-hidden'))
  })

  it('删除片段受波纹开关控制；方向键裁剪受素材时长与相邻片段约束', async () => {
    putMockProjectMain(CONVERSATION, twoVideos())
    const user = userEvent.setup()
    await openEditor()

    // 方向键裁剪结尾与开头
    await user.click(clip(/1\.5 秒$/))
    const end = within(timeline()).getByRole('slider', { name: '裁剪结尾' })
    end.focus()
    await user.keyboard('{ArrowLeft}')
    const timed = (start: string, duration: string, mediaStart: string) =>
      new RegExp(
        `data-start="${start}" data-duration="${duration}"[^>]* data-media-start="${mediaStart}"`,
      )
    await waitSaved(() => expect(savedClips()[1]).toMatch(timed('2', '1.4', '0')))
    await user.keyboard('{Shift>}{ArrowRight}{ArrowRight}{/Shift}')
    await waitSaved(() => expect(savedClips()[1]).toMatch(timed('2', '3', '0')))

    const start = within(timeline()).getByRole('slider', { name: '裁剪开头' })
    start.focus()
    await user.keyboard('{ArrowRight}')
    await waitSaved(() => expect(savedClips()[1]).toMatch(timed('2.1', '2.9', '0.1')))
    await user.keyboard('{Shift>}{ArrowLeft}{/Shift}')
    await waitSaved(() => expect(savedClips()[1]).toMatch(timed('2', '3', '0')))

    // 关闭波纹删除第一段：第二段原地不动；撤销后开启波纹再删：第二段前补到 0
    await user.click(within(toolbar()).getByRole('button', { name: '波纹编辑' }))
    await user.click(clip(/2\.0 秒$/))
    await user.keyboard('{Delete}')
    await waitSaved(() => expect(savedClips()).toHaveLength(1))
    expect(savedClips()[0]).toContain('data-start="2"')

    await user.click(undoButton())
    await waitSaved(() => expect(savedClips()).toHaveLength(2))
    await user.click(within(toolbar()).getByRole('button', { name: '波纹编辑' }))
    await user.click(clip(/2\.0 秒$/))
    await user.keyboard('{Delete}')
    await waitSaved(() => expect(savedClips()).toHaveLength(1))
    expect(savedClips()[0]).toContain('data-start="0"')
  })

  it('播放头拖拽吸附与关闭吸附、裁剪把手优先于播放头竖线，右键竖线出片段菜单', async () => {
    putMockProjectMain(CONVERSATION, twoVideos())
    const user = userEvent.setup()
    await openEditor()

    const release = dragPlayhead(2_060)
    expect(screen.getByTestId('snap-guide')).toHaveStyle({ left: '200px' })
    await waitFor(() => expect(lastSeekMs()).toBe(2_000))
    release()
    expect(screen.queryByTestId('snap-guide')).toBeNull()

    // 关吸附后不吸边
    await user.click(within(toolbar()).getByRole('button', { name: '吸附' }))
    const releaseFree = dragPlayhead(2_060)
    expect(screen.queryByTestId('snap-guide')).toBeNull()
    await waitFor(() => expect(lastSeekMs()).toBe(2_060))
    releaseFree()

    // 播放头移回 0 秒，在竖线下的开头把手拖移执行裁剪而不拖播放头
    progress().focus()
    await user.keyboard('{Home}')
    await user.click(clip(/2\.0 秒$/))
    placeLine()
    const startHandle = within(timeline()).getByRole('slider', { name: '裁剪开头' })
    fireEvent.pointerDown(startHandle, { button: 0, pointerId: 1, clientX: 0, clientY: 60 })
    fireEvent.pointerMove(startHandle, { pointerId: 1, clientX: 30, clientY: 60 })
    fireEvent.pointerUp(startHandle, { pointerId: 1, clientX: 30, clientY: 60 })
    await waitSaved(() => expect(savedClips()[0]).toContain('data-start="0.3" data-duration="1.7"'))
    expect(progress()).toHaveAttribute('aria-valuetext', '00:00.00 / 00:03.50')

    // 竖线上点右键弹出片段菜单
    const body = clip(/1\.7 秒$/)
    fireEvent.pointerDown(body, { button: 2, pointerId: 1, pointerType: 'mouse', clientX: 0 })
    fireEvent.contextMenu(body, { clientX: 0 })
    expect(await screen.findByRole('menu', { name: 'A · 镜头 1' })).toBeVisible()
  })

  it('关键帧点优先于播放头竖线；点选播放头外片段入内（播放中继续播），Shift 加选与游标不动播放头', async () => {
    const lane = JSON.stringify({
      version: 1,
      lanes: [
        {
          target: 'volume',
          points: [
            { t: 0, v: 2 },
            { t: 2, v: 2 },
          ],
        },
      ],
    })
    putMockProjectMain(
      CONVERSATION,
      mainFile(
        [
          video({ src: URL_A, duration: 2_000, automation: lane }),
          video({ id: 'clip-2', src: URL_B, start: 2_000, duration: 1_500 }),
        ],
        { width: 720, height: 1280 },
      ),
    )
    const user = userEvent.setup()
    await openEditor()
    await previewSettled()

    // 竖线下的音量关键帧拖移不移动播放头
    await user.click(clip(/2\.0 秒$/))
    placeLine()
    const point = within(timeline()).getByRole('slider', { name: '音量关键帧 1' })
    fireEvent.pointerDown(point, { button: 0, pointerId: 1, clientX: 0, clientY: 10 })
    fireEvent.pointerMove(point, { pointerId: 1, clientX: 0, clientY: 40 })
    fireEvent.pointerUp(point, { pointerId: 1, clientX: 0, clientY: 40 })
    await waitSaved(() => {
      const auto = new DOMParser()
        .parseFromString(savedFilm(), 'text/html')
        .getElementById('clip-1')
        ?.getAttribute('data-automation')
      expect(parseAutomation(auto ?? '{"version":1,"lanes":[]}').lanes[0]?.points[0]?.v).not.toBe(2)
    })
    expect(playheadText()).toBe('00:00.00')

    // 游标在片段边附近吸附显示时间但不跳播；Shift 加选也不动播放头
    fireEvent.pointerMove(clip(/1\.5 秒$/), { clientX: 206, clientY: 60, pointerType: 'mouse' })
    expect(screen.getByTestId('timeline-skimmer-time')).toHaveTextContent('00:02.00')
    fireEvent.pointerOut(clip(/1\.5 秒$/), { relatedTarget: toolbar() })
    expect(screen.queryByTestId('timeline-skimmer')).toBeNull()

    await user.keyboard('{Shift>}')
    await user.click(clip(/1\.5 秒$/))
    await user.keyboard('{/Shift}')
    expect(playheadText()).toBe('00:00.00')

    // 播放中点选播放头外片段：seek 到片段内后继续发 play
    await user.click(within(transport()).getByRole('button', { name: '播放' }))
    previewPages.latest().post({ type: 'playing', playing: true })
    expect(await within(transport()).findByRole('button', { name: '暂停' })).toBeVisible()
    await user.click(clip(/1\.5 秒$/))
    await waitFor(() => {
      const commands = previewPages.latest().commands
      const seekIdx = commands.findLastIndex((command) => command.type === 'seek')
      expect(commands[seekIdx]).toMatchObject({ type: 'seek', ms: 2_750 })
      expect(commands.slice(seekIdx + 1).map((command) => command.type)).toContain('play')
    })
  })

  it('双击片段从「字幕」切到「属性」；素材预览时点击时间线片段切回工程预览', async () => {
    putMockProjectMain(CONVERSATION, twoVideos())
    const user = userEvent.setup()
    await openEditor()
    const side = screen.getByRole('complementary', { name: '镜头、元素、模板、配乐、字幕和属性' })

    await user.click(await shot(/^出片 A 镜头 2，/))
    expect(screen.getByRole('region', { name: /^素材 · / })).toBeInTheDocument()
    await user.click(clip(/1\.5 秒$/))
    expect(screen.queryByRole('region', { name: /^素材 · / })).toBeNull()

    await user.click(within(side).getByRole('tab', { name: /^字幕/ }))
    await user.dblClick(clip(/2\.0 秒$/))
    expect(within(side).getByRole('tab', { name: '属性' })).toHaveAttribute('aria-selected', 'true')
  })
})
