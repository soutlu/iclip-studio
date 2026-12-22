import { fireEvent, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mainFile, video } from '@/testing/final-cut'
import {
  CONVERSATION,
  TAKE_A,
  URL_A,
  URL_B,
  URL_SILENT,
  URL_UNREADABLE,
  WRITE_URL,
  openEditor,
  progress,
  quietTakes,
  savedClips,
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
import { files } from '@/testing/final-cut-media'
import { makeGenerationJob } from '@/testing/generation-job'
import { server } from '@/testing/mocks/server'
import { putMockProjectMain } from '@/testing/mocks/whole-film'
import { renderWithProviders } from '@/testing/render'
import { FinalCutEditor } from './final-cut-editor'

vi.mock('mediabunny', async () => (await import('@/testing/final-cut-media')).mediabunnyMock())

beforeEach(setUpEditorCase)
afterEach(tearDownEditorCase)

const timeline = () => screen.getByRole('group', { name: '画面 1' })
const clip = (name: RegExp) => within(timeline()).getByRole('button', { name })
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

describe('final-cut 编辑器 · 素材加入与镜头页签', () => {
  it('多选镜头加入轨道按面板先后首尾相接，可撤销重做', async () => {
    const user = userEvent.setup()
    await openEditor()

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

  it('镜头页签支持版本切换与整条加入轨道', async () => {
    const URL_A_EDIT = 'https://media.test/take-a-edit.mp4'
    files.set(URL_A_EDIT, { keyframes: [0, 1.5], duration: 3 })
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
    ]
    putMockProjectMain(CONVERSATION, mainFile([video({ src: URL_A, duration: 2_000 })]))
    const user = userEvent.setup()
    await openEditor(records)
    await shot(/^出片 A 镜头 1，0\.0–1\.5 秒/)

    const card = (take: string) =>
      within(screen.getByRole('group', { name: '镜头组 1' })).getByRole('article', {
        name: `出片 ${take}`,
      })

    // 版本切换 V2 → V1 显示已用与 6.0s
    const versions = within(card('A')).getByRole('radiogroup', { name: '出片 A 的版本' })
    await user.click(within(versions).getByRole('radio', { name: 'V1 原片，已用' }))
    expect(await shot(/^出片 A 镜头 3，4\.5–6\.0 秒/)).toBeVisible()

    // 卡片「+」把出片 B 整条接在末尾（保留别处选区）
    await user.click(await shot(/^出片 A 镜头 1，0\.0–2\.0 秒/))
    await user.click(within(card('B')).getByRole('button', { name: '整条加入轨道' }))
    await waitSaved(() => expect(savedClips()).toHaveLength(3))
    expect(screen.getByRole('group', { name: '已选 1 段 · 2.0s' })).toBeVisible()
  })
})

describe('final-cut 编辑器 · 时间线轨道、裁剪与播放头交互', () => {
  it('删除片段后是否前补由波纹开关决定', async () => {
    putMockProjectMain(CONVERSATION, twoVideos())
    const user = userEvent.setup()
    await openEditor()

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

  it('播放头竖线压在裁剪把手上时，拖动是裁剪', async () => {
    putMockProjectMain(CONVERSATION, twoVideos())
    const user = userEvent.setup()
    await openEditor()

    await user.click(clip(/2\.0 秒$/))
    placeLine()
    const startHandle = within(timeline()).getByRole('slider', { name: '裁剪开头' })
    fireEvent.pointerDown(startHandle, { button: 0, pointerId: 1, clientX: 0, clientY: 60 })
    fireEvent.pointerMove(startHandle, { pointerId: 1, clientX: 30, clientY: 60 })
    fireEvent.pointerUp(startHandle, { pointerId: 1, clientX: 30, clientY: 60 })
    await waitSaved(() => expect(savedClips()[0]).toContain('data-start="0.3" data-duration="1.7"'))
    expect(progress()).toHaveAttribute('aria-valuetext', '00:00.00 / 00:03.50')
  })
})
