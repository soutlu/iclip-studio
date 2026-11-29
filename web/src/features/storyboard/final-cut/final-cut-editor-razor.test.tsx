import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { host, mainFile, video } from '@/testing/final-cut'
import {
  CONVERSATION,
  URL_A,
  URL_B,
  editorRoot,
  openEditor,
  progress,
  savedClips,
  savedFilm,
  setUpEditorCase,
  tearDownEditorCase,
  toolbar,
  waitSaved,
} from '@/testing/final-cut-editor'
import { putMockProjectMain } from '@/testing/mocks/whole-film'

vi.mock('mediabunny', async () => (await import('@/testing/final-cut-media')).mediabunnyMock())

vi.setConfig({ testTimeout: 15_000 })

beforeEach(setUpEditorCase)
afterEach(tearDownEditorCase)

describe('final-cut 编辑器 · 切开', () => {
  // 画面 1：A 镜头 1 在 0–2 秒、B 镜头 1 在 2–3.5 秒；画面 2：元素片段在 0–3 秒
  const film = () =>
    mainFile(
      [
        video({ label: 'A · 镜头 1', src: URL_A, duration: 2_000, mediaStart: 500 }),
        video({ id: 'clip-2', label: 'B · 镜头 1', src: URL_B, start: 2_000, duration: 1_500 }),
        host({ start: 0, duration: 3_000, track: 1 }),
      ],
      { width: 720, height: 1280 },
    )
  const open = async () => {
    putMockProjectMain(CONVERSATION, film())
    const user = userEvent.setup()
    await openEditor()
    return user
  }
  const lanes = () => screen.getByRole('group', { name: '画面 1' })
  /** 选中片段的按钮：`label` 是名字，名字重了时连时长一起写（「A · 镜头 1，0.8 秒」）。 */
  const body = (label: string) =>
    screen.getByRole('button', { name: new RegExp(`^选中：${label}(，|$)`) })
  const pressedOf = (label: string) => body(label).getAttribute('aria-pressed')
  /** 时间线上的片段，按名字和时长，按时间线上的先后。 */
  const shownClips = () =>
    screen
      .getAllByRole('button', { name: /^选中：/ })
      .map((each) => each.getAttribute('aria-label'))
  /** 存出的文件里的视频片段：起点、时长、入点（秒）。 */
  const savedVideos = () =>
    savedClips().map((tag) =>
      ['data-start', 'data-duration', 'data-media-start'].map(
        (name) => new RegExp(`${name}="([\\d.]+)"`).exec(tag)?.[1],
      ),
    )
  /** 把播放头挪到第 `tenths` 个 0.1 秒（从 0 起）。 */
  const playheadTo = async (user: ReturnType<typeof userEvent.setup>, tenths: number) => {
    await act(() => new Promise((resolve) => setTimeout(resolve, 500)))
    editorRoot().focus()
    await user.keyboard('{ArrowRight}'.repeat(tenths))
  }
  /** 点选片段会把播放头挪进片段里：用进度条把它放回 0.8 秒（在 A 镜头 1 里、不在 B 镜头 1 里）。 */
  const playheadBack = async (user: ReturnType<typeof userEvent.setup>) => {
    progress().focus()
    await user.keyboard(`{Home}${'{ArrowRight}'.repeat(8)}`)
  }
  /** 工具条分段里按下的那个工具（`name` 是「选择」或「切开」）。 */
  const currentTool = (name: string) =>
    within(toolbar()).getByRole('radio', { name: `${name}工具`, checked: true })
  const commands = () => within(toolbar()).getByRole('button', { name: '更多剪辑命令' })
  // 测试里时间线没有宽度，按一秒 100 像素排：横坐标 x 就是第 x × 10 毫秒
  const razorAt = (target: HTMLElement, x: number, shiftKey = false) =>
    fireEvent.pointerDown(target, {
      button: 0,
      pointerId: 1,
      pointerType: 'mouse',
      clientX: x,
      clientY: 10,
      shiftKey,
    })

  it('按 S 在播放头处切开选中的片段：后半段紧跟着、入点接上，选着的还是前半段，一步撤销', async () => {
    const user = await open()
    await playheadTo(user, 8)
    await user.click(body('A · 镜头 1'))
    editorRoot().focus()
    // 键被用掉了：不往别处传
    expect(fireEvent.keyDown(editorRoot(), { key: 's' })).toBe(false)
    await waitSaved(() => expect(savedClips()).toHaveLength(3))
    expect(savedVideos()).toEqual([
      ['0', '0.8', '0.5'],
      ['0.8', '1.2', '1.3'],
      ['2', '1.5', '0'],
    ])
    expect(shownClips()).toEqual([
      '选中：A · 镜头 1，0.8 秒',
      '选中：A · 镜头 1，1.2 秒',
      '选中：B · 镜头 1，1.5 秒',
      '选中：测试可填项，3.0 秒',
    ])
    expect(body('A · 镜头 1，0.8 秒')).toHaveAttribute('aria-pressed', 'true')
    expect(body('A · 镜头 1，1.2 秒')).toHaveAttribute('aria-pressed', 'false')

    await user.click(within(toolbar()).getByRole('button', { name: '撤销' }))
    await waitSaved(() => expect(savedClips()).toHaveLength(2))
  })

  it('S 切不开时什么都不做：没选中、播放头不在选中的片段里；选中了多个时提示只选一个', async () => {
    const user = await open()
    await playheadTo(user, 8)
    expect(fireEvent.keyDown(editorRoot(), { key: 's' })).toBe(false)
    await user.click(body('B · 镜头 1'))
    await playheadBack(user)
    editorRoot().focus()
    expect(fireEvent.keyDown(editorRoot(), { key: 's' })).toBe(false)
    await user.keyboard('{Shift>}')
    await user.click(body('A · 镜头 1'))
    await user.keyboard('{/Shift}')
    editorRoot().focus()
    await user.keyboard('s')
    expect(
      (
        await within(screen.getByRole('region', { name: /Notifications/ })).findAllByRole(
          'listitem',
        )
      ).length,
    ).toBeGreaterThan(0)
    await act(() => new Promise((resolve) => setTimeout(resolve, 900)))
    expect(savedClips()).toHaveLength(2)
    expect(within(toolbar()).getByRole('button', { name: '撤销' })).toHaveAttribute(
      'aria-disabled',
      'true',
    )
  })

  it('工具条「更多剪辑命令」里的「在播放头处切开」：切不开时置灰、悬停说明原因；能切时点了就切', async () => {
    const user = await open()
    await playheadTo(user, 8)
    await user.click(commands())
    const item = () =>
      within(screen.getByRole('menu', { name: '更多剪辑命令' })).getByRole('menuitem', {
        name: /^在播放头处切开/,
      })
    expect(item()).toHaveAttribute('aria-disabled', 'true')
    expect(item()).toHaveTextContent('S')
    await user.hover(item())
    expect(await screen.findByRole('tooltip')).not.toBeEmptyDOMElement()
    await user.click(item())
    expect(screen.getByRole('menu', { name: '更多剪辑命令' })).toBeVisible()
    await user.keyboard('{Escape}{Escape}')
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())

    await user.click(body('B · 镜头 1'))
    await playheadBack(user)
    await user.click(commands())
    await user.hover(item())
    expect(await screen.findByRole('tooltip')).not.toBeEmptyDOMElement()
    await user.keyboard('{Escape}{Escape}')
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())

    await user.click(body('A · 镜头 1'))
    await user.click(commands())
    expect(item()).not.toHaveAttribute('aria-disabled')
    await user.click(item())
    await waitSaved(() => expect(savedClips()).toHaveLength(3))
  })

  it('点过「选择 / 切开」后焦点留在分段上：B / V 照常换工具，Delete 照常删掉选中的片段', async () => {
    const user = await open()
    await user.click(body('B · 镜头 1'))
    const select = within(toolbar()).getByRole('radio', { name: '选择工具' })
    await user.click(select)
    expect(select).toHaveFocus()

    await user.keyboard('b')
    expect(currentTool('切开')).toBeVisible()
    expect(select).toHaveFocus()
    await user.keyboard('v')
    expect(currentTool('选择')).toBeVisible()

    await user.keyboard('{Delete}')
    await waitSaved(() => expect(savedClips()).toHaveLength(1))
    expect(screen.queryByRole('button', { name: /^选中：B · 镜头 1/ })).toBeNull()
  })

  it('B 换成切开工具：工具条的分段跟着换；点片段在点的地方切开、选中不变，点得太靠边夹进 0.1 秒', async () => {
    const user = await open()
    await user.click(body('B · 镜头 1'))
    editorRoot().focus()
    await user.keyboard('b')
    expect(currentTool('切开')).toBeVisible()
    expect(within(toolbar()).getByRole('radio', { name: '选择工具' })).not.toBeChecked()

    // 指针在各行上时有一条切分线跟着它，时间尺上写着会切在哪（不吸附）；移出时间线就收起
    fireEvent.pointerMove(lanes(), { clientX: 50, clientY: 10 })
    expect(screen.getByTestId('timeline-skimmer')).toBeInTheDocument()
    expect(screen.getByTestId('timeline-skimmer-time')).toHaveTextContent('00:00.50')
    fireEvent.pointerOut(lanes(), { relatedTarget: toolbar() })
    expect(screen.queryByTestId('timeline-skimmer')).toBeNull()

    razorAt(body('A · 镜头 1'), 50)
    await waitSaved(() => expect(savedClips()).toHaveLength(3))
    expect(savedVideos().slice(0, 2)).toEqual([
      ['0', '0.5', '0.5'],
      ['0.5', '1.5', '1'],
    ])
    expect(pressedOf('B · 镜头 1')).toBe('true')
    expect(pressedOf('A · 镜头 1，0.5 秒')).toBe('false')

    // 点在离开头 0.01 秒处：切在离开头 0.1 秒（最短片段长度）处
    razorAt(body('B · 镜头 1'), 201)
    await waitSaved(() => expect(savedClips()).toHaveLength(4))
    expect(savedVideos().slice(2)).toEqual([
      ['2', '0.1', '0'],
      ['2.1', '1.4', '0.1'],
    ])
  })

  it('切开工具切的是指针所在那一行、那个时间上的片段，不看按下的是哪个元素', async () => {
    const user = await open()
    editorRoot().focus()
    await user.keyboard('b')
    // 按在 A 上、指针的时间已经在 B 上（2.5 秒）：切的是 B
    razorAt(body('A · 镜头 1'), 250)
    await waitSaved(() => expect(savedClips()).toHaveLength(3))
    expect(savedVideos()).toEqual([
      ['0', '2', '0.5'],
      ['2', '0.5', '0'],
      ['2.5', '1', '0.5'],
    ])
  })

  it('切开工具下按着 Shift 点：在那个时间把所有能切的片段一起切开，点在空白处也一样', async () => {
    const user = await open()
    editorRoot().focus()
    await user.keyboard('b')
    razorAt(lanes(), 100, true)
    await waitSaved(() => expect(savedClips()).toHaveLength(3))
    expect(shownClips()).toEqual([
      '选中：A · 镜头 1，1.0 秒',
      '选中：A · 镜头 1，1.0 秒',
      '选中：B · 镜头 1，1.5 秒',
      '选中：测试可填项，1.0 秒',
      '选中：测试可填项，2.0 秒',
    ])
    expect(within(toolbar()).getByRole('button', { name: '撤销' })).not.toHaveAttribute(
      'aria-disabled',
    )
    // 一步撤销：两个片段都回去
    await user.click(within(toolbar()).getByRole('button', { name: '撤销' }))
    await waitFor(() => expect(shownClips()).toHaveLength(3))
  })

  it('切开工具下选中的片段没有裁剪把手：原来聚焦在把手上时焦点交还编辑器，按方向键不改文件；回到选择后把手回来', async () => {
    const user = await open()
    await user.click(body('B · 镜头 1'))
    within(lanes()).getByRole('slider', { name: '裁剪结尾' }).focus()
    await user.keyboard('b')
    expect(currentTool('切开')).toBeVisible()
    expect(within(lanes()).queryAllByRole('slider', { name: /^裁剪/ })).toEqual([])
    expect(editorRoot()).toHaveFocus()
    await user.keyboard('{ArrowLeft}{Shift>}{ArrowRight}{/Shift}')
    await act(() => new Promise((resolve) => setTimeout(resolve, 900)))
    expect(savedVideos()).toEqual([
      ['0', '2', '0.5'],
      ['2', '1.5', '0'],
    ])
    expect(pressedOf('B · 镜头 1')).toBe('true')

    await user.keyboard('v')
    expect(within(lanes()).getAllByRole('slider', { name: /^裁剪/ })).toHaveLength(2)
  })

  it('切开工具下不能拖片段、不能框选、点片段（含按 Enter）不选中；Esc 先取消选中再回到选择，V 也回到选择', async () => {
    const user = await open()
    await user.click(body('B · 镜头 1'))
    editorRoot().focus()
    await user.keyboard('b')
    // 在片段上按下又拖：只是在按下的地方切一刀，片段不跟着走
    const host = body('测试可填项')
    razorAt(host, 290)
    fireEvent.pointerMove(host, { pointerId: 1, clientX: 100, clientY: 40 })
    fireEvent.pointerUp(host, { pointerId: 1, clientX: 100, clientY: 40 })
    await waitSaved(() => expect(savedFilm()).toContain('data-start="0" data-duration="2.9"'))
    expect(savedFilm()).toMatch(/data-start="2.9" data-duration="0.1"/)
    // 在空白处按下又拖：不出框
    razorAt(lanes(), 380)
    fireEvent.pointerMove(lanes(), { pointerId: 1, clientX: 100, clientY: 40 })
    expect(screen.queryByTestId('marquee')).toBeNull()
    fireEvent.pointerUp(lanes(), { pointerId: 1, clientX: 100, clientY: 40 })
    expect(savedVideos()).toEqual([
      ['0', '2', '0.5'],
      ['2', '1.5', '0'],
    ])
    body('A · 镜头 1').focus()
    await user.keyboard('{Enter}')
    expect(pressedOf('A · 镜头 1')).toBe('false')
    expect(pressedOf('B · 镜头 1')).toBe('true')

    editorRoot().focus()
    await user.keyboard('{Escape}')
    expect(pressedOf('B · 镜头 1')).toBe('false')
    expect(currentTool('切开')).toBeVisible()
    await user.keyboard('{Escape}')
    expect(currentTool('选择')).toBeVisible()
    await user.keyboard('b')
    expect(currentTool('切开')).toBeVisible()
    await user.keyboard('v')
    expect(currentTool('选择')).toBeVisible()
    await user.keyboard('b')
    await user.keyboard('a')
    expect(currentTool('选择')).toBeVisible()
    // 回到选择以后点片段又是选中
    await user.click(body('A · 镜头 1'))
    expect(pressedOf('A · 镜头 1')).toBe('true')
  })

  it('切开工具下片段的右键菜单照常能用：选里面的项不当成在时间线上点了一下', async () => {
    const user = await open()
    editorRoot().focus()
    await user.keyboard('b')
    const clip = screen.getByRole('group', { name: /^B · 镜头 1，/ })
    fireEvent.pointerDown(clip, { button: 2, pointerType: 'mouse' })
    fireEvent.contextMenu(clip)
    const menu = await screen.findByRole('menu', { name: 'B · 镜头 1' })
    const mute = within(menu).getByRole('menuitem', { name: '静音此片段' })
    // 按着 Shift 在菜单项上按下：不在那个位置切开所有片段
    razorAt(mute, 100, true)
    await user.click(mute)
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
    await waitSaved(() => expect(savedClips()[1]).toContain('muted="true"'))
    expect(savedClips()).toHaveLength(2)
    expect(shownClips()).toHaveLength(3)
  })

  it('片段右键菜单最上面是「在播放头处切开」：播放头在片段里时能切，不在时置灰、悬停说明原因', async () => {
    const user = await open()
    await playheadTo(user, 8)
    const openMenu = async (label: string) => {
      const clip = screen.getByRole('group', { name: new RegExp(`^${label}，`) })
      fireEvent.pointerDown(clip, { button: 2, pointerType: 'mouse' })
      fireEvent.contextMenu(clip)
      return screen.findByRole('menu', { name: label })
    }
    const splitItem = (menu: HTMLElement) =>
      within(menu).getByRole('menuitem', { name: /^在播放头处切开/ })

    const outside = await openMenu('B · 镜头 1')
    expect(splitItem(outside)).toHaveAttribute('aria-disabled', 'true')
    await user.hover(splitItem(outside))
    expect(await screen.findByRole('tooltip')).not.toBeEmptyDOMElement()
    await user.click(splitItem(outside))
    expect(screen.getByRole('menu', { name: 'B · 镜头 1' })).toBeVisible()
    await user.keyboard('{Escape}{Escape}')
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())

    const inside = await openMenu('A · 镜头 1')
    expect(splitItem(inside)).not.toHaveAttribute('aria-disabled')
    expect(splitItem(inside)).toHaveTextContent('S')
    await user.click(splitItem(inside))
    await waitSaved(() => expect(savedClips()).toHaveLength(3))
    expect(savedVideos()[1]).toEqual(['0.8', '1.2', '1.3'])
  })
})
