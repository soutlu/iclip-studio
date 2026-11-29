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
  waitSaved,
} from '@/testing/final-cut-editor'
import { putMockProjectMain } from '@/testing/mocks/whole-film'

vi.mock('mediabunny', async () => (await import('@/testing/final-cut-media')).mediabunnyMock())

vi.setConfig({ testTimeout: 15_000 })

beforeEach(setUpEditorCase)
afterEach(tearDownEditorCase)

describe('final-cut 编辑器 · 多选', () => {
  // 一行三个片段：A 镜头 1 在 0–2 秒，B 镜头 1 在 2–3.5 秒，A 镜头 2 在 3.5–5 秒
  const threeVideos = () =>
    mainFile(
      [
        video({ label: 'A · 镜头 1', src: URL_A, duration: 2_000 }),
        video({
          id: 'clip-2',
          label: 'B · 镜头 1',
          src: URL_B,
          start: 2_000,
          duration: 1_500,
        }),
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
  const row = () => screen.getByRole('group', { name: '画面 1' })
  const NAMES = ['A · 镜头 1', 'B · 镜头 1', 'A · 镜头 2'] as const
  const clip = (label: (typeof NAMES)[number]) =>
    within(row()).getByRole('button', { name: new RegExp(`^选中：${label}，`) })
  /** 选中着的片段，按时间线上的先后。 */
  const pressed = () => NAMES.filter((label) => clip(label).getAttribute('aria-pressed') === 'true')

  const openThree = async () => {
    putMockProjectMain(CONVERSATION, threeVideos())
    const user = userEvent.setup()
    await openEditor()
    return user
  }

  it('Shift、⌘ 点片段逐个加减选中，每个选中的片段都有两端的把手；直接点收成只选这一个', async () => {
    const user = await openThree()
    await user.click(clip('A · 镜头 1'))
    await user.keyboard('{Shift>}')
    await user.click(clip('A · 镜头 2'))
    await user.keyboard('{/Shift}')
    expect(pressed()).toEqual(['A · 镜头 1', 'A · 镜头 2'])
    expect(within(row()).getAllByRole('slider', { name: /^裁剪/ })).toHaveLength(4)

    await user.keyboard('{Meta>}')
    await user.click(clip('A · 镜头 1'))
    await user.click(clip('B · 镜头 1'))
    await user.keyboard('{/Meta}')
    expect(pressed()).toEqual(['B · 镜头 1', 'A · 镜头 2'])

    await user.click(clip('A · 镜头 1'))
    expect(pressed()).toEqual(['A · 镜头 1'])
  })

  it('点行里的空白处取消全部选中；按 Esc 也全部取消', async () => {
    const user = await openThree()
    await user.click(clip('A · 镜头 1'))
    await user.keyboard('{Shift>}')
    await user.click(clip('B · 镜头 1'))
    await user.keyboard('{/Shift}')
    await user.click(row())
    expect(pressed()).toEqual([])

    await user.click(clip('B · 镜头 1'))
    await user.keyboard('{Shift>}')
    await user.click(clip('A · 镜头 2'))
    await user.keyboard('{/Shift}{Escape}')
    expect(pressed()).toEqual([])
  })

  it('[ 选中播放头左边的片段、] 选中右边的片段，替换原有选中；正好从播放头开始或结束的只算一边', async () => {
    const user = await openThree()
    await act(() => new Promise((resolve) => setTimeout(resolve, 500)))
    await user.click(clip('A · 镜头 2'))
    // 点选把播放头挪进了 A 镜头 2，先放回 0 秒，再挪到 2 秒：A 镜头 1 正好在这里结束，B 镜头 1 正好从这里开始
    progress().focus()
    await user.keyboard('{Home}')
    editorRoot().focus()
    await user.keyboard('{Shift>}{ArrowRight}{ArrowRight}{/Shift}')
    expect(within(transport()).getByText('00:02.00')).toBeVisible()

    await user.keyboard('[[')
    expect(pressed()).toEqual(['A · 镜头 1'])
    await user.keyboard(']')
    expect(pressed()).toEqual(['B · 镜头 1', 'A · 镜头 2'])
  })

  it('选两个片段按 Delete 一起删掉，开着波纹编辑剩下的往前补；撤销一步两个都回来', async () => {
    const user = await openThree()
    await user.click(clip('A · 镜头 1'))
    await user.keyboard('{Shift>}')
    await user.click(clip('A · 镜头 2'))
    await user.keyboard('{/Shift}{Delete}')
    await waitSaved(() => expect(savedClips()).toHaveLength(1))
    expect(savedClips()[0]).toContain('data-label="B · 镜头 1"')
    expect(savedClips()[0]).toContain('data-start="0" data-duration="1.5"')
    expect(within(row()).queryAllByRole('slider', { name: /^裁剪/ })).toHaveLength(0)

    await user.keyboard('{Meta>}z{/Meta}')
    await waitSaved(() => expect(savedClips()).toHaveLength(3))
    expect(savedClips().map((saved) => /data-start="([\d.]+)"/.exec(saved)?.[1])).toEqual([
      '0',
      '2',
      '3.5',
    ])
    // 删掉的片段撤销回来以后不再是选中的
    expect(pressed()).toEqual([])
  })

  it('选中相邻的两个片段，在一个的结尾把手上按方向键：两个一起裁，往外拉按被挡住的那个收住', async () => {
    const user = await openThree()
    await user.click(clip('B · 镜头 1'))
    await user.keyboard('{Shift>}')
    await user.click(clip('A · 镜头 2'))
    await user.keyboard('{/Shift}')
    const end = within(row()).getAllByRole('slider', { name: '裁剪结尾' }).at(-1)
    if (end === undefined) throw new Error('没有结尾把手')
    end.focus()
    await user.keyboard('{ArrowLeft}')
    await waitSaved(() => {
      expect(savedClips()[1]).toContain('data-start="2" data-duration="1.4"')
      expect(savedClips()[2]).toContain('data-start="3.5" data-duration="1.4"')
    })
    // B · 镜头 1 再拉长 0.1 秒就碰到 A · 镜头 2：一起裁时把手最多到 5 秒（A · 镜头 2 自己能到 7.5 秒）
    await waitFor(() => expect(end).toHaveAttribute('aria-valuemax', '5'))
    await user.keyboard('{Shift>}{ArrowRight}{/Shift}')
    await waitSaved(() => {
      expect(savedClips()[1]).toContain('data-start="2" data-duration="1.5"')
      expect(savedClips()[2]).toContain('data-start="3.5" data-duration="1.5"')
    })
  })

  it('工具条：选择、切开是一条分段，当前工具按下；旁边的菜单有三条命令，点「选中播放头右边的片段」选中；没选中时「缩放到选中的片段」置灰并说明原因', async () => {
    const user = await openThree()
    const zoomTo = within(toolbar()).getByRole('button', { name: '缩放到选中的片段' })
    expect(zoomTo).toHaveAttribute('aria-disabled', 'true')
    await user.click(zoomTo)
    expect(
      (await screen.findAllByText('尚未选中片段，无法缩放；请先选中一个片段')).length,
    ).toBeGreaterThan(0)

    const tools = within(within(toolbar()).getByRole('radiogroup', { name: '编辑工具' }))
    expect(
      tools
        .getAllByRole('radio')
        .map((radio) => [
          radio.getAttribute('aria-label'),
          radio.getAttribute('aria-checked'),
          radio.getAttribute('aria-keyshortcuts'),
        ]),
    ).toEqual([
      ['选择工具', 'true', 'V'],
      ['切开工具', 'false', 'B'],
    ])

    await user.click(within(toolbar()).getByRole('button', { name: '更多剪辑命令' }))
    const menu = await screen.findByRole('menu', { name: '更多剪辑命令' })
    expect(menu).toHaveAttribute('data-side', 'top')
    expect(within(menu).getByRole('menuitem', { name: /^选中播放头左边的片段/ })).toHaveTextContent(
      '[',
    )
    const right = within(menu).getByRole('menuitem', { name: /^选中播放头右边的片段/ })
    expect(right).toHaveTextContent(']')
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map((item) => item.textContent),
    ).toEqual(['在播放头处切开S', '选中播放头左边的片段[', '选中播放头右边的片段]'])

    await user.click(right)
    expect(screen.queryByRole('menu')).toBeNull()
    expect(pressed()).toEqual(['A · 镜头 1', 'B · 镜头 1', 'A · 镜头 2'])
    expect(zoomTo).not.toHaveAttribute('aria-disabled')
  })

  it('工具条的「删除」：没选中时置灰并说明原因，点了什么都不删；选中几个片段后点它一起删掉，和按 Delete 一样', async () => {
    const user = await openThree()
    const remove = within(toolbar()).getByRole('button', { name: '删除' })
    expect(remove).toHaveAttribute('aria-disabled', 'true')
    expect(remove).toHaveAttribute('aria-keyshortcuts', 'Delete')
    await user.click(remove)
    expect(
      (await screen.findAllByText('尚未选中片段，无法删除；请先选中片段')).length,
    ).toBeGreaterThan(0)
    expect(within(row()).getAllByRole('button', { name: /^选中：/ })).toHaveLength(3)

    await user.click(clip('A · 镜头 1'))
    await user.keyboard('{Shift>}')
    await user.click(clip('B · 镜头 1'))
    await user.keyboard('{/Shift}')
    expect(remove).not.toHaveAttribute('aria-disabled')
    await user.click(remove)
    // 开着波纹编辑：剩下的片段往前补到开头
    await waitSaved(() => expect(savedClips()).toEqual([expect.stringContaining('data-start="0"')]))
    expect(within(row()).getAllByRole('button', { name: /^选中：/ })).toHaveLength(1)
    expect(remove).toHaveAttribute('aria-disabled', 'true')
  })

  it('工具条上没有缩略图开关', async () => {
    await openThree()
    expect(within(toolbar()).queryByRole('button', { name: /缩略图/ })).toBeNull()
  })

  it('开着菜单又有选中的片段：第一下 Esc 只关菜单、选中不变，第二下才取消选中，编辑器一直开着', async () => {
    const user = await openThree()
    await user.click(clip('A · 镜头 1'))
    await user.click(within(toolbar()).getByRole('button', { name: '更多剪辑命令' }))
    await screen.findByRole('menu', { name: '更多剪辑命令' })

    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
    expect(pressed()).toEqual(['A · 镜头 1'])

    await user.keyboard('{Escape}')
    expect(pressed()).toEqual([])
  })
})

describe('final-cut 编辑器 · 片段右键菜单', () => {
  const user = () => userEvent.setup()
  const openWith = async (clips: Parameters<typeof mainFile>[0], extra = '') => {
    putMockProjectMain(CONVERSATION, mainFile(clips, { width: 720, height: 1280 }, extra))
    await openEditor()
  }
  /** 时间线上名字是 `label` 的片段。 */
  const clipOf = (label: string) => screen.getByRole('group', { name: new RegExp(`^${label}，`) })
  const pressedOf = (label: string) =>
    within(clipOf(label))
      .getByRole('button', { name: /^选中：/ })
      .getAttribute('aria-pressed')
  /** 用鼠标在片段上点右键，等它的菜单出来。 */
  const openMenu = async (label: string) => {
    // 先按下右键：菜单按鼠标打开，不把焦点放到第一项上
    fireEvent.pointerDown(clipOf(label), { button: 2, pointerType: 'mouse' })
    fireEvent.contextMenu(clipOf(label))
    return screen.findByRole('menu', { name: label })
  }
  const itemsOf = (menu: HTMLElement) =>
    within(menu)
      .getAllByRole('menuitem')
      .map((item) => item.textContent)
  const choose = async (label: string, item: string) => {
    const menu = await openMenu(label)
    await user().click(within(menu).getByRole('menuitem', { name: new RegExp(`^${item}`) }))
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
  }
  const closeMenu = async () => {
    await user().keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
  }
  const inspector = () => screen.getByRole('tabpanel', { name: '属性' })
  const undoButton = () => within(toolbar()).getByRole('button', { name: '撤销' })
  const savedTag = (id: string) =>
    new RegExp(`<[a-z]+ [^>]*\\bid="${id}"[^>]*>`).exec(savedFilm())?.[0] ?? ''

  it('各种片段的菜单项：最上面是「在播放头处切开」，视频、音频片段能静音，画面区的片段能隐藏，最后是分隔线和「删除片段」；文字随状态变', async () => {
    await openWith(
      [
        video({ src: URL_A, duration: 2_000 }),
        video({ id: 'clip-2', label: '已关', src: URL_B, start: 2_000, muted: true, hidden: true }),
        host({ start: 0, track: 1 }),
        audio({ duration: 4_000 }),
        audio({ id: 'music-2', label: '已静音', start: 4_000, hidden: true }),
      ],
      '<p id="note" data-start="0" data-duration="2" data-track-index="2">手写文字</p>',
    )
    const detach = '分离音频至独立音轨⇧⌘B'
    const expected: Record<string, string[]> = {
      'A · 镜头 1': [detach, '静音此片段', '隐藏片段画面', '删除片段Delete'],
      已关: [detach, '取消静音', '恢复显示画面', '删除片段Delete'],
      测试可填项: ['隐藏片段画面', '删除片段Delete'],
      手写文字: ['隐藏片段画面', '删除片段Delete'],
      配乐: ['静音此片段', '删除片段Delete'],
      已静音: ['取消静音', '删除片段Delete'],
    }
    for (const [label, items] of Object.entries(expected)) {
      const menu = await openMenu(label)
      expect(itemsOf(menu)).toEqual(['在播放头处切开S', ...items])
      // 「在播放头处切开」后面和「删除片段」前面各有一条分隔线，视频片段的「分离音频」自成一组
      const separators = within(menu).getAllByRole('separator')
      expect(separators).toHaveLength(items[0] === detach ? 3 : 2)
      expect(separators[0]?.previousElementSibling).toHaveTextContent(/^在播放头处切开/)
      expect(separators.at(-1)?.nextElementSibling).toHaveTextContent(/^删除片段/)
      // 切开另有用例；关着原声的视频片段不能分离音频，别的项都能选
      for (const item of within(menu).getAllByRole('menuitem').slice(1))
        if (label === '已关' && item.textContent === detach)
          expect(item).toHaveAttribute('aria-disabled', 'true')
        else expect(item).not.toHaveAttribute('aria-disabled')
      await closeMenu()
    }
  })

  it('视频片段的素材没有声音：「取消静音」置灰，悬停说明原因，选它什么都不改、菜单不关；读不出有没有声音时照常能选', async () => {
    await openWith([
      video({ src: URL_SILENT, label: '无声', muted: true }),
      video({ id: 'clip-2', src: URL_UNREADABLE, label: '读不出', start: 2_000, muted: true }),
    ])
    const menu = await openMenu('无声')
    const unmute = () => within(menu).getByRole('menuitem', { name: '取消静音' })
    await waitFor(() => expect(unmute()).toHaveAttribute('aria-disabled', 'true'))
    await user().hover(unmute())
    expect(await screen.findByRole('tooltip')).toHaveTextContent('该素材没有声音，无法打开原声')
    await user().click(unmute())
    expect(screen.getByRole('menu', { name: '无声' })).toBeVisible()
    await closeMenu()
    // 用键盘也能走到置灰的那一项（前两项是「在播放头处切开」「分离音频至独立音轨」），聚焦时说明原因
    await openMenu('无声')
    await user().keyboard('{End}{Home}{ArrowDown}{ArrowDown}')
    await waitFor(() => expect(screen.getByRole('menuitem', { name: '取消静音' })).toHaveFocus())
    expect(await screen.findByRole('tooltip')).toHaveTextContent('该素材没有声音，无法打开原声')
    // 第一下 Esc 先收起说明，第二下关菜单
    await user().keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('tooltip')).toBeNull())
    expect(screen.getByRole('menu', { name: '无声' })).toBeVisible()
    await closeMenu()
    expect(undoButton()).toHaveAttribute('aria-disabled', 'true')

    await choose('读不出', '取消静音')
    await waitSaved(() => expect(savedTag('clip-2')).toContain('data-has-audio="true"'))
  })

  it('右键没选中的片段先只选中它、侧栏切到「属性」；多选时右键其中一个选中不变，静音、隐藏只改它，删除删掉全部选中的', async () => {
    await openWith([
      video({ label: 'A · 镜头 1', src: URL_A, duration: 2_000 }),
      video({ id: 'clip-2', label: 'B · 镜头 1', src: URL_B, start: 2_000, duration: 1_500 }),
      video({ id: 'clip-3', label: 'A · 镜头 2', src: URL_A, start: 3_500, duration: 1_500 }),
    ])
    // 菜单开着时页面别处对读屏藏起来，关了再看
    await openMenu('B · 镜头 1')
    await closeMenu()
    expect(pressedOf('B · 镜头 1')).toBe('true')
    expect(pressedOf('A · 镜头 1')).toBe('false')
    expect(within(inspector()).getByRole('heading', { name: 'B · 镜头 1' })).toBeVisible()

    const clicks = user()
    await clicks.keyboard('{Shift>}')
    await clicks.click(within(clipOf('A · 镜头 1')).getByRole('button', { name: /^选中：/ }))
    await clicks.keyboard('{/Shift}')
    await choose('B · 镜头 1', '隐藏片段画面')
    await waitSaved(() => expect(savedTag('clip-2')).toContain('data-hidden'))
    expect(savedTag('clip-1')).not.toContain('data-hidden')
    await choose('A · 镜头 1', '静音此片段')
    await waitSaved(() => expect(savedTag('clip-1')).toContain('muted="true"'))
    expect(savedTag('clip-2')).not.toContain('muted')
    expect(['A · 镜头 1', 'B · 镜头 1', 'A · 镜头 2'].map(pressedOf)).toEqual([
      'true',
      'true',
      'false',
    ])

    // 开着波纹编辑：剩下的那个补到开头
    await choose('A · 镜头 1', '删除片段')
    await waitSaved(() => expect(savedClips()).toHaveLength(1))
    expect(savedTag('clip-3')).toContain('data-start="0"')
  })

  it('视频片段菜单里的「静音此片段」写进文件的和关掉「属性」里的「保留原声」一样，各算一步撤销', async () => {
    await openWith([video({ src: URL_A, duration: 2_000 })])
    // 先用菜单做一次、撤销一步，再用「属性」做一次：两次存下来的一样，撤销一步就回到做之前
    const before = savedFilm()
    await choose('A · 镜头 1', '静音此片段')
    await waitSaved(() => expect(savedFilm()).not.toBe(before))
    const viaMenu = savedFilm()
    await user().click(undoButton())
    await waitSaved(() => expect(savedFilm()).not.toBe(viaMenu))
    expect(undoButton()).toHaveAttribute('aria-disabled', 'true')
    const undone = savedFilm()
    await user().click(within(inspector()).getByRole('switch', { name: '保留原声' }))
    await waitSaved(() => expect(savedFilm()).not.toBe(undone))
    expect(savedFilm()).toBe(viaMenu)
    await user().click(undoButton())
    await waitSaved(() => expect(savedFilm()).toBe(undone))
  })

  it('片段上右键只出片段的菜单，空档上右键只出空档的菜单；在打开的菜单上再点右键不换成空档的菜单', async () => {
    // 片段从 2 秒开始，开头是一段空档
    await openWith([video({ src: URL_A, start: 2_000, duration: 2_000 })])
    const row = screen.getByRole('group', { name: '画面 1' })
    fireEvent.contextMenu(row, { clientX: 0 })
    const gap = await screen.findByRole('menu', { name: '空档' })
    expect(itemsOf(gap)).toEqual(['合拢此空档', '合拢该行的所有空档'])
    await closeMenu()

    const menu = await openMenu('A · 镜头 1')
    expect(screen.getAllByRole('menu')).toEqual([menu])
    fireEvent.contextMenu(within(menu).getByRole('menuitem', { name: '静音此片段' }), {
      clientX: 0,
    })
    expect(screen.queryByRole('menu', { name: '空档' })).toBeNull()
    expect(screen.getAllByRole('menu')).toEqual([menu])
  })

  it('菜单开着时按 Esc 只关菜单、选中不变；菜单里按的键不当快捷键', async () => {
    await openWith([video({ src: URL_A, duration: 2_000 })])
    await openMenu('A · 镜头 1')
    await user().keyboard('{Delete}{Backspace}m')
    await closeMenu()
    expect(within(transport()).getByRole('button', { name: '静音' })).toBeVisible()
    expect(pressedOf('A · 镜头 1')).toBe('true')
    await act(() => new Promise((resolve) => setTimeout(resolve, 900)))
    expect(savedClips()).toHaveLength(1)
  })

  it('拖片段、框选进行中点右键：不出菜单，也不打断拖动', async () => {
    await openWith([video({ src: URL_A, start: 1_000, duration: 2_000 })])
    const body = within(clipOf('A · 镜头 1')).getByRole('button', { name: /^选中：/ })
    fireEvent.pointerDown(body, { button: 0, pointerId: 1, clientX: 10, clientY: 50 })
    fireEvent.pointerMove(body, { pointerId: 1, clientX: 200, clientY: 50 })
    fireEvent.contextMenu(clipOf('A · 镜头 1'))
    fireEvent.contextMenu(screen.getByRole('group', { name: '画面 1' }), { clientX: 0 })
    expect(screen.queryByRole('menu')).toBeNull()
    fireEvent.pointerUp(body, { pointerId: 1, clientX: 200, clientY: 50 })
    await waitSaved(() => expect(savedTag('clip-1')).not.toContain('data-start="1"'))

    const row = screen.getByRole('group', { name: '画面 1' })
    fireEvent.pointerDown(row, { button: 0, pointerId: 2, clientX: 0, clientY: 50 })
    fireEvent.pointerMove(row, { pointerId: 2, clientX: 300, clientY: 80 })
    expect(screen.getByTestId('marquee')).toBeInTheDocument()
    fireEvent.contextMenu(row, { clientX: 0 })
    fireEvent.contextMenu(clipOf('A · 镜头 1'))
    expect(screen.queryByRole('menu')).toBeNull()
    fireEvent.pointerUp(row, { pointerId: 2, clientX: 300, clientY: 80 })
    expect(screen.queryByTestId('marquee')).toBeNull()
  })
})

