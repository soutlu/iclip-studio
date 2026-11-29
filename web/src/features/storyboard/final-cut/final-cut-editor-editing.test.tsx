import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { audio, host, mainFile, video } from '@/testing/final-cut'
import {
  CONVERSATION,
  URL_A,
  URL_B,
  URL_SILENT,
  URL_UNREADABLE,
  editorRoot,
  openEditor,
  progress,
  savedClips,
  savedFilm,
  setUpEditorCase,
  tearDownEditorCase,
  toolbar,
  transport,
  undoButton,
  waitSaved,
} from '@/testing/final-cut-editor'
import { putMockProjectMain } from '@/testing/mocks/whole-film'

vi.mock('mediabunny', async () => (await import('@/testing/final-cut-media')).mediabunnyMock())
vi.setConfig({ testTimeout: 15_000 })

beforeEach(setUpEditorCase)
afterEach(tearDownEditorCase)

const NAMES = ['A · 镜头 1', 'B · 镜头 1', 'A · 镜头 2'] as const

const threeVideos = () =>
  mainFile(
    [
      video({ label: 'A · 镜头 1', src: URL_A, duration: 2_000, mediaStart: 500 }),
      video({ id: 'clip-2', label: 'B · 镜头 1', src: URL_B, start: 2_000, duration: 1_500 }),
      video({
        id: 'clip-3',
        label: 'A · 镜头 2',
        src: URL_A,
        start: 3_500,
        duration: 1_500,
        mediaStart: 2_000,
      }),
    ],
    { width: 720, height: 1280 },
  )

const openWith = async (clips: Parameters<typeof mainFile>[0], extra = '') => {
  putMockProjectMain(CONVERSATION, mainFile(clips, { width: 720, height: 1280 }, extra))
  const user = userEvent.setup()
  await openEditor()
  return user
}

const row = () => screen.getByRole('group', { name: '画面 1' })
const clipOf = (label: string) => screen.getByRole('group', { name: new RegExp(`^${label}，`) })
const bodyOf = (label: string) =>
  screen.getByRole('button', { name: new RegExp(`^选中：${label}(，|$)`) })
const savedTag = (id: string) =>
  new RegExp(`<[a-z]+ [^>]*\\bid="${id}"[^>]*>`).exec(savedFilm())?.[0] ?? ''
const savedVideos = () =>
  savedClips().map((tag) =>
    ['data-start', 'data-duration', 'data-media-start'].map(
      (name) => new RegExp(`${name}="([\\d.]+)"`).exec(tag)?.[1],
    ),
  )

describe('final-cut 编辑器 · 多选与剪辑工具', () => {
  const pressed = () =>
    NAMES.filter((label) => bodyOf(label).getAttribute('aria-pressed') === 'true')

  it('Shift/⌘ 多选、`[`/`]` 选播放头左右、多选同步裁剪与工具条批量删除撤销', async () => {
    putMockProjectMain(CONVERSATION, threeVideos())
    const user = userEvent.setup()
    await openEditor()

    // Shift / Meta 加减选与直接点收敛
    await user.click(bodyOf('A · 镜头 1'))
    await user.keyboard('{Shift>}')
    await user.click(bodyOf('A · 镜头 2'))
    await user.keyboard('{/Shift}')
    expect(pressed()).toEqual(['A · 镜头 1', 'A · 镜头 2'])
    await user.keyboard('{Meta>}')
    await user.click(bodyOf('A · 镜头 1'))
    await user.click(bodyOf('B · 镜头 1'))
    await user.keyboard('{/Meta}')
    expect(pressed()).toEqual(['B · 镜头 1', 'A · 镜头 2'])

    // 多选相邻片段共同裁剪结尾（受相邻约束）
    const end = within(row()).getAllByRole('slider', { name: '裁剪结尾' }).at(-1)
    if (end === undefined) throw new Error('没有结尾把手')
    end.focus()
    await user.keyboard('{ArrowLeft}')
    await waitSaved(() => {
      expect(savedClips()[1]).toContain('data-duration="1.4"')
      expect(savedClips()[2]).toContain('data-duration="1.4"')
    })
    await user.click(undoButton())
    await waitSaved(() => expect(savedClips()[1]).toContain('data-duration="1.5"'))

    // `[` / `]` 选播放头左右片段（2s 处分割）
    progress().focus()
    await user.keyboard('{Home}')
    editorRoot().focus()
    await user.keyboard('{Shift>}{ArrowRight}{ArrowRight}{/Shift}')
    await user.keyboard('[[')
    expect(pressed()).toEqual(['A · 镜头 1'])
    await user.keyboard(']')
    expect(pressed()).toEqual(['B · 镜头 1', 'A · 镜头 2'])

    // 工具条「删除」批量删除并波纹前补，单步撤销全部恢复
    await user.click(within(toolbar()).getByRole('button', { name: '删除' }))
    await waitSaved(() => expect(savedClips()).toHaveLength(1))
    await user.click(undoButton())
    await waitSaved(() => expect(savedClips()).toHaveLength(3))
  })

  it('更多剪辑命令菜单与 Esc 分层关闭（先关菜单再取消选中）', async () => {
    putMockProjectMain(CONVERSATION, threeVideos())
    const user = userEvent.setup()
    await openEditor()
    const zoomTo = within(toolbar()).getByRole('button', { name: '缩放到选中的片段' })
    expect(zoomTo).toHaveAttribute('aria-disabled', 'true')

    await user.click(bodyOf('A · 镜头 1'))
    await user.click(within(toolbar()).getByRole('button', { name: '更多剪辑命令' }))
    const menu = await screen.findByRole('menu', { name: '更多剪辑命令' })
    expect(within(menu).getAllByRole('menuitem')).toHaveLength(3)

    // 第一下 Esc 仅关菜单，第二下取消选中
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
    expect(pressed()).toEqual(['A · 镜头 1'])
    await user.keyboard('{Escape}')
    expect(pressed()).toEqual([])

    // 菜单选「选中播放头右边的片段」选中全部并启用缩放按钮
    await user.click(within(toolbar()).getByRole('button', { name: '更多剪辑命令' }))
    await user.click(
      within(await screen.findByRole('menu', { name: '更多剪辑命令' })).getByRole('menuitem', {
        name: /^选中播放头右边的片段/,
      }),
    )
    expect(pressed()).toEqual(['A · 镜头 1', 'B · 镜头 1', 'A · 镜头 2'])
    expect(zoomTo).not.toHaveAttribute('aria-disabled')
  })
})

