import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { server } from '@/testing/mocks/server'
import { putMockProjectMain } from '@/testing/mocks/whole-film'
import { audio, fixtureCatalog, host, mainFile, video } from '@/testing/final-cut'
import {
  CONVERSATION,
  URL_A,
  URL_B,
  URL_SILENT,
  URL_UNREADABLE,
  editorRoot,
  openEditor,
  previewPlayer,
  previewSettled,
  savedClips,
  savedFilm,
  setUpEditorCase,
  shot,
  tearDownEditorCase,
  toolbar,
  transport,
  waitSaved,
} from '@/testing/final-cut-editor'
import { files } from '@/testing/final-cut-media'

vi.mock('mediabunny', async () => (await import('@/testing/final-cut-media')).mediabunnyMock())

// 一条用例要开整个编辑器、走完一串操作，上限放宽到 15 秒
vi.setConfig({ testTimeout: 15_000 })

beforeEach(setUpEditorCase)
afterEach(tearDownEditorCase)

// 不在出片列表里的地址：final-cut 里的片段还在用、「镜头」页签里已经不显示的旧版本
const URL_OLD = 'https://media.test/take-old.mp4'
files.set(URL_OLD, { keyframes: [0, 2], duration: 5 })

describe('final-cut 编辑器 · 属性', () => {
  const inspector = () => screen.getByRole('tabpanel', { name: '属性' })
  const sideTab = (name: string) =>
    within(
      screen.getByRole('complementary', { name: '镜头、元素、模板、配乐、字幕和属性' }),
    ).getByRole('tab', { name })
  const row = () => screen.getByRole('group', { name: '画面 1' })
  const pick = (user: ReturnType<typeof userEvent.setup>, label: string) =>
    user.click(screen.getByRole('button', { name: new RegExp(`^选中：${label}，`) }))
  /** 「属性」里平铺的几段的标题。 */
  const sections = () =>
    within(inspector())
      .queryAllByRole('heading', { level: 4 })
      .map((heading) => heading.textContent)
  const undoButton = () => within(toolbar()).getByRole('button', { name: '撤销' })
  const savedTag = (id: string) =>
    new RegExp(`<[a-z]+ [^>]*\\bid="${id}"[^>]*>`).exec(savedFilm())?.[0] ?? ''
  /** 存下来的片段上的可填项取值。 */
  const savedValues = (id: string) =>
    JSON.parse(
      (/data-variable-values="([^"]*)"/.exec(savedTag(id))?.[1] ?? '{}').replaceAll('&quot;', '"'),
    ) as Record<string, unknown>
  /** 等过提交可填项的 300 毫秒。 */
  const pastDelay = () => new Promise((resolve) => setTimeout(resolve, 400))

  // 用了假计时的用例失败时也换回真的，不影响后面的用例
  afterEach(() => {
    vi.useRealTimers()
  })

  const brand = () =>
    host({
      id: 'brand-1',
      label: '示例品牌 片尾',
      item: 'fixture-brand-card',
      src: 'compositions/fixtures/fixture-brand-card.html',
      start: 2_000,
      duration: 3_000,
    })
  const overlay = () =>
    host({
      id: 'overlay-1',
      label: '测试叠加',
      item: 'fixture-overlay',
      src: 'compositions/fixtures/fixture-overlay.html',
      start: 5_000,
    })

  const openWith = async (
    clips: Parameters<typeof mainFile>[0],
    extra = '',
    canvas = { width: 720, height: 1280 },
  ) => {
    putMockProjectMain(CONVERSATION, mainFile(clips, canvas, extra))
    const user = userEvent.setup()
    await openEditor()
    return user
  }

  it('没选中时点「属性」说明怎么用；选中多个时列出名字、不显示字段；点空白处回到没有选中', async () => {
    const user = await openWith([
      host({ duration: 2_000 }),
      video({ id: 'clip-2', label: 'B · 镜头 1', src: URL_B, start: 2_000 }),
    ])
    expect(screen.queryByRole('tabpanel', { name: '属性' })).toBeNull()
    await user.click(sideTab('属性'))
    expect(
      within(inspector()).getByText('点选时间线上的片段，可调整画面、声音或字幕'),
    ).toBeVisible()

    await pick(user, '测试可填项')
    await user.keyboard('{Shift>}')
    await pick(user, 'B · 镜头 1')
    await user.keyboard('{/Shift}')
    expect(within(inspector()).getByRole('heading', { name: '已选中 2 个片段' })).toBeVisible()
    const names = within(within(inspector()).getByRole('list', { name: '选中的片段' }))
      .getAllByRole('listitem')
      .map((item) => item.textContent)
    expect(names).toEqual(['测试可填项元素', 'B · 镜头 1视频'])
    expect(within(inspector()).queryByRole('textbox')).toBeNull()
    expect(within(inspector()).queryByRole('heading', { level: 4 })).toBeNull()

    await user.click(row())
    for (const clip of within(row()).getAllByRole('button', { name: /^选中：/ }))
      expect(clip).toHaveAttribute('aria-pressed', 'false')
    expect(sideTab('镜头')).toHaveAttribute('aria-selected', 'true')
    expect(screen.queryByRole('tabpanel', { name: '属性' })).toBeNull()
  })

  it('点「属性」的空白处焦点落到编辑器根上、不停在页签内容区上，空格照常播放', async () => {
    const user = await openWith([video()])
    await previewSettled()
    await user.click(sideTab('属性'))
    expect(inspector()).not.toHaveAttribute('tabindex')
    await user.click(inspector())
    expect(editorRoot()).toHaveFocus()
    await user.keyboard(' ')
    expect(await within(transport()).findByRole('button', { name: '暂停' })).toBeVisible()
  })

  it('组件或块的片段：标题行是种类图标、名字和起止时间，下面平铺「时长」和「内容与样式」，没有手风琴', async () => {
    const user = await openWith([host({ start: 1_000, duration: 3_500 })])
    await pick(user, '测试可填项')
    const head = within(within(inspector()).getByRole('banner'))
    expect(head.getByRole('heading', { name: '测试可填项' })).toBeVisible()
    expect(head.getByRole('img', { name: '元素' })).toBeVisible()
    expect(head.getByText('1.00 – 4.50s')).toBeVisible()
    expect(sections()).toEqual(['内容与样式'])
    expect(within(inspector()).queryByRole('button', { expanded: true })).toBeNull()
    expect(within(inspector()).getByRole('textbox', { name: '时长' })).toHaveValue('3.50')
    expect(within(inspector()).getByRole('textbox', { name: '文字' })).toBeVisible()
  })

  it('标题行的种类图标按条目在组件库里的种类读：块读「模板」；组件库里没有的条目、手写的标签是「其他」，图标不读种类、只有「时长」', async () => {
    const user = await openWith(
      [brand()],
      '<div id="gone-1" data-label="已下架" data-composition-id="fixture-gone"' +
        ' data-composition-src="compositions/fixtures/fixture-gone.html" data-start="5" data-duration="2"' +
        ' data-track-index="0"></div>\n' +
        '<p id="note" data-start="1" data-duration="2" data-track-index="1">手写文字</p>',
    )
    const head = () => within(inspector()).getByRole('banner')
    await pick(user, '示例品牌 片尾')
    expect(within(head()).getByRole('heading', { name: '示例品牌 片尾' })).toBeVisible()
    expect(within(head()).getByRole('img', { name: '模板' })).toBeVisible()
    expect(within(head()).queryByRole('img', { name: '元素' })).toBeNull()

    for (const name of ['已下架', '手写文字']) {
      await user.click(screen.getByRole('button', { name: new RegExp(`^选中：${name}，`) }))
      expect(within(head()).getByRole('heading', { name })).toBeVisible()
      expect(within(head()).queryByRole('img')).toBeNull()
      expect(sections()).toEqual([])
      expect(within(inspector()).getByRole('textbox', { name: '时长' })).toBeVisible()
    }
    // 「其他」片段也能改时长：结尾往后拉，开始不动
    const length = within(inspector()).getByRole('textbox', { name: '时长' })
    await user.clear(length)
    await user.type(length, '3{Enter}')
    await waitSaved(() =>
      expect(savedFilm()).toMatch(/<p [^>]*id="note"[^>]*data-start="1" data-duration="3"/),
    )
  })

  it('视频片段：最上面「片段时长」「保留原声」，标题行右边「分离音频」；配乐：最上面「音量」「自动避让」，没有快捷动作；下面都是「原片截取」「声音与节奏」和「智能调音」', async () => {
    const user = await openWith([
      video({ src: URL_A, duration: 2_000 }),
      audio({ duration: 4_000 }),
    ])
    await pick(user, 'A · 镜头 1')
    const head = () => within(within(inspector()).getByRole('banner'))
    expect(head().getByRole('img', { name: '视频' })).toBeVisible()
    expect(head().getByRole('button', { name: '分离音频' })).toBeVisible()
    expect(within(inspector()).getByText('2.00s')).toBeVisible()
    expect(within(inspector()).getByRole('switch', { name: '保留原声' })).toBeChecked()
    expect(sections()).toEqual(['原片截取', '声音与节奏', '智能调音'])
    expect(within(inspector()).queryByRole('textbox')).toBeNull()

    await pick(user, '配乐')
    expect(head().getByRole('img', { name: '音频' })).toBeVisible()
    expect(head().queryByRole('button')).toBeNull()
    expect(within(inspector()).getAllByRole('slider', { name: '音量' })).toHaveLength(1)
    expect(within(inspector()).getAllByRole('switch', { name: '自动避让' })).toHaveLength(1)
    expect(sections()).toEqual(['原片截取', '声音与节奏', '智能调音'])
    expect(within(inspector()).getByRole('switch', { name: '循环播放' })).toBeVisible()
  })

  it('字幕、元素片段标题行右边的「删除」和按 Delete 一样：删掉它，回到没有选中', async () => {
    const user = await openWith([host({ duration: 2_000 }), brand()])
    await pick(user, '测试可填项')
    await user.click(within(inspector()).getByRole('button', { name: '删除' }))
    await waitSaved(() => expect(savedTag('title-1')).toBe(''))
    expect(savedTag('brand-1')).not.toBe('')
    expect(sideTab('镜头')).toHaveAttribute('aria-selected', 'true')
    expect(screen.queryByRole('tabpanel', { name: '属性' })).toBeNull()
  })

  it('按 Esc 取消选中：时间线上不再选中，右栏回到切走之前的页签', async () => {
    const user = await openWith([video()])
    await pick(user, 'A · 镜头 1')
    await user.keyboard('{Escape}')
    expect(within(row()).getByRole('button', { name: /^选中：A · 镜头 1，/ })).toHaveAttribute(
      'aria-pressed',
      'false',
    )
    expect(sideTab('镜头')).toHaveAttribute('aria-selected', 'true')
    expect(screen.queryByRole('tabpanel', { name: '属性' })).toBeNull()
  })

  it('内容：每项按类型用对应的控件，没填过的显示默认值', async () => {
    const user = await openWith([host()])
    await pick(user, '测试可填项')
    const panel = within(inspector())
    expect(panel.getByRole('textbox', { name: '文字' })).toHaveValue('示例文字')
    // 选项不是原生下拉：是一个按钮，点开是单选菜单
    expect(panel.queryByRole('combobox')).toBeNull()
    const weight = panel.getByRole('button', { name: '字体粗细：常规' })
    await user.click(weight)
    expect(
      screen
        .getAllByRole('menuitemradio')
        .map((item) => [item.textContent, item.getAttribute('aria-checked')]),
    ).toEqual([
      ['常规', 'true'],
      ['加粗', 'false'],
    ])
    await user.keyboard('{Escape}')
    expect(panel.getByRole('textbox', { name: '底色' })).toHaveValue('#2756ff')
    expect(panel.getByRole('button', { name: '底色取色' })).toBeVisible()
    const size = panel.getByRole('slider', { name: '字号' })
    expect(size).toHaveAttribute('aria-valuenow', '96')
    expect(size).toHaveAttribute('aria-valuemin', '48')
    expect(size).toHaveAttribute('aria-valuemax', '144')
    expect(size).toHaveAttribute('aria-valuetext', '96 px')
    expect(panel.getByRole('button', { name: '字号 96 px，点击可直接输入' })).toBeVisible()
    expect(panel.getByRole('switch', { name: '阴影' })).toHaveAttribute('aria-checked', 'false')
  })

  it('改文字：停下 300 毫秒才写进片段，算一步撤销，预览跟着变', async () => {
    const user = await openWith([host()])
    await pick(user, '测试可填项')
    const text = within(inspector()).getByRole('textbox', { name: '文字' })
    // 从这里到结束都用假的计时（含预览页等的动画帧）、由用例拨钟，不看机器快慢；
    // user-event 在假计时下会卡住，所以直接发事件
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'],
    })
    const elapse = (ms: number) =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(ms)
      })
    /** 每次拨 50 毫秒，直到 `check` 通过；拨满 5 秒还不通过就失败。 */
    const elapseUntil = async (check: () => void) => {
      for (let elapsed = 0; ; elapsed += 50) {
        try {
          check()
          return
        } catch (error) {
          if (elapsed >= 5_000) throw error
        }
        await elapse(50)
      }
    }
    // 每次按键之间停 299 毫秒：加起来早过了 300 毫秒，每次都还没写进片段
    for (const value of ['', '新', '新的', '新的标', '新的标题']) {
      fireEvent.change(text, { target: { value } })
      await elapse(299)
      expect(undoButton()).toHaveAttribute('aria-disabled', 'true')
    }
    await elapse(1)
    expect(undoButton()).not.toHaveAttribute('aria-disabled')

    await elapseUntil(() => expect(savedValues('title-1')).toEqual({ text: '新的标题' }))
    await elapseUntil(() =>
      expect(previewPlayer().getAttribute('srcdoc')).toContain(
        '{&quot;text&quot;:&quot;新的标题&quot;}',
      ),
    )
    expect(text).toHaveValue('新的标题')

    fireEvent.click(undoButton())
    await elapseUntil(() => expect(savedValues('title-1')).toEqual({}))
    expect(within(inspector()).getByRole('textbox', { name: '文字' })).toHaveValue('示例文字')
  })

  it('输入法还在拼字时不写进片段，上屏以后才写', async () => {
    const user = await openWith([host()])
    await pick(user, '测试可填项')
    const text = within(inspector()).getByRole('textbox', { name: '文字' })
    fireEvent.compositionStart(text)
    fireEvent.change(text, { target: { value: 'xin' } })
    await pastDelay()
    expect(undoButton()).toHaveAttribute('aria-disabled', 'true')
    fireEvent.change(text, { target: { value: '新' } })
    fireEvent.compositionEnd(text)
    await waitSaved(() => expect(savedValues('title-1')).toEqual({ text: '新' }))
  })

  it('300 毫秒里改了几项：合成一次写进片段，几项都在；菜单里选了以后值写进片段', async () => {
    const user = await openWith([host({ values: { text: '原来的字' } })])
    await pick(user, '测试可填项')
    const panel = within(inspector())
    // 菜单关上后焦点回到下拉上，还在这一段里：不算失焦，两项一起写
    await user.click(panel.getByRole('button', { name: '字体粗细：常规' }))
    await user.click(screen.getByRole('menuitemradio', { name: '加粗' }))
    expect(panel.getByRole('button', { name: '字体粗细：加粗' })).toHaveFocus()
    fireEvent.click(panel.getByRole('switch', { name: '阴影' }))
    await waitSaved(() =>
      expect(savedValues('title-1')).toEqual({ text: '原来的字', weight: '700', shadow: true }),
    )
    expect(panel.getByRole('switch', { name: '阴影' })).toHaveAttribute('aria-checked', 'true')
  })

  it('数字：有上下限时是滑杆加数值；按方向键一步一格，数值可直接输入，超出时收进上下限', async () => {
    const user = await openWith([host()])
    await pick(user, '测试可填项')
    const panel = within(inspector())
    const size = panel.getByRole('slider', { name: '字号' })
    size.focus()
    await user.keyboard('{ArrowRight}')
    await waitSaved(() => expect(savedValues('title-1')).toEqual({ size: 100 }))
    expect(size).toHaveAttribute('aria-valuetext', '100 px')

    await user.click(panel.getByRole('button', { name: '字号 100 px，点击可直接输入' }))
    const box = panel.getByRole('textbox', { name: '字号' })
    await user.clear(box)
    await user.type(box, '999{Enter}')
    await waitSaved(() => expect(savedValues('title-1')).toEqual({ size: 144 }))
    expect(size).toHaveAttribute('aria-valuenow', '144')
  })

  it('数字：没有上下限时是数字框，后面写单位；框清空时不提交', async () => {
    server.use(
      http.get('/hyperframes/catalog.json', () =>
        HttpResponse.json({
          ...fixtureCatalog,
          items: fixtureCatalog.items.map((item) =>
            item.name === 'fixture-fields'
              ? {
                  ...item,
                  variables: [
                    { id: 'size', type: 'number', label: '字号', default: 96, unit: 'px' },
                  ],
                }
              : item,
          ),
        }),
      ),
    )
    const user = await openWith([host()])
    await pick(user, '测试可填项')
    const panel = within(inspector())
    expect(panel.queryByRole('slider', { name: '字号' })).toBeNull()
    const box = panel.getByRole('spinbutton', { name: '字号' })
    expect(box).toHaveValue(96)
    expect(panel.getByText('px')).toBeVisible()
    await user.clear(box)
    await pastDelay()
    expect(undoButton()).toHaveAttribute('aria-disabled', 'true')
    await user.type(box, '120')
    await waitSaved(() => expect(savedValues('title-1')).toEqual({ size: 120 }))
  })

  it('颜色：十六进制文字照写；取色板里点预设色写成大写的 #RRGGBB，色块跟着变', async () => {
    const user = await openWith([host()])
    await pick(user, '测试可填项')
    const panel = within(inspector())
    const hex = panel.getByRole('textbox', { name: '底色' })
    await user.clear(hex)
    await user.type(hex, '#ff0000')
    await waitSaved(() => expect(savedValues('title-1')).toEqual({ accent: '#ff0000' }))

    await user.click(panel.getByRole('button', { name: '底色取色' }))
    const picker = screen.getByRole('dialog', { name: '取色板' })
    expect(within(picker).getByRole('slider', { name: '饱和度与明度' })).toHaveAttribute(
      'aria-valuetext',
      '#FF0000',
    )
    await user.click(within(picker).getByRole('button', { name: '#34D399' }))
    await waitSaved(() => expect(savedValues('title-1')).toEqual({ accent: '#34D399' }))
    expect(hex).toHaveValue('#34D399')
  })

  it('字体：下拉里是「默认」和组件库里有的字体；没填时显示条目的默认字体，选「默认」写空', async () => {
    const user = await openWith([brand()])
    await pick(user, '示例品牌 片尾')
    await user.click(within(inspector()).getByRole('button', { name: '字体：Playfair Display' }))
    expect(screen.getAllByRole('menuitemradio').map((item) => item.textContent)).toEqual([
      '默认',
      'Playfair Display',
    ])
    await user.click(screen.getByRole('menuitemradio', { name: '默认' }))
    await waitSaved(() => expect(savedValues('brand-1')).toEqual({ font: '' }))
    expect(within(inspector()).getByRole('button', { name: '字体：默认' })).toBeVisible()
  })

  it('条目没有可填项时说明没有；图片类可填项只读，说明暂不支持', async () => {
    server.use(
      http.get('/hyperframes/catalog.json', () =>
        HttpResponse.json({
          ...fixtureCatalog,
          items: fixtureCatalog.items.map((item) =>
            item.name === 'fixture-scene'
              ? {
                  ...item,
                  variables: [{ id: 'logo', type: 'image', label: '标志', default: '' }],
                }
              : item,
          ),
        }),
      ),
    )
    const user = await openWith([
      overlay(),
      host({
        id: 'scene-1',
        label: '测试画面',
        item: 'fixture-scene',
        src: 'compositions/fixtures/fixture-scene.html',
      }),
    ])
    await pick(user, '测试叠加')
    expect(within(inspector()).getByText('暂无可填项')).toBeVisible()
    await pick(user, '测试画面')
    expect(within(inspector()).getByText('标志')).toBeVisible()
    expect(within(inspector()).getByText('暂不支持在此修改图片')).toBeVisible()
    expect(within(inspector()).getAllByRole('textbox')).toEqual([
      within(inspector()).getByRole('textbox', { name: '时长' }),
    ])
  })

  describe('时长', () => {
    // 一行两个元素：测试可填项在 1–3 秒，测试叠加从 5 秒开始
    const twoApart = () => [host({ start: 1_000 }), overlay()]
    const field = () => within(inspector()).getByRole('textbox', { name: '时长' })
    const step = (name: '缩短 0.5 秒' | '延长 0.5 秒') =>
      within(inspector()).getByRole('button', { name })
    const enter = async (user: ReturnType<typeof userEvent.setup>, value: string) => {
      await user.clear(field())
      await user.type(field(), `${value}{Enter}`)
    }

    it('「−」「+」一次改 0.5 秒，开始不动；每按一次算一步撤销，连按两次撤销一次只退回一次', async () => {
      const user = await openWith(twoApart())
      await pick(user, '测试可填项')
      expect(field()).toHaveValue('2.00')
      await user.click(step('延长 0.5 秒'))
      expect(field()).toHaveValue('2.50')
      await waitSaved(() =>
        expect(savedTag('title-1')).toContain('data-start="1" data-duration="2.5"'),
      )
      await user.click(undoButton())
      await waitSaved(() => expect(savedTag('title-1')).toContain('data-duration="2"'))
      expect(field()).toHaveValue('2.00')

      await user.click(step('缩短 0.5 秒'))
      await user.click(step('缩短 0.5 秒'))
      expect(field()).toHaveValue('1.00')
      await waitSaved(() => expect(savedTag('title-1')).toContain('data-duration="1"'))
      await user.click(undoButton())
      await waitSaved(() => expect(savedTag('title-1')).toContain('data-duration="1.5"'))
      expect(field()).toHaveValue('1.50')
      expect(undoButton()).not.toHaveAttribute('aria-disabled')
    })

    it('上下限：不压到后面的片段，不短于最短长度；到头时那一边的按钮不能点', async () => {
      const user = await openWith(twoApart())
      await pick(user, '测试可填项')
      await enter(user, '9')
      expect(field()).toHaveValue('4.00')
      await waitSaved(() => expect(savedTag('title-1')).toContain('data-duration="4"'))
      expect(step('延长 0.5 秒')).toBeDisabled()

      await enter(user, '0')
      expect(field()).toHaveValue('0.10')
      await waitSaved(() => expect(savedTag('title-1')).toContain('data-duration="0.1"'))
      expect(step('缩短 0.5 秒')).toBeDisabled()
      expect(step('延长 0.5 秒')).toBeEnabled()
    })

    it('回车、失焦提交；Esc 放弃刚输入的，片段还选中着；不是数字时不提交、显示回原来的值', async () => {
      const user = await openWith(twoApart())
      await pick(user, '测试可填项')
      await user.clear(field())
      await user.type(field(), '3{Escape}')
      expect(field()).toHaveValue('2.00')
      expect(field()).not.toHaveFocus()
      expect(within(row()).getByRole('button', { name: /^选中：测试可填项，/ })).toHaveAttribute(
        'aria-pressed',
        'true',
      )

      await enter(user, '很长')
      expect(field()).toHaveValue('2.00')
      await pastDelay()
      expect(undoButton()).toHaveAttribute('aria-disabled', 'true')

      await user.clear(field())
      await user.type(field(), '3.5')
      await user.tab()
      await waitSaved(() => expect(savedTag('title-1')).toContain('data-duration="3.5"'))
    })
  })

  describe('原片截取', () => {
    // 一行两个片段：A 镜头 1 在 0–2 秒、用素材 A（6 秒）的 1–3 秒；B 镜头 1 从 3 秒开始
    const twoClips = () => [
      video({ src: URL_A, duration: 2_000, mediaStart: 1_000 }),
      video({ id: 'clip-2', label: 'B · 镜头 1', src: URL_B, start: 3_000, duration: 1_000 }),
    ]
    const summary = () => within(inspector()).getByTestId('slip-summary')
    const handle = (name: '裁剪开头' | '裁剪结尾') =>
      within(inspector()).getByRole('slider', { name })
    const strip = () => within(inspector()).getByRole('group', { name: '原片截取条' })
    /** 存下来的片段的起点、时长、入点。 */
    const timed = (start: string, duration: string, mediaStart: string) =>
      new RegExp(
        `data-start="${start}" data-duration="${duration}"[^>]* data-media-start="${mediaStart}"`,
      )

    it('小标题右边写素材名和入点 – 出点 / 素材总长；抓手按方向键微调入点、出点，碰到后面的片段就停', async () => {
      const user = await openWith(twoClips())
      await shot(/^出片 A 镜头 1，/)
      await pick(user, 'A · 镜头 1')
      expect(within(inspector()).getByTitle('镜头组 1 · A · V1')).toHaveTextContent(
        '镜头组 1 · A · V1',
      )
      await waitFor(() => expect(summary()).toHaveTextContent('1.00 – 3.00s / 6.0s'))

      handle('裁剪开头').focus()
      await user.keyboard('{ArrowLeft}')
      await waitSaved(() => expect(savedTag('clip-1')).toMatch(timed('0', '2.1', '0.9')))
      expect(summary()).toHaveTextContent('0.90 – 3.00s')
      // 片段最长到 3 秒（后面的片段在 3 秒）：入点最早到 0
      await user.keyboard('{Shift>}{ArrowLeft}{/Shift}')
      await waitSaved(() => expect(savedTag('clip-1')).toMatch(timed('0', '3', '0')))

      // 出点往外拉也被后面的片段挡住
      handle('裁剪结尾').focus()
      await user.keyboard('{Shift>}{ArrowRight}{/Shift}')
      await pastDelay()
      expect(savedTag('clip-1')).toMatch(timed('0', '3', '0'))
      await user.keyboard('{ArrowLeft}')
      await waitSaved(() => expect(savedTag('clip-1')).toMatch(timed('0', '2.9', '0')))
      expect(savedTag('clip-2')).toContain('data-start="3"')
    })

    it('在条上按下、拖动：拖动中只动面板，松手写进 final-cut 一次，一步撤销回去', async () => {
      const user = await openWith(twoClips())
      await shot(/^出片 A 镜头 1，/)
      await pick(user, 'A · 镜头 1')
      await waitFor(() => expect(summary()).toHaveTextContent('1.00 – 3.00s / 6.0s'))
      // jsdom 不排版：条宽 600px，1px 是素材的 10 毫秒
      const box = { left: 0, top: 0, right: 600, bottom: 26, width: 600, height: 26, x: 0, y: 0 }
      Object.defineProperty(strip(), 'getBoundingClientRect', { value: () => box })

      // 按在 3 秒处：框的正中对过去，入点 2 秒；再拖到最右，入点收在 6 − 2 = 4 秒
      fireEvent.pointerDown(strip(), { button: 0, pointerId: 1, clientX: 300 })
      expect(summary()).toHaveTextContent('2.00 – 4.00s')
      fireEvent.pointerMove(strip(), { pointerId: 1, clientX: 590 })
      expect(summary()).toHaveTextContent('4.00 – 6.00s')
      await pastDelay()
      expect(undoButton()).toHaveAttribute('aria-disabled', 'true')
      fireEvent.pointerUp(strip(), { pointerId: 1, clientX: 590 })
      await waitSaved(() => expect(savedTag('clip-1')).toMatch(timed('0', '2', '4')))

      await user.click(undoButton())
      await waitSaved(() => expect(savedTag('clip-1')).toMatch(timed('0', '2', '1')))
      expect(undoButton()).toHaveAttribute('aria-disabled', 'true')

      // 拖动中按 Esc：什么都不写，片段还选中着
      fireEvent.pointerDown(strip(), { button: 0, pointerId: 2, clientX: 300 })
      expect(summary()).toHaveTextContent('2.00 – 4.00s')
      await user.keyboard('{Escape}')
      expect(summary()).toHaveTextContent('1.00 – 3.00s')
      fireEvent.pointerUp(strip(), { pointerId: 2, clientX: 300 })
      await pastDelay()
      expect(undoButton()).toHaveAttribute('aria-disabled', 'true')
      expect(within(row()).getByRole('button', { name: /^选中：A · 镜头 1，/ })).toHaveAttribute(
        'aria-pressed',
        'true',
      )
    })

    it('片段用的素材不在出片里：素材名写片段自己的名字，照样读到总长，能截取', async () => {
      const user = await openWith([video({ src: URL_OLD, duration: 2_000 })])
      await pick(user, 'A · 镜头 1')
      expect(within(inspector()).getByTitle('A · 镜头 1')).toHaveTextContent('A · 镜头 1')
      await waitFor(() => expect(summary()).toHaveTextContent('0.00 – 2.00s / 5.0s'))
      handle('裁剪结尾').focus()
      await user.keyboard('{Shift>}{ArrowRight}{/Shift}')
      expect(summary()).toHaveTextContent('0.00 – 3.00s / 5.0s')
      await waitSaved(() => expect(savedClips()[0]).toContain('data-duration="3"'))
    })

    it('素材总长读不出来：条上写原因，没有框和抓手，按下不改', async () => {
      const user = await openWith([
        video({ src: 'https://media.test/videos/elsewhere.mp4', duration: 2_000 }),
        audio({ duration: 4_000 }),
      ])
      await pick(user, 'A · 镜头 1')
      expect(await within(strip()).findByText('视频时长无效，无法分段')).toBeVisible()
      expect(within(inspector()).queryByTestId('slip-summary')).toBeNull()
      expect(within(inspector()).queryByRole('slider', { name: /^裁剪/ })).toBeNull()
      fireEvent.pointerDown(strip(), { button: 0, pointerId: 1, clientX: 30 })
      fireEvent.pointerUp(strip(), { pointerId: 1, clientX: 30 })
      await pastDelay()
      expect(undoButton()).toHaveAttribute('aria-disabled', 'true')

      // 配乐读不出声音：写明，同样不能拖
      await pick(user, '配乐')
      expect(await within(strip()).findByText('该音频没有声音')).toBeVisible()
      expect(within(inspector()).queryByRole('slider', { name: /^裁剪/ })).toBeNull()
    })
  })

  describe('声音与节奏', () => {
    const slider = (name: string) => within(inspector()).getByRole('slider', { name })
    /** 滑杆的点按区：按下、双击都在它上面。 */
    const track = (name: string) =>
      slider(name).parentElement?.closest<HTMLElement>('[data-orientation]') ?? slider(name)
    /** 滑杆右边的数值，点一下可以直接输入。 */
    const readout = (name: string) =>
      within(inspector()).getByRole('button', { name: new RegExp(`^${name} .*，点击可直接输入$`) })
    const toggle = (name: string) => within(inspector()).getByRole('switch', { name })
    const press = async (user: ReturnType<typeof userEvent.setup>, name: string, key: string) => {
      slider(name).focus()
      await user.keyboard(key)
    }
    const type = async (user: ReturnType<typeof userEvent.setup>, name: string, text: string) => {
      await user.click(readout(name))
      const box = within(inspector()).getByRole('textbox', { name })
      await user.clear(box)
      await user.type(box, text)
      return box
    }
    const savedAttribute = (id: string, name: string) =>
      new RegExp(` ${name}(?:="([^"]*)")?[ >]`).exec(savedTag(id))?.[1]

    it('音频片段：音量、淡入、淡出、倍速一行一条，最后是「循环播放」；数值照参照的换算显示', async () => {
      const user = await openWith([
        audio({
          duration: 4_000,
          volume: 0.5,
          playbackRate: 2,
          fadeIn: 1_000,
          loop: true,
        }),
      ])
      await pick(user, '配乐')
      const labels = within(inspector())
        .getAllByText(/^(音量|淡入|淡出|倍速)$/)
        .map((label) => label.textContent)
      expect(labels).toEqual(['音量', '淡入', '淡出', '倍速'])
      expect(slider('音量')).toHaveAttribute('aria-valuetext', '-6.0 dB')
      expect(slider('音量')).toHaveAttribute('aria-valuemin', '-100')
      expect(slider('音量')).toHaveAttribute('aria-valuemax', '100')
      expect(readout('音量')).toHaveTextContent('-6.0 dB')
      expect(slider('倍速')).toHaveAttribute('aria-valuetext', '2x')
      expect(slider('倍速')).toHaveAttribute('aria-valuenow', '651')
      expect(readout('淡入')).toHaveTextContent('1.00 秒')
      expect(readout('淡出')).toHaveTextContent('0.00 秒')
      expect(toggle('循环播放')).toHaveAttribute('aria-checked', 'true')
      expect(within(inspector()).queryByRole('switch', { name: '保留原声' })).toBeNull()
    })

    it('音量：方向键一步写一次，算一步撤销；最右 +12 dB，最左无声；双击回到 0 dB', async () => {
      const user = await openWith([audio({ duration: 4_000 })])
      await pick(user, '配乐')
      expect(slider('音量')).toHaveAttribute('aria-valuenow', '0')
      expect(readout('音量')).toHaveTextContent('0.0 dB')

      // 按一下方向键再撤销：滑杆和数值回到原来的值，不留着按键时的那一格
      await press(user, '音量', '{ArrowRight}')
      await waitSaved(() =>
        expect(Number(savedAttribute('music-1', 'data-volume'))).toBeGreaterThan(1),
      )
      await user.click(undoButton())
      await waitSaved(() => expect(Number(savedAttribute('music-1', 'data-volume') ?? '1')).toBe(1))
      expect(readout('音量')).toHaveTextContent('0.0 dB')
      expect(slider('音量')).toHaveAttribute('aria-valuenow', '0')

      await press(user, '音量', '{End}')
      await waitSaved(() => expect(savedAttribute('music-1', 'data-volume')).toBe('3.981072'))
      expect(readout('音量')).toHaveTextContent('+12.0 dB')
      await press(user, '音量', '{Home}')
      await waitSaved(() => expect(savedAttribute('music-1', 'data-volume')).toBe('0'))
      expect(readout('音量')).toHaveTextContent('-∞ dB')

      fireEvent.doubleClick(track('音量'))
      await waitSaved(() => expect(savedAttribute('music-1', 'data-volume')).toBe('1'))
      expect(readout('音量')).toHaveTextContent('0.0 dB')

      await user.click(undoButton())
      await waitSaved(() => expect(savedAttribute('music-1', 'data-volume')).toBe('0'))
    })

    it('音量直接输入：按 dB 读；读不出时回车框留着、标成不对，Esc 放弃，片段还选中着', async () => {
      const user = await openWith([audio({ duration: 4_000 })])
      await pick(user, '配乐')
      await type(user, '音量', '-6{Enter}')
      await waitSaved(() => expect(savedAttribute('music-1', 'data-volume')).toBe('0.501187'))
      expect(readout('音量')).toHaveTextContent('-6.0 dB')
      expect(slider('音量')).toHaveAttribute('aria-valuetext', '-6.0 dB')

      const box = await type(user, '音量', '很响{Enter}')
      expect(box).toHaveAttribute('aria-invalid', 'true')
      expect(box).toHaveFocus()
      await user.keyboard('{Escape}')
      expect(readout('音量')).toHaveTextContent('-6.0 dB')
      const soundRow = screen.getByRole('group', { name: '配乐' })
      expect(within(soundRow).getByRole('button', { name: /^选中：配乐，/ })).toHaveAttribute(
        'aria-pressed',
        'true',
      )
      expect(savedAttribute('music-1', 'data-volume')).toBe('0.501187')
    })

    it('倍速：滑杆按对数走，正中 1 倍、两头 0.1 倍和 10 倍；1 倍时不写，双击回到 1 倍；片段的时长不变，用掉的素材跟着变', async () => {
      const user = await openWith([video({ src: URL_A, duration: 2_000 })])
      await shot(/^出片 A 镜头 1，/)
      await pick(user, 'A · 镜头 1')
      expect(slider('倍速')).toHaveAttribute('aria-valuenow', '500')
      expect(readout('倍速')).toHaveTextContent('1x')
      // 数值框按 Esc 放弃输入，片段还选中着
      await type(user, '倍速', '3')
      await user.keyboard('{Escape}')
      expect(readout('倍速')).toHaveTextContent('1x')
      expect(within(row()).getByRole('button', { name: /^选中：A · 镜头 1，/ })).toHaveAttribute(
        'aria-pressed',
        'true',
      )
      await pastDelay()
      expect(savedTag('clip-1')).not.toContain('data-playback-rate')
      await press(user, '倍速', '{End}')
      await waitSaved(() => expect(savedAttribute('clip-1', 'data-playback-rate')).toBe('10'))
      await press(user, '倍速', '{Home}')
      await waitSaved(() => expect(savedAttribute('clip-1', 'data-playback-rate')).toBe('0.1'))
      fireEvent.doubleClick(track('倍速'))
      await waitSaved(() => expect(savedTag('clip-1')).not.toContain('data-playback-rate'))

      await type(user, '倍速', '2x{Enter}')
      await waitSaved(() => expect(savedAttribute('clip-1', 'data-playback-rate')).toBe('2'))
      expect(savedAttribute('clip-1', 'data-duration')).toBe('2')
      // 2 倍速：2 秒的片段用掉素材的 0–4 秒
      expect(within(inspector()).getByTestId('slip-summary')).toHaveTextContent(
        '0.00 – 4.00s / 6.0s',
      )
    })

    it('淡入淡出：一端最多到片段长减去另一端，0 时不写', async () => {
      const user = await openWith([audio({ duration: 4_000, fadeOut: 1_000 })])
      await pick(user, '配乐')
      expect(slider('淡入')).toHaveAttribute('aria-valuemax', '300')
      expect(slider('淡出')).toHaveAttribute('aria-valuemax', '400')
      await type(user, '淡入', '10{Enter}')
      await waitSaved(() => expect(savedAttribute('music-1', 'data-fade-in')).toBe('3'))
      expect(slider('淡出')).toHaveAttribute('aria-valuemax', '100')
      await press(user, '淡出', '{Home}')
      await waitSaved(() => expect(savedTag('music-1')).not.toContain('data-fade-out'))
      expect(slider('淡入')).toHaveAttribute('aria-valuemax', '400')
    })

    it('循环播放、保留原声：开关写进文件；关掉保留原声写 muted、不写有声音的标记，音量和淡入淡出变得不能操作，倍速照常', async () => {
      const user = await openWith([
        video({ src: URL_A, duration: 2_000 }),
        audio({ duration: 4_000 }),
      ])
      await pick(user, '配乐')
      await user.click(toggle('循环播放'))
      await waitSaved(() => expect(savedAttribute('music-1', 'loop')).toBe('true'))

      await pick(user, 'A · 镜头 1')
      expect(within(inspector()).queryByRole('switch', { name: '循环播放' })).toBeNull()
      expect(slider('淡入')).not.toHaveAttribute('aria-disabled')
      await user.click(toggle('保留原声'))
      await waitSaved(() => expect(savedAttribute('clip-1', 'muted')).toBe('true'))
      expect(savedTag('clip-1')).not.toContain('data-has-audio')
      for (const name of ['音量', '淡入', '淡出']) {
        expect(slider(name)).toHaveAttribute('aria-disabled', 'true')
        expect(readout(name)).toBeDisabled()
      }
      expect(slider('倍速')).not.toHaveAttribute('aria-disabled')
      const volume = savedAttribute('clip-1', 'data-volume')
      await press(user, '音量', '{End}')
      fireEvent.doubleClick(track('音量'))
      await pastDelay()
      expect(savedAttribute('clip-1', 'data-volume')).toBe(volume)
      expect(slider('音量')).toHaveAttribute('aria-valuenow', '0')

      await user.click(toggle('保留原声'))
      await waitSaved(() => expect(savedAttribute('clip-1', 'data-has-audio')).toBe('true'))
      expect(savedTag('clip-1')).not.toContain('muted')
      expect(slider('音量')).not.toHaveAttribute('aria-disabled')
    })

    it('视频片段的素材没有声音：「保留原声」关着、打不开，悬停说明原因；读不出有没有声音时照常能拨', async () => {
      const user = await openWith([
        video({ src: URL_SILENT, label: '无声', muted: true }),
        video({
          id: 'clip-2',
          src: URL_UNREADABLE,
          label: '读不出',
          start: 2_000,
          muted: true,
        }),
      ])
      await pick(user, '无声')
      await waitFor(() => expect(toggle('保留原声')).toHaveAttribute('aria-disabled', 'true'))
      expect(toggle('保留原声')).toHaveAttribute('aria-checked', 'false')
      await user.hover(toggle('保留原声'))
      expect(await screen.findByRole('tooltip')).toHaveTextContent('该素材没有声音，无法打开原声')
      await user.click(toggle('保留原声'))
      expect(toggle('保留原声')).toHaveAttribute('aria-checked', 'false')
      expect(undoButton()).toHaveAttribute('aria-disabled', 'true')

      await pick(user, '读不出')
      expect(toggle('保留原声')).not.toHaveAttribute('aria-disabled')
      await user.click(toggle('保留原声'))
      await waitSaved(() => expect(savedAttribute('clip-2', 'data-has-audio')).toBe('true'))
    })
  })

  it('「属性」里的控件上按快捷键不动时间线：删除、退格、M、[ 都归控件，空格拨开关', async () => {
    const user = await openWith([host()])
    await pick(user, '测试可填项')
    const panel = within(inspector())
    const clipButton = () => within(row()).queryByRole('button', { name: /^选中：测试可填项，/ })

    panel.getByRole('textbox', { name: '文字' }).focus()
    await user.keyboard('{Backspace}{Delete}')
    panel.getByRole('button', { name: '字体粗细：常规' }).focus()
    await user.keyboard('{Delete}{Backspace}m[[')
    panel.getByRole('slider', { name: '字号' }).focus()
    await user.keyboard('{Delete}{Backspace}m')
    const shadow = panel.getByRole('switch', { name: '阴影' })
    shadow.focus()
    await user.keyboard('{Delete} ')

    // 打开的取色板里按的键归它；Esc 只关上取色板，片段还选中着
    await user.click(panel.getByRole('button', { name: '底色取色' }))
    const picker = screen.getByRole('dialog', { name: '取色板' })
    within(picker).getByRole('button', { name: '#FFFFFF' }).focus()
    await user.keyboard('{Delete}{Backspace}m[[{ArrowRight}')
    await user.keyboard('{Escape}')
    expect(picker).not.toBeInTheDocument()

    expect(shadow).toHaveAttribute('aria-checked', 'true')
    expect(clipButton()).toHaveAttribute('aria-pressed', 'true')
    expect(within(transport()).getByRole('button', { name: '静音' })).toBeVisible()
    await waitSaved(() => expect(savedValues('title-1')).toEqual({ text: '示例文', shadow: true }))
    expect(savedTag('title-1')).not.toBe('')
  })

  it('原片截取、声音与节奏的滑杆上按 Delete、M 不动时间线，按方向键只改这一项', async () => {
    const user = await openWith([video({ src: URL_A, duration: 2_000 })])
    await shot(/^出片 A 镜头 1，/)
    await pick(user, 'A · 镜头 1')
    const panel = within(inspector())
    const clipButton = () => within(row()).queryByRole('button', { name: /^选中：A · 镜头 1，/ })
    await waitFor(() => expect(panel.getByRole('slider', { name: '裁剪结尾' })).toBeVisible())
    panel.getByRole('slider', { name: '裁剪结尾' }).focus()
    await user.keyboard('{Delete}{Backspace}m')
    panel.getByRole('slider', { name: '倍速' }).focus()
    await user.keyboard('{Delete}{Backspace}m')
    expect(clipButton()).toHaveAttribute('aria-pressed', 'true')
    expect(within(transport()).getByRole('button', { name: '静音' })).toBeVisible()
    await pastDelay()
    expect(undoButton()).toHaveAttribute('aria-disabled', 'true')
  })
})