describe('final-cut 编辑器 · 分离音频', () => {
  const openWith = async (clips: Parameters<typeof mainFile>[0]) => {
    putMockProjectMain(CONVERSATION, mainFile(clips, { width: 720, height: 1280 }))
    await openEditor()
    return userEvent.setup()
  }
  const clipOf = (label: string) => screen.getByRole('group', { name: new RegExp(`^${label}，`) })
  const select = (user: ReturnType<typeof userEvent.setup>, label: string) =>
    user.click(within(clipOf(label)).getByRole('button', { name: /^选中：/ }))
  const inspector = () => screen.getByRole('tabpanel', { name: '属性' })
  const savedTags = () => savedFilm().match(/<(video|audio) [^>]*>/g) ?? []
  const pair = (offset = 0) => [
    audio({
      id: 'voice',
      label: 'A · 镜头 1 · 原声',
      src: URL_A,
      start: 1_000 + offset,
      duration: 2_000,
      link: offset === 0 ? 'lk-1' : null,
      syncOrigin: 'lk-1',
    }),
    video({
      src: URL_A,
      start: 1_000,
      duration: 2_000,
      muted: true,
      link: offset === 0 ? 'lk-1' : null,
      syncOrigin: 'lk-1',
    }),
  ]

  it('选中有声音的视频片段点「分离音频」：声音区最上面多一条「原声」行、选中原声，同步卡写口型同步、小标写联动；⇧⌘B 合并回视频', async () => {
    const user = await openWith([
      video({ src: URL_A, duration: 2_000 }),
      audio({ start: 0, duration: 4_000 }),
    ])
    const button = () => within(toolbar()).getByRole('button', { name: /^(分离音频|合并回视频)$/ })
    expect(button()).toHaveAccessibleName('分离音频')
    expect(button()).toHaveAttribute('aria-disabled', 'true')
    await select(user, 'A · 镜头 1')
    await waitFor(() => expect(button()).not.toHaveAttribute('aria-disabled'))
    // 原声还在视频片段身上：片段底部叠着原声波形
    expect(within(clipOf('A · 镜头 1')).getByTestId('timeline-wave')).toBeInTheDocument()
    await user.click(button())

    expect(screen.getByRole('group', { name: '原声' })).toBeVisible()
    expect(screen.getByRole('group', { name: '配乐' })).toBeVisible()
    // 分离出去以后波形画在原声片段上，视频片段上不再叠
    expect(within(clipOf('A · 镜头 1')).queryByTestId('timeline-wave')).toBeNull()
    expect(within(clipOf('A · 镜头 1 · 原声')).getByTestId('timeline-wave')).toBeInTheDocument()
    expect(clipOf('A · 镜头 1 · 原声')).toHaveAccessibleName(/，联动$/)
    expect(within(inspector()).getByRole('heading', { name: 'A · 镜头 1 · 原声' })).toBeVisible()
    expect(within(inspector()).getByTestId('sync-status')).toHaveTextContent('与画面口型同步')
    expect(within(inspector()).getByRole('switch', { name: '联动' })).toBeChecked()
    expect(button()).toHaveAccessibleName('合并回视频')
    await waitSaved(() => expect(savedTags()).toHaveLength(3))
    // 原声写在视频片段前面
    expect(savedTags()[0]).toMatch(/^<audio [^>]*data-sync-origin="lk-1"/)
    expect(savedTags()[1]).toMatch(/^<video [^>]*data-sync-origin="lk-1"/)

    editorRoot().focus()
    await user.keyboard('{Shift>}{Meta>}b{/Meta}{/Shift}')
    expect(screen.queryByRole('group', { name: '原声' })).toBeNull()
    expect(within(inspector()).getByRole('heading', { name: 'A · 镜头 1' })).toBeVisible()
    expect(within(clipOf('A · 镜头 1')).getByTestId('timeline-wave')).toBeInTheDocument()
    await waitSaved(() => expect(savedTags()).toHaveLength(2))
    expect(savedTags()[0]).toContain('data-has-audio="true"')
  })

  it('不能分离：素材没有声音、已关闭原声时按钮置灰并说明原因', async () => {
    const user = await openWith([video({ src: URL_A, duration: 2_000, muted: true })])
    await select(user, 'A · 镜头 1')
    const detach = within(inspector()).getByRole('button', { name: '分离音频' })
    expect(detach).toHaveAttribute('aria-disabled', 'true')
    await user.click(detach)
    expect(await screen.findByRole('tooltip')).toHaveTextContent(
      '已关闭原声，无法分离音频；请先打开原声',
    )
    expect(savedTags()).toHaveLength(1)
  })

  it('原声单独挪开了：时间线小标和同步卡写错开多少，视频片段那边合并置灰；「对齐画面」挪回去，联动仍关着', async () => {
    const user = await openWith(pair(400))
    expect(clipOf('A · 镜头 1 · 原声')).toHaveAccessibleName(/，错开 \+0\.40s$/)

    await select(user, 'A · 镜头 1')
    expect(within(inspector()).getByText('原声已分离至「原声」行')).toBeVisible()
    expect(within(inspector()).getByTestId('sync-status')).toHaveTextContent('错开 +0.40s')
    expect(within(inspector()).getByRole('switch', { name: '与分离原声联动' })).not.toBeChecked()
    expect(within(inspector()).queryByRole('switch', { name: '保留原声' })).toBeNull()
    const merge = within(inspector()).getByRole('button', { name: '合并' })
    expect(merge).toHaveAttribute('aria-disabled', 'true')
    await user.hover(merge)
    expect(await screen.findByRole('tooltip')).toHaveTextContent('原声和画面没对齐，请先对齐口型')

    await user.click(within(inspector()).getByRole('button', { name: '定位分离原声' }))
    expect(within(inspector()).getByTestId('sync-status')).toHaveTextContent('与画面错开 +0.40 秒')
    await user.click(within(inspector()).getByRole('button', { name: '对齐画面' }))
    expect(within(inspector()).getByTestId('sync-status')).toHaveTextContent('与画面口型同步')
    expect(clipOf('A · 镜头 1 · 原声')).toHaveAccessibleName(/秒$/)
    await waitSaved(() => expect(savedTags()[0]).toContain('data-start="1"'))
    expect(savedTags()[0]).not.toContain('data-link')
  })

  it('联动开着：改原声的倍速两段一起改；删掉其中一段时两段都删', async () => {
    const user = await openWith(pair())
    await select(user, 'A · 镜头 1 · 原声')
    await user.click(within(inspector()).getByRole('button', { name: /^倍速 1x，/ }))
    await user.keyboard('2{Enter}')
    await waitSaved(() =>
      expect(savedTags().map((tag) => tag.includes('data-playback-rate="2"'))).toEqual([
        true,
        true,
      ]),
    )
    await select(user, 'A · 镜头 1')
    await user.keyboard('{Delete}')
    await waitSaved(() => expect(savedTags()).toHaveLength(0))
  })

  it('一对里的片段的右键菜单：选中另一段、联动开关、合并回视频；视频片段没有静音', async () => {
    await openWith(pair())
    fireEvent.pointerDown(clipOf('A · 镜头 1'), { button: 2, pointerType: 'mouse' })
    fireEvent.contextMenu(clipOf('A · 镜头 1'))
    const menu = await screen.findByRole('menu', { name: 'A · 镜头 1' })
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map((item) => item.textContent),
    ).toEqual([
      '在播放头处切开S',
      '选中分离的原声片段',
      '解除与画面的联动',
      '合并回视频⇧⌘B',
      '隐藏片段画面',
      '删除片段Delete',
    ])
    await userEvent.setup().click(within(menu).getByRole('menuitem', { name: '解除与画面的联动' }))
    await waitSaved(() => expect(savedTags().join('')).not.toContain('data-link'))
  })
})