describe('final-cut 编辑器 · 切开与剃刀工具', () => {
  const razorAt = (target: HTMLElement, x: number, shiftKey = false) =>
    fireEvent.pointerDown(target, {
      button: 0,
      pointerId: 1,
      pointerType: 'mouse',
      clientX: x,
      clientY: 10,
      shiftKey,
    })
  const currentTool = (name: string) =>
    within(toolbar()).getByRole('radio', { name: `${name}工具`, checked: true })

  const openRazorFilm = () =>
    openWith([
      video({ label: 'A · 镜头 1', src: URL_A, duration: 2_000, mediaStart: 500 }),
      video({ id: 'clip-2', label: 'B · 镜头 1', src: URL_B, start: 2_000, duration: 1_500 }),
      host({ start: 0, duration: 3_000, track: 1 }),
    ])

  it('按 S 在播放头处切开单个选中片段并接续入点，撤销还原；未选或多选时不切', async () => {
    const user = await openRazorFilm()
    editorRoot().focus()
    await user.keyboard('{ArrowRight}'.repeat(8))
    // 未选时不切
    expect(fireEvent.keyDown(editorRoot(), { key: 's' })).toBe(false)
    expect(savedClips()).toHaveLength(2)

    await user.click(bodyOf('A · 镜头 1'))
    editorRoot().focus()
    expect(fireEvent.keyDown(editorRoot(), { key: 's' })).toBe(false)
    await waitSaved(() => expect(savedClips()).toHaveLength(3))
    expect(savedVideos()).toEqual([
      ['0', '0.8', '0.5'],
      ['0.8', '1.2', '1.3'],
      ['2', '1.5', '0'],
    ])
    expect(bodyOf('A · 镜头 1，0.8 秒')).toHaveAttribute('aria-pressed', 'true')

    await user.click(undoButton())
    await waitSaved(() => expect(savedClips()).toHaveLength(2))
  })

  it('切开工具（B）按指针时间单点切分、靠边夹紧 0.1s、Shift 跨轨全切并支持一步撤销', async () => {
    const user = await openRazorFilm()
    await user.click(bodyOf('B · 镜头 1'))
    editorRoot().focus()
    await user.keyboard('b')
    expect(currentTool('切开')).toBeVisible()

    // 单点按指针位置切分（不改变原有选中），靠边夹紧至 0.1s
    razorAt(bodyOf('A · 镜头 1'), 50)
    await waitSaved(() => expect(savedClips()).toHaveLength(3))
    expect(savedVideos().slice(0, 2)).toEqual([
      ['0', '0.5', '0.5'],
      ['0.5', '1.5', '1'],
    ])
    expect(bodyOf('B · 镜头 1')).toHaveAttribute('aria-pressed', 'true')

    razorAt(bodyOf('B · 镜头 1'), 201)
    await waitSaved(() => expect(savedClips()).toHaveLength(4))
    expect(savedVideos().slice(2)).toEqual([
      ['2', '0.1', '0'],
      ['2.1', '1.4', '0.1'],
    ])

    // Shift 跨轨全切所有轨道片段，一步撤销恢复
    razorAt(row(), 100, true)
    await waitSaved(() => expect(savedClips()).toHaveLength(5))
    expect(screen.getAllByRole('button', { name: /^选中：测试可填项/ })).toHaveLength(2)
    await user.click(undoButton())
    await waitSaved(() => expect(savedClips()).toHaveLength(4))
    expect(screen.getAllByRole('button', { name: /^选中：测试可填项/ })).toHaveLength(1)
  })

  it('切开工具隐藏裁剪把手且禁拖禁框选；Esc 退回选择工具；右键菜单照常使用且不误切', async () => {
    const user = await openRazorFilm()
    await user.click(bodyOf('B · 镜头 1'))
    editorRoot().focus()
    await user.keyboard('b')
    expect(within(row()).queryAllByRole('slider', { name: /^裁剪/ })).toEqual([])

    // 空白处拖拽不出框选
    razorAt(row(), 380)
    fireEvent.pointerMove(row(), { pointerId: 1, clientX: 100, clientY: 40 })
    expect(screen.queryByTestId('marquee')).toBeNull()
    fireEvent.pointerUp(row(), { pointerId: 1, clientX: 100, clientY: 40 })

    // 右键菜单执行静音不触发切分
    fireEvent.pointerDown(clipOf('B · 镜头 1'), { button: 2, pointerType: 'mouse' })
    fireEvent.contextMenu(clipOf('B · 镜头 1'))
    const menu = await screen.findByRole('menu', { name: 'B · 镜头 1' })
    await user.click(within(menu).getByRole('menuitem', { name: '静音此片段' }))
    await waitSaved(() => expect(savedClips()[1]).toContain('muted="true"'))
    expect(savedClips()).toHaveLength(2)

    // Esc 先取消选中，再退回选择工具
    editorRoot().focus()
    await user.keyboard('{Escape}')
    expect(bodyOf('B · 镜头 1')).toHaveAttribute('aria-pressed', 'false')
    await user.keyboard('{Escape}')
    expect(currentTool('选择')).toBeVisible()
  })
})

