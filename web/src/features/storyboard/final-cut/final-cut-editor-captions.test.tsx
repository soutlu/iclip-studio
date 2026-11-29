import { openComposition } from '@hyperframes/sdk'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { putMockProjectMain } from '@/testing/mocks/whole-film'
import { mockWorkspaceFile, putMockWorkspaceFile } from '@/testing/mocks/workspace'
import { audio, caption, fixtureCatalog, host, mainFile, video } from '@/testing/final-cut'
import {
  CONVERSATION,
  URL_A,
  editorRoot,
  openEditor,
  previewPlayer,
  previewSettled,
  progress,
  savedClips,
  savedFilm,
  savedSceneEntries as savedLines,
  savedSceneStyles as savedStyles,
  setUpEditorCase,
  tearDownEditorCase,
  toolbar,
  twoVideos,
  waitSaved,
} from '@/testing/final-cut-editor'
import {
  CAPTIONS_PATH,
  CAPTIONS_PROBLEM_TEXT,
  captionFontSize,
  captionsHostElement,
  captionsScene,
  captionStyleOf,
  captionStyleRule,
  captionStyles,
  captionVariable,
  NO_CAPTION_STYLE,
  withCaptionStyleRule,
  type CaptionStyle,
} from './composition/captions'

vi.mock('mediabunny', async () => (await import('@/testing/final-cut-media')).mediabunnyMock())

// 一条用例要开整个编辑器、走完一串操作，上限放宽到 15 秒
vi.setConfig({ testTimeout: 15_000 })

beforeEach(setUpEditorCase)
afterEach(tearDownEditorCase)

describe('final-cut 编辑器 · 字幕页签', () => {
  const side = () =>
    screen.getByRole('complementary', { name: '镜头、元素、模板、配乐、字幕和属性' })
  const openCaptions = (user: ReturnType<typeof userEvent.setup>) =>
    user.click(within(side()).getByRole('tab', { name: /^字幕/ }))
  const panel = () => screen.getByRole('tabpanel', { name: /^字幕/ })
  const addButton = () => within(panel()).getByRole('button', { name: '在播放头处添加字幕' })
  const savedScene = () =>
    mockWorkspaceFile(CONVERSATION, `final-cut/${CAPTIONS_PATH}`)?.content ?? ''
  /** 存下来的主文件根上声明的变量的默认值。 */
  const savedTexts = () =>
    (
      JSON.parse(
        new DOMParser()
          .parseFromString(savedFilm(), 'text/html')
          .documentElement.getAttribute('data-composition-variables') ?? '[]',
      ) as { default: unknown }[]
    ).map((declaration) => declaration.default)

  it('加一句：列表里出现、焦点进文字框；同一处再加置灰；改字存进主文件的变量和字幕文件；删掉回到空的', async () => {
    const user = userEvent.setup()
    putMockProjectMain(CONVERSATION, twoVideos())
    await openEditor()
    await openCaptions(user)
    expect(within(panel()).getByText(/暂无字幕/)).toBeVisible()

    await user.click(addButton())
    const field = await within(panel()).findByRole('textbox', {
      name: '字幕文字 00:00.00 – 00:02.00',
    })
    expect(field).toHaveValue('新字幕')
    expect(field).toHaveFocus()
    expect(within(panel()).getByRole('listitem')).toHaveAttribute('aria-current', 'true')
    expect(addButton()).toHaveAttribute('aria-disabled', 'true')
    await user.click(addButton())
    expect(await screen.findByRole('tooltip')).not.toBeEmptyDOMElement()

    // 回车是换行；写进去以后焦点还在框里
    await user.clear(field)
    await user.type(field, '第一句{Enter}第二行')
    await waitSaved(() => expect(savedTexts()).toEqual(['第一句\n第二行']))
    await waitSaved(() => expect(savedScene()).toContain('>第一句<br>第二行</div>'))
    expect(field).toHaveFocus()

    await user.click(
      within(panel()).getByRole('button', { name: '删除 00:00.00 – 00:02.00 的字幕' }),
    )
    expect(within(panel()).getByText(/暂无字幕/)).toBeVisible()
    await waitSaved(() => expect(savedTexts()).toEqual([]))
    expect(savedScene()).not.toContain('class="clip caption"')
  })

  it('字幕写法不对（宿主带了取值）：导出置灰写原因，字幕页签里也显示这句', async () => {
    const user = userEvent.setup()
    const canvas = { width: 720, height: 1280 }
    const host = captionsHostElement(canvas, 2_000).replace(
      'data-no-timeline',
      'data-no-timeline data-variable-values="{}"',
    )
    putMockProjectMain(
      CONVERSATION,
      mainFile([video({ src: URL_A })], canvas).replace(
        '</div>\n</body>',
        `${host}\n</div>\n</body>`,
      ),
    )
    putMockWorkspaceFile(
      CONVERSATION,
      `final-cut/${CAPTIONS_PATH}`,
      captionsScene(canvas, fixtureCatalog),
    )
    await openEditor()
    const exportButton = screen.getByRole('button', { name: '导出' })
    expect(exportButton).toHaveAttribute('aria-disabled', 'true')
    await user.click(exportButton)
    expect((await screen.findAllByText(CAPTIONS_PROBLEM_TEXT)).length).toBeGreaterThan(0)
    await openCaptions(user)
    expect(within(panel()).getByRole('alert')).toHaveTextContent(CAPTIONS_PROBLEM_TEXT)
  })
})