describe('final-cut 编辑器 · 右键菜单与分离音频', () => {
  const openMenu = async (label: string) => {
    fireEvent.pointerDown(clipOf(label), { button: 2, pointerType: 'mouse' })
    fireEvent.contextMenu(clipOf(label))
    return screen.findByRole('menu', { name: label })
  }
  const inspector = () => screen.getByRole('tabpanel', { name: '属性' })
  const savedTags = () => savedFilm().match(/<(video|audio) [^>]*>/g) ?? []

  it('片段右键菜单支持单选/多选静音隐藏删除、空档菜单隔离，且无声素材禁用取消静音', async () => {
    const user = await openWith([
      video({ label: 'A · 镜头 1', src: URL_A, start: 2_000, duration: 2_000 }),
      video({ id: 'clip-2', label: '无声', src: URL_SILENT, start: 4_000, muted: true }),
      video({ id: 'clip-3', label: '读不出', src: URL_UNREADABLE, start: 6_000, muted: true }),
    ])

    // 空档右键只出空档菜单
    fireEvent.contextMenu(row(), { clientX: 0 })
    expect(await screen.findByRole('menu', { name: '空档' })).toBeVisible()
    await user.keyboard('{Escape}')

    // 无声素材「取消静音」置灰；不可读素材允许取消静音
    const silentMenu = await openMenu('无声')
    await waitFor(() =>
      expect(within(silentMenu).getByRole('menuitem', { name: '取消静音' })).toHaveAttribute(
        'aria-disabled',
        'true',
      ),
    )
    await user.keyboard('{Escape}')
    const unreadMenu = await openMenu('读不出')
    await user.click(within(unreadMenu).getByRole('menuitem', { name: '取消静音' }))
    await waitSaved(() => expect(savedTag('clip-3')).toContain('data-has-audio="true"'))

    // 多选时右键单个片段：静音只改它，删除删全部选中，菜单开着时忽略全局快捷键
    await user.click(bodyOf('A · 镜头 1'))
    await user.keyboard('{Shift>}')
    await user.click(bodyOf('无声'))
    await user.keyboard('{/Shift}')
    const multiMenu = await openMenu('A · 镜头 1')
    await user.keyboard('m')
    await user.click(within(multiMenu).getByRole('menuitem', { name: '静音此片段' }))
    await waitSaved(() => expect(savedTag('clip-1')).toContain('muted="true"'))
    expect(within(transport()).getByRole('button', { name: '静音' })).toBeVisible()

    const delMenu = await openMenu('A · 镜头 1')
    await user.click(within(delMenu).getByRole('menuitem', { name: /^删除片段/ }))
    await waitSaved(() => expect(savedClips()).toHaveLength(1))
  })

  it('拖拽与框选期间右键不出菜单且不打断操作', async () => {
    await openWith([video({ src: URL_A, start: 1_000, duration: 2_000 })])
    const body = bodyOf('A · 镜头 1')
    fireEvent.pointerDown(body, { button: 0, pointerId: 1, clientX: 10, clientY: 50 })
    fireEvent.pointerMove(body, { pointerId: 1, clientX: 200, clientY: 50 })
    fireEvent.contextMenu(clipOf('A · 镜头 1'))
    expect(screen.queryByRole('menu')).toBeNull()
    fireEvent.pointerUp(body, { pointerId: 1, clientX: 200, clientY: 50 })
    await waitSaved(() => expect(savedTag('clip-1')).not.toContain('data-start="1"'))
  })

  it('分离音频生成联动「原声」行并支持 ⇧⌘B 合并回视频；关闭原声时禁用分离', async () => {
    const user = await openWith([
      video({ src: URL_A, duration: 2_000 }),
      video({ id: 'clip-2', label: '已静音', src: URL_B, start: 2_000, muted: true }),
      audio({ start: 0, duration: 4_000 }),
    ])
    await user.click(bodyOf('已静音'))
    expect(within(inspector()).getByRole('button', { name: '分离音频' })).toHaveAttribute(
      'aria-disabled',
      'true',
    )

    const splitBtn = () =>
      within(toolbar()).getByRole('button', { name: /^(分离音频|合并回视频)$/ })
    await user.click(bodyOf('A · 镜头 1'))
    await waitFor(() => expect(splitBtn()).not.toHaveAttribute('aria-disabled'))
    await user.click(splitBtn())
    expect(screen.getByRole('group', { name: '原声' })).toBeVisible()
    expect(within(inspector()).getByRole('switch', { name: '联动' })).toBeChecked()
    await waitSaved(() => expect(savedTags()).toHaveLength(4))
    expect(savedTags()[0]).toMatch(/^<audio [^>]*data-sync-origin="lk-1"/)

    editorRoot().focus()
    await user.keyboard('{Shift>}{Meta>}b{/Meta}{/Shift}')
    expect(screen.queryByRole('group', { name: '原声' })).toBeNull()
    await waitSaved(() => expect(savedTags()).toHaveLength(3))
    expect(savedTag('clip-1')).toContain('data-has-audio="true"')
  })

  it('分离原声错开时禁止合并、「对齐画面」恢复同步；联动开着改倍速与删除两段同步，右键可解除联动', async () => {
    const user = await openWith([
      audio({
        id: 'voice',
        label: 'A · 镜头 1 · 原声',
        src: URL_A,
        start: 1_400,
        duration: 2_000,
        link: null,
        syncOrigin: 'lk-1',
      }),
      video({
        src: URL_A,
        start: 1_000,
        duration: 2_000,
        muted: true,
        link: null,
        syncOrigin: 'lk-1',
      }),
    ])
    await user.click(bodyOf('A · 镜头 1'))
    expect(within(inspector()).getByTestId('sync-status')).toHaveTextContent('+0.40s')
    expect(within(inspector()).getByRole('button', { name: '合并' })).toHaveAttribute(
      'aria-disabled',
      'true',
    )
    await user.click(within(inspector()).getByRole('button', { name: '定位分离原声' }))
    await user.click(within(inspector()).getByRole('button', { name: '对齐画面' }))
    await waitSaved(() => expect(savedTags()[0]).toContain('data-start="1"'))

    // 开启联动后改倍速同步两端，右键可解除联动，再次开启后删除一端两段同删
    await user.click(within(inspector()).getByRole('switch', { name: '联动' }))
    await waitSaved(() => expect(savedTags()[0]).toContain('data-link='))
    await user.click(within(inspector()).getByRole('button', { name: /^倍速 1x，/ }))
    await user.keyboard('2{Enter}')
    await waitSaved(() =>
      expect(savedTags().every((tag) => tag.includes('data-playback-rate="2"'))).toBe(true),
    )

    const menu = await openMenu('A · 镜头 1')
    await user.click(within(menu).getByRole('menuitem', { name: '解除与画面的联动' }))
    await waitSaved(() => expect(savedTags().join('')).not.toContain('data-link'))

    await user.click(within(inspector()).getByRole('switch', { name: '与分离原声联动' }))
    await waitSaved(() => expect(savedTags()[0]).toContain('data-link='))
    await act(async () => {
      await user.click(bodyOf('A · 镜头 1'))
    })
    await user.keyboard('{Delete}')
    await waitSaved(() => expect(savedTags()).toHaveLength(0))
  })
})