describe('final-cut 编辑器 · 时间线上的字幕', () => {
  const CANVAS = { width: 720, height: 1280 }
  const SCENE = `final-cut/${CAPTIONS_PATH}`
  // 画面 1：视频 0–2 秒；字幕：0–1、1.5–2.5、3–4 秒三句；配乐 0–4 秒
  const lines = [
    caption({ id: 'cap-a1', variable: 'cap_a1', start: 0, duration: 1_000, text: '第一句' }),
    caption({ id: 'cap-b2', variable: 'cap_b2', start: 1_500, duration: 1_000, text: '第二句' }),
    caption({ id: 'cap-c3', variable: 'cap_c3', start: 3_000, duration: 1_000, text: '第三句' }),
  ]
  const others = [video({ src: URL_A, duration: 2_000 }), audio({ duration: 4_000 })]

  /**
   * 工作区里放一份带字幕的工程（照编辑器用 SDK 写的样子），打开编辑器；`scene` 是字幕场景，不给时按 `captions` 写。
   */
  const open = async (
    captions = lines,
    scene = captionsScene(CANVAS, fixtureCatalog, captions),
  ) => {
    const main = await openComposition(mainFile(others, CANVAS))
    main.addElement('film', 99, captionsHostElement(CANVAS, 4_000))
    for (const each of captions) main.declareVariable(captionVariable(each))
    putMockWorkspaceFile(CONVERSATION, SCENE, scene)
    putMockProjectMain(CONVERSATION, main.serialize())
    const user = userEvent.setup()
    await openEditor()
    return user
  }

  const captionRow = () => screen.getByRole('group', { name: '字幕' })
  const clipOf = (text: string) => screen.getByRole('group', { name: new RegExp(`^${text}，`) })
  const bodyOf = (text: string) =>
    within(clipOf(text)).getByRole('button', { name: new RegExp(`^选中：${text}，`) })
  /** 存下来的主文件里字幕宿主带没带隐藏标记。 */
  const hostHidden = () =>
    new DOMParser()
      .parseFromString(savedFilm(), 'text/html')
      .getElementById('captions')
      ?.hasAttribute('data-hidden')
  const undoButton = () => within(toolbar()).getByRole('button', { name: '撤销' })
  /**
   * 拖片段：测试里时间线按一秒 100 像素排、没有排版（片段的左边都量成 0），拖 `dx` 像素就是想挪到
   * 第 `dx` × 10 毫秒。
   */
  const drag = (target: HTMLElement, dx: number) => {
    fireEvent.pointerDown(target, { button: 0, pointerId: 1, clientX: 10, clientY: 50 })
    fireEvent.pointerMove(target, { pointerId: 1, clientX: 10 + dx, clientY: 50 })
    fireEvent.pointerUp(target, { pointerId: 1, clientX: 10 + dx, clientY: 50 })
  }

  it('「字幕」一行在画面区和声音区之间，行头是字幕图标（名字在无障碍名称里）和眼睛；每句是一个片段，写着这句的字', async () => {
    await open()
    const rows = screen
      .getAllByRole('group')
      .map((group) => group.getAttribute('aria-label'))
      .filter((name) => name === '画面 1' || name === '字幕' || name === '配乐')
    expect(rows).toEqual(['画面 1', '字幕', '配乐'])
    expect(
      within(captionRow())
        .getAllByRole('group')
        .map((clip) => clip.getAttribute('aria-label')),
    ).toEqual(['第一句，1.0 秒', '第二句，1.0 秒', '第三句，1.0 秒'])
    expect(within(clipOf('第二句')).getByText('第二句')).toBeVisible()
    const head = screen.getByRole('button', { name: '隐藏字幕' }).parentElement
    if (head === null) throw new Error('开关不在行头里')
    expect(within(head).getByRole('img', { name: '字幕' })).toBeVisible()
  })

  it('拖着挪一句：碰到后一句就停；把手上按方向键裁结尾，不压到后一句；都写进字幕场景，各一步撤销', async () => {
    const user = await open()
    // 想挪到 0.8 秒：会压到 1.5 秒开始的第二句，停在 0.5 秒
    drag(bodyOf('第一句'), 80)
    await waitSaved(() => expect(savedLines()[0]).toEqual(['cap-a1', 0.5, 1]))
    expect(savedLines().slice(1)).toEqual([
      ['cap-b2', 1.5, 1],
      ['cap-c3', 3, 1],
    ])

    await user.click(bodyOf('第二句'))
    const end = within(clipOf('第二句')).getByRole('slider', { name: '裁剪结尾' })
    end.focus()
    await user.keyboard('{ArrowLeft}')
    await waitSaved(() => expect(savedLines()[1]).toEqual(['cap-b2', 1.5, 0.9]))
    await user.keyboard('{Shift>}{ArrowRight}{ArrowRight}{/Shift}')
    await waitSaved(() => expect(savedLines()[1]).toEqual(['cap-b2', 1.5, 1.5]))

    await user.click(undoButton())
    await waitSaved(() => expect(savedLines()[1]).toEqual(['cap-b2', 1.5, 0.9]))
    await user.click(undoButton())
    await user.click(undoButton())
    await waitSaved(() => expect(savedLines()[0]).toEqual(['cap-a1', 0, 1]))
    expect(undoButton()).toHaveAttribute('aria-disabled', 'true')
  })

  it('删一句：选中按 Delete，或者右键选「删除字幕」（菜单里只有这一项）；开着波纹编辑别的片段也不动', async () => {
    const user = await open()
    await user.click(bodyOf('第一句'))
    await user.keyboard('{Delete}')
    await waitSaved(() => expect(savedLines().map(([id]) => id)).toEqual(['cap-b2', 'cap-c3']))
    expect(savedClips()[0]).toContain('data-start="0" data-duration="2"')

    fireEvent.pointerDown(clipOf('第二句'), { button: 2, pointerType: 'mouse' })
    fireEvent.contextMenu(clipOf('第二句'))
    const menu = await screen.findByRole('menu', { name: '第二句' })
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map((item) => item.textContent),
    ).toEqual(['删除字幕Delete'])
    await user.click(within(menu).getByRole('menuitem', { name: /^删除字幕/ }))
    await waitSaved(() => expect(savedLines().map(([id]) => id)).toEqual(['cap-c3']))
  })

  it('和视频片段一起多选：一起挪同样的时间，一起删；删除一步撤销两个都回来', async () => {
    const user = await open()
    await user.click(within(screen.getByRole('group', { name: '画面 1' })).getByRole('button'))
    await user.keyboard('{Shift>}')
    await user.click(bodyOf('第三句'))
    await user.keyboard('{/Shift}')
    drag(bodyOf('第三句'), 350)
    await waitSaved(() => expect(savedLines()[2]).toEqual(['cap-c3', 3.5, 1]))
    await waitSaved(() => expect(savedClips()[0]).toContain('data-start="0.5"'))

    await user.keyboard('{Delete}')
    await waitSaved(() => expect(savedClips()).toHaveLength(0))
    expect(savedLines().map(([id]) => id)).toEqual(['cap-a1', 'cap-b2'])
    await user.click(undoButton())
    await waitSaved(() => expect(savedClips()).toHaveLength(1))
    expect(savedLines().map(([id]) => id)).toEqual(['cap-a1', 'cap-b2', 'cap-c3'])
  })

  it('点行头的眼睛：隐藏标记写在字幕宿主上，每句都标成已隐藏；再点显示回来', async () => {
    const user = await open()
    await user.click(screen.getByRole('button', { name: '隐藏字幕' }))
    await waitSaved(() => expect(hostHidden()).toBe(true))
    expect(
      within(captionRow())
        .getAllByRole('group')
        .map((clip) => clip.getAttribute('aria-label')),
    ).toEqual(['第一句，1.0 秒，已隐藏', '第二句，1.0 秒，已隐藏', '第三句，1.0 秒，已隐藏'])
    expect(mockWorkspaceFile(CONVERSATION, SCENE)?.content).not.toContain('data-hidden')

    await user.click(screen.getByRole('button', { name: '显示字幕' }))
    await waitSaved(() => expect(hostHidden()).toBe(false))
    expect(screen.getByRole('button', { name: '隐藏字幕' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('切开工具点在字幕上什么都不做；按着 Shift 点只切开那个时间上的视频片段，字幕不切', async () => {
    const user = await open()
    editorRoot().focus()
    await user.keyboard('b')
    const razorAt = (x: number, shiftKey = false) =>
      fireEvent.pointerDown(captionRow(), {
        button: 0,
        pointerId: 1,
        pointerType: 'mouse',
        clientX: x,
        clientY: 10,
        shiftKey,
      })
    razorAt(50)
    await act(() => new Promise((resolve) => setTimeout(resolve, 900)))
    expect(undoButton()).toHaveAttribute('aria-disabled', 'true')
    razorAt(50, true)
    await waitSaved(() => expect(savedClips()).toHaveLength(2))
    expect(savedLines()).toEqual([
      ['cap-a1', 0, 1],
      ['cap-b2', 1.5, 1],
      ['cap-c3', 3, 1],
    ])
  })

  it('选中一句时的「属性」：标题行是「字幕」、起止时间和删除，没有隐藏；改字停下才写进去、改时长按「+」，各一步撤销', async () => {
    const user = await open()
    await user.click(bodyOf('第一句'))
    const inspector = screen.getByRole('tabpanel', { name: '属性' })
    expect(within(inspector).getByRole('heading', { name: '字幕' })).toBeVisible()
    expect(within(inspector).getByText('0.00 – 1.00s')).toBeVisible()
    expect(within(inspector).getByRole('button', { name: '删除' })).toBeVisible()
    expect(within(inspector).queryByRole('button', { name: '隐藏' })).toBeNull()

    const field = within(inspector).getByRole('textbox', { name: '内容' })
    expect(field).toHaveValue('第一句')
    await user.clear(field)
    await user.type(field, '改过的{Enter}两行')
    await waitSaved(() =>
      expect(mockWorkspaceFile(CONVERSATION, SCENE)?.content).toContain('>改过的<br>两行</div>'),
    )
    // 名字里的换行合成一个空格；文字框里照旧是换行
    expect(clipOf('改过的 两行')).toBeVisible()
    expect(field).toHaveValue('改过的\n两行')
    await user.click(undoButton())
    await waitSaved(() =>
      expect(mockWorkspaceFile(CONVERSATION, SCENE)?.content).toContain('>第一句</div>'),
    )
    expect(undoButton()).toHaveAttribute('aria-disabled', 'true')

    // 第二句从 1.5 秒开始：结尾最多拉到那里
    await user.click(within(inspector).getByRole('button', { name: '延长 0.5 秒' }))
    await waitSaved(() => expect(savedLines()[0]).toEqual(['cap-a1', 0, 1.5]))
    expect(within(inspector).getByRole('button', { name: '延长 0.5 秒' })).toBeDisabled()
    await user.click(undoButton())
    await waitSaved(() => expect(savedLines()[0]).toEqual(['cap-a1', 0, 1]))
    expect(undoButton()).toHaveAttribute('aria-disabled', 'true')
  })

  /** 存下来的字幕场景。 */
  const savedScene = () => mockWorkspaceFile(CONVERSATION, SCENE)?.content ?? ''
  /** 一份字幕场景：`lines` 三句，`own` 里的句子写上单独设置的样式，`track` 是字幕样式。 */
  const styledScene = async (
    own: Readonly<Record<string, Partial<CaptionStyle>>> = {},
    track: Partial<CaptionStyle> = {},
  ) => {
    const scene = await openComposition(captionsScene(CANVAS, fixtureCatalog, lines))
    for (const [id, style] of Object.entries(own))
      scene.setStyle(id, captionStyles(style, fixtureCatalog, CANVAS))
    return withCaptionStyleRule(
      scene.serialize(),
      captionStyleRule(NO_CAPTION_STYLE, track, fixtureCatalog, CANVAS),
    )
  }
  const OWN_GREEN = `color: #00ff00`
  const PLAYFAIR_LINK = '<link rel="stylesheet" href="vendor/fonts/families/playfair-display.css">'

  it('「单独设置」关着改字体、改颜色：写进字幕场景的字幕样式规则，各句不写行内样式，单独设置过的那句不变，主文件链上字体；各一步撤销', async () => {
    const user = await open(lines, await styledScene({ 'cap-c3': { color: '#00ff00' } }))
    await user.click(bodyOf('第二句'))
    const inspector = within(screen.getByRole('tabpanel', { name: '属性' }))
    expect(inspector.getByRole('heading', { level: 4, name: '字幕样式' })).toBeVisible()
    expect(inspector.getByRole('switch', { name: '单独设置' })).not.toBeChecked()

    // 没设过：字体「默认」、颜色是默认的白色
    await user.click(inspector.getByRole('button', { name: '字体：默认' }))
    expect(screen.getAllByRole('menuitemradio').map((item) => item.textContent)).toEqual([
      '默认',
      'Playfair Display',
    ])
    await user.click(screen.getByRole('menuitemradio', { name: 'Playfair Display' }))
    await waitSaved(() =>
      expect(captionStyleOf(savedScene())).toEqual({
        ...NO_CAPTION_STYLE,
        font: 'Playfair Display',
      }),
    )
    expect(savedStyles()).toEqual({ 'cap-a1': null, 'cap-b2': null, 'cap-c3': OWN_GREEN })
    expect(savedFilm()).toContain(PLAYFAIR_LINK)
    expect(inspector.getByRole('button', { name: '字体：Playfair Display' })).toBeVisible()

    const hex = inspector.getByRole('textbox', { name: '颜色' })
    expect(hex).toHaveValue('#ffffff')
    await user.clear(hex)
    await user.type(hex, '#ff3366')
    await waitSaved(() =>
      expect(captionStyleOf(savedScene())).toEqual({
        ...NO_CAPTION_STYLE,
        font: 'Playfair Display',
        color: '#ff3366',
      }),
    )
    expect(savedStyles()).toEqual({ 'cap-a1': null, 'cap-b2': null, 'cap-c3': OWN_GREEN })

    // 选中单独设置过的那句：开关开着，三行是它自己的值
    await user.click(bodyOf('第三句'))
    expect(inspector.getByRole('switch', { name: '单独设置' })).toBeChecked()
    expect(inspector.getByRole('textbox', { name: '颜色' })).toHaveValue('#00ff00')

    await user.click(undoButton())
    await waitSaved(() => expect(captionStyleOf(savedScene()).color).toBeNull())
    await user.click(undoButton())
    await waitSaved(() => expect(captionStyleOf(savedScene())).toEqual(NO_CAPTION_STYLE))
    expect(savedFilm()).not.toContain(PLAYFAIR_LINK)
    expect(savedStyles()['cap-c3']).toBe(OWN_GREEN)
    expect(undoButton()).toHaveAttribute('aria-disabled', 'true')
  })

  it('打开「单独设置」：这句行内写上这一刻显示的字体、颜色、字号（字幕样式的、默认的），之后改颜色只改这句；关掉去掉这几样；各一步撤销', async () => {
    const user = await open(lines, await styledScene({}, { font: 'Playfair Display' }))
    await user.click(bodyOf('第二句'))
    const inspector = within(screen.getByRole('tabpanel', { name: '属性' }))
    const size = captionFontSize(CANVAS)
    const own = inspector.getByRole('switch', { name: '单独设置' })
    await user.click(own)
    await waitSaved(() =>
      expect(savedStyles()['cap-b2']).toMatch(
        new RegExp(
          `^font-family: 'Playfair Display', '${fixtureCatalog.cjk.family}', sans-serif; color: #ffffff; ` +
            `font-size: ${size}px; -webkit-text-stroke: \\d+px #000000; text-shadow: .+$`,
        ),
      ),
    )
    expect(own).toBeChecked()
    expect(savedStyles()['cap-a1']).toBeNull()

    const hex = inspector.getByRole('textbox', { name: '颜色' })
    await user.clear(hex)
    await user.type(hex, '#ff3366')
    await waitSaved(() => expect(savedStyles()['cap-b2']).toContain('color: #ff3366;'))
    expect(captionStyleOf(savedScene())).toEqual({ ...NO_CAPTION_STYLE, font: 'Playfair Display' })
    expect(savedStyles()['cap-a1']).toBeNull()

    await user.click(own)
    await waitSaved(() => expect(savedStyles()['cap-b2'] ?? '').toBe(''))
    expect(own).not.toBeChecked()
    expect(hex).toHaveValue('#ffffff')

    await user.click(undoButton())
    await waitSaved(() => expect(savedStyles()['cap-b2']).toContain('color: #ff3366;'))
    await user.click(undoButton())
    await waitSaved(() => expect(savedStyles()['cap-b2']).toContain('color: #ffffff;'))
    await user.click(undoButton())
    await waitSaved(() => expect(savedStyles()['cap-b2'] ?? '').toBe(''))
    expect(undoButton()).toHaveAttribute('aria-disabled', 'true')
  })

  it('字幕页签：开着「单独设置」的句子时间旁边有个小圆点，别的句没有', async () => {
    const user = await open(lines, await styledScene({ 'cap-c3': { fontSize: 50 } }))
    await user.click(
      within(
        screen.getByRole('complementary', { name: '镜头、元素、模板、配乐、字幕和属性' }),
      ).getByRole('tab', { name: /^字幕/ }),
    )
    const items = within(screen.getByRole('tabpanel', { name: /^字幕/ })).getAllByRole('listitem')
    expect(
      items.map((item) => within(item).queryByRole('img', { name: '已单独设置样式' }) !== null),
    ).toEqual([false, false, true])
  })

  /** 选中第二句，在「属性」的「字号」里输入 `typed` 回车。 */
  const typeFontSize = async (user: ReturnType<typeof userEvent.setup>, typed: string) => {
    await user.click(bodyOf('第二句'))
    const inspector = within(screen.getByRole('tabpanel', { name: '属性' }))
    const size = captionFontSize(CANVAS)
    expect(inspector.getByRole('slider', { name: '字号' })).toHaveAttribute(
      'aria-valuetext',
      `${size} px`,
    )
    await user.click(inspector.getByRole('button', { name: `字号 ${size} px，点击可直接输入` }))
    await user.keyboard(`${typed}{Enter}`)
    return inspector
  }

  it('「单独设置」关着改字号：字幕样式规则写上字号和跟着它的描边、投影，各句不写行内样式；一步撤销', async () => {
    const user = await open()
    const inspector = await typeFontSize(user, '60')
    await waitSaved(() => expect(captionStyleOf(savedScene()).fontSize).toBe(60))
    expect(savedScene()).toContain(
      '  font-size: 60px;\n  -webkit-text-stroke: 12px #000000;\n  text-shadow: 0 2px 5px rgba(0, 0, 0, 0.45);',
    )
    expect(savedStyles()).toEqual({ 'cap-a1': null, 'cap-b2': null, 'cap-c3': null })
    expect(inspector.getByRole('button', { name: '字号 60 px，点击可直接输入' })).toBeVisible()

    await user.click(undoButton())
    await waitSaved(() => expect(captionStyleOf(savedScene())).toEqual(NO_CAPTION_STYLE))
    expect(undoButton()).toHaveAttribute('aria-disabled', 'true')
  })

  it('双击字号的滑杆回到默认规则的字号：字幕样式规则去掉字号；输入超出范围时收进范围', async () => {
    const user = await open()
    const inspector = await typeFontSize(user, '500')
    const size = captionFontSize(CANVAS)
    await waitSaved(() => expect(captionStyleOf(savedScene()).fontSize).toBe(size * 2))

    const slider = inspector.getByRole('slider', { name: '字号' })
    fireEvent.doubleClick(
      slider.parentElement?.closest<HTMLElement>('[data-orientation]') ?? slider,
    )
    await waitSaved(() => expect(captionStyleOf(savedScene())).toEqual(NO_CAPTION_STYLE))
    expect(slider).toHaveAttribute('aria-valuetext', `${size} px`)
  })

  it('停在「字幕」页签时在时间线上选中片段（字幕、视频都一样）不切走，选中的字幕在列表里标成当前；在页签里点一句的时间：选中它、播放头到它的开始', async () => {
    const user = await open()
    const side = screen.getByRole('complementary', { name: '镜头、元素、模板、配乐、字幕和属性' })
    await user.click(within(side).getByRole('tab', { name: /^字幕/ }))
    const panel = () => screen.getByRole('tabpanel', { name: /^字幕/ })
    const current = () =>
      within(panel())
        .getAllByRole('listitem')
        .filter((item) => item.getAttribute('aria-current') === 'true')
        .map((item) => within(item).getByRole('textbox').getAttribute('aria-label'))

    await user.click(bodyOf('第二句'))
    expect(panel()).toBeVisible()
    expect(current()).toEqual(['字幕文字 00:01.50 – 00:02.50'])
    await user.click(within(screen.getByRole('group', { name: '画面 1' })).getByRole('button'))
    expect(panel()).toBeVisible()
    expect(current()).toEqual([])

    // 点一句的空白处只选中不跳播；点时间才跳播
    const beforeSeek = progress().getAttribute('aria-valuetext')
    expect(beforeSeek).not.toBe('00:03.00 / 00:04.00')
    await user.click(
      within(panel()).getByRole('button', { name: '选中 00:03.00 – 00:04.00 的字幕' }),
    )
    expect(bodyOf('第三句')).toHaveAttribute('aria-pressed', 'true')
    expect(current()).toEqual(['字幕文字 00:03.00 – 00:04.00'])
    expect(progress()).toHaveAttribute('aria-valuetext', beforeSeek)

    await user.click(within(panel()).getByRole('button', { name: '00:03.00 – 00:04.00' }))
    expect(progress()).toHaveAttribute('aria-valuetext', '00:03.00 / 00:04.00')
    expect(panel()).toBeVisible()
  })

  it('停在「字幕」页签时选中带文字的元素切到「画面文字」，手动切回「字幕」直到选中变化前都听用户的', async () => {
    const main = await openComposition(
      mainFile(
        [
          video({ src: URL_A, duration: 2_000 }),
          host({ id: 'title-1', start: 1_000, duration: 2_000 }),
        ],
        CANVAS,
      ),
    )
    main.addElement('film', 99, captionsHostElement(CANVAS, 4_000))
    for (const line of lines) main.declareVariable(captionVariable(line))
    putMockProjectMain(CONVERSATION, main.serialize())
    putMockWorkspaceFile(CONVERSATION, SCENE, captionsScene(CANVAS, fixtureCatalog, lines))
    const user = userEvent.setup()
    await openEditor()
    const side = screen.getByRole('complementary', { name: '镜头、元素、模板、配乐、字幕和属性' })
    await user.click(within(side).getByRole('tab', { name: /^字幕/ }))
    const viewOf = (name: RegExp) =>
      within(screen.getByRole('radiogroup', { name: '字幕或画面文字' })).getByRole('radio', {
        name,
      })
    expect(viewOf(/^字幕/)).toBeChecked()

    await user.click(screen.getByRole('button', { name: /^选中：测试可填项，/ }))
    expect(viewOf(/^画面文字/)).toBeChecked()
    await user.click(viewOf(/^字幕/))
    expect(viewOf(/^字幕/)).toBeChecked()
    await user.click(bodyOf('第一句'))
    await user.click(screen.getByRole('button', { name: /^选中：测试可填项，/ }))
    expect(viewOf(/^画面文字/)).toBeChecked()
  })

  it('点一句的时间：这句的开头不在帧边界上，预览也停在看得到这句的时刻', async () => {
    // 3.01 秒落在 30 帧每秒的第 90 帧（3.000 秒起）里，这句从第 91 帧才出现
    const late = caption({
      id: 'cap-c3',
      variable: 'cap_c3',
      start: 3_010,
      duration: 990,
      text: '第三句',
    })
    const user = await open([...lines.slice(0, 2), late])
    await user.click(
      within(
        screen.getByRole('complementary', { name: '镜头、元素、模板、配乐、字幕和属性' }),
      ).getByRole('tab', { name: /^字幕/ }),
    )
    await previewSettled()

    await user.click(
      within(screen.getByRole('tabpanel', { name: /^字幕/ })).getByRole('button', {
        name: '00:03.01 – 00:04.00',
      }),
    )
    await waitFor(() => {
      const at = previewPlayer().currentTime
      expect(at).toBeGreaterThanOrEqual(3.01)
      expect(at).toBeLessThan(4)
    })
  })

  it('停在别的页签时在时间线上选中字幕：照常切到「属性」', async () => {
    const user = await open()
    await user.click(bodyOf('第二句'))
    expect(screen.getByRole('tabpanel', { name: '属性' })).toBeVisible()
  })

  it('字幕那一行的空白处点右键什么都不出：合拢会把字幕从说话的时间上挪开', async () => {
    await open()
    // 1.2 秒处是第一句和第二句之间的空档（测试里一秒 100 像素）
    fireEvent.contextMenu(captionRow(), { clientX: 120 })
    await act(() => new Promise((resolve) => setTimeout(resolve, 100)))
    expect(screen.queryByRole('menu')).toBeNull()
  })
})
