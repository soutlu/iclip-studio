import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { audio, host, mainFile, video } from '@/testing/final-cut'
import {
  CONVERSATION,
  URL_A,
  URL_SILENT,
  URL_UNREADABLE,
  openEditor,
  previewPages,
  previewSettled,
  savedClips,
  savedFilm,
  setUpEditorCase,
  shot,
  tearDownEditorCase,
  transport,
  undoButton,
  waitSaved,
} from '@/testing/final-cut-editor'
import { files } from '@/testing/final-cut-media'
import { putMockProjectMain } from '@/testing/mocks/whole-film'

vi.mock('mediabunny', async () => (await import('@/testing/final-cut-media')).mediabunnyMock())

beforeEach(setUpEditorCase)
afterEach(tearDownEditorCase)

const URL_OLD = 'https://media.test/take-old.mp4'
files.set(URL_OLD, { keyframes: [0, 2], duration: 5 })

const inspector = () => screen.getByRole('tabpanel', { name: '属性' })
const row = () => screen.getByRole('group', { name: '画面 1' })
const pick = (user: ReturnType<typeof userEvent.setup>, label: string) =>
  user.click(screen.getByRole('button', { name: new RegExp(`^选中：${label}，`) }))
const savedTag = (id: string) =>
  new RegExp(`<[a-z]+ [^>]*\\bid="${id}"[^>]*>`).exec(savedFilm())?.[0] ?? ''
const savedAttribute = (id: string, name: string) =>
  new RegExp(` ${name}(?:="([^"]*)")?[ >]`).exec(savedTag(id))?.[1]
const savedValues = (id: string) =>
  JSON.parse(
    (/data-variable-values="([^"]*)"/.exec(savedTag(id))?.[1] ?? '{}').replaceAll('&quot;', '"'),
  ) as Record<string, unknown>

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

describe('final-cut 编辑器 · 属性面板与内容字段', () => {
  it('可填项在拼字期间不提交；文字、枚举、开关、数字滑杆、取色板与字体均正确落盘', async () => {
    const user = await openWith([host(), brand()])
    await previewSettled()
    await pick(user, '测试可填项')
    const panel = within(inspector())

    // IME 拼字中不写入，上屏后落盘
    const text = panel.getByRole('textbox', { name: '文字' })
    fireEvent.compositionStart(text)
    fireEvent.change(text, { target: { value: 'xin' } })
    await new Promise((resolve) => setTimeout(resolve, 350))
    expect(undoButton()).toHaveAttribute('aria-disabled', 'true')
    fireEvent.change(text, { target: { value: '新' } })
    fireEvent.compositionEnd(text)
    await waitSaved(() => expect(savedValues('title-1')).toEqual({ text: '新' }))

    // 枚举、开关、数字滑杆（含越界夹紧至 144）、颜色与取色板预设
    await user.click(panel.getByRole('button', { name: '字体粗细：常规' }))
    await user.click(screen.getByRole('menuitemradio', { name: '加粗' }))
    await user.click(panel.getByRole('switch', { name: '阴影' }))
    await user.click(panel.getByRole('button', { name: '字号 96 px，点击可直接输入' }))
    const sizeBox = panel.getByRole('textbox', { name: '字号' })
    await user.clear(sizeBox)
    await user.type(sizeBox, '999{Enter}')
    await user.click(panel.getByRole('button', { name: '底色取色' }))
    await user.click(
      within(screen.getByRole('dialog', { name: '取色板' })).getByRole('button', {
        name: '#34D399',
      }),
    )
    await waitSaved(() =>
      expect(savedValues('title-1')).toEqual({
        text: '新',
        weight: '700',
        shadow: true,
        size: 144,
        accent: '#34D399',
      }),
    )

    // 字体下拉选「默认」写空
    await pick(user, '示例品牌 片尾')
    await user.click(panel.getByRole('button', { name: '字体：Playfair Display' }))
    await user.click(screen.getByRole('menuitemradio', { name: '默认' }))
    await waitSaved(() => expect(savedValues('brand-1')).toEqual({ font: '' }))
  })

  it('属性控件和取色板里按 Delete、M、Esc 不触发时间线操作', async () => {
    const user = await openWith([host()])
    await pick(user, '测试可填项')
    const panel = within(inspector())
    const shadow = panel.getByRole('switch', { name: '阴影' })
    shadow.focus()
    await user.keyboard('{Delete} ')
    await user.click(panel.getByRole('button', { name: '底色取色' }))
    const picker = screen.getByRole('dialog', { name: '取色板' })
    within(picker).getByRole('button', { name: '#FFFFFF' }).focus()
    await user.keyboard('{Delete}m{Escape}')
    expect(picker).not.toBeInTheDocument()
    expect(shadow).toHaveAttribute('aria-checked', 'true')
    expect(within(transport()).getByRole('button', { name: '静音' })).toBeVisible()
    expect(savedTag('title-1')).not.toBe('')
  })

  it('时长步进单步撤销、输入受相邻片段与最短长度夹紧、Esc 放弃与失焦提交', async () => {
    const user = await openWith([host({ start: 1_000 }), overlay()])
    await pick(user, '测试可填项')
    const field = () => within(inspector()).getByRole('textbox', { name: '时长' })
    const step = (name: '缩短 0.5 秒' | '延长 0.5 秒') =>
      within(inspector()).getByRole('button', { name })

    await user.click(step('延长 0.5 秒'))
    await waitSaved(() =>
      expect(savedTag('title-1')).toContain('data-start="1" data-duration="2.5"'),
    )
    await user.click(undoButton())
    await waitSaved(() => expect(savedTag('title-1')).toContain('data-duration="2"'))

    // 越界输入被夹紧至 4.00 / 0.10 并禁用对应端按钮
    await user.clear(field())
    await user.type(field(), '9{Enter}')
    await waitSaved(() => expect(savedTag('title-1')).toContain('data-duration="4"'))
    expect(step('延长 0.5 秒')).toBeDisabled()
    await user.clear(field())
    await user.type(field(), '0{Enter}')
    await waitSaved(() => expect(savedTag('title-1')).toContain('data-duration="0.1"'))
    expect(step('缩短 0.5 秒')).toBeDisabled()

    // Esc 放弃输入且保持选中；失焦提交有效时长
    await user.clear(field())
    await user.type(field(), '3{Escape}')
    expect(field()).toHaveValue('0.10')
    await user.clear(field())
    await user.type(field(), '3.5')
    await user.tab()
    await waitSaved(() => expect(savedTag('title-1')).toContain('data-duration="3.5"'))
  })
})

describe('final-cut 编辑器 · 原片截取与声音节奏', () => {
  const slider = (name: string) => within(inspector()).getByRole('slider', { name })
  const track = (name: string) =>
    slider(name).parentElement?.closest<HTMLElement>('[data-orientation]') ?? slider(name)
  const readout = (name: string) =>
    within(inspector()).getByRole('button', { name: new RegExp(`^${name} .*，点击可直接输入$`) })
  const toggle = (name: string) => within(inspector()).getByRole('switch', { name })
  const timed = (start: string, duration: string, mediaStart: string) =>
    new RegExp(
      `data-start="${start}" data-duration="${duration}"[^>]* data-media-start="${mediaStart}"`,
    )

  it('原片截取抓手微调受相邻约束，拖条松手一次提交与撤销，拖中 Esc 放弃；旧素材仍可读时长', async () => {
    const user = await openWith([
      video({ src: URL_A, duration: 2_000, mediaStart: 1_000 }),
      video({ id: 'clip-2', label: 'B · 镜头 1', src: URL_OLD, start: 3_000, duration: 1_000 }),
    ])
    await shot(/^出片 A 镜头 1，/)
    await pick(user, 'A · 镜头 1')
    const summary = () => within(inspector()).getByTestId('slip-summary')
    await waitFor(() => expect(summary()).toHaveTextContent('1.00 – 3.00s / 6.0s'))

    // 抓手方向键微调入点并受后段约束
    slider('裁剪开头').focus()
    await user.keyboard('{ArrowLeft}')
    await waitSaved(() => expect(savedTag('clip-1')).toMatch(timed('0', '2.1', '0.9')))
    await user.click(undoButton())
    await waitSaved(() => expect(savedTag('clip-1')).toMatch(timed('0', '2', '1')))

    // 拖动条松手一次落盘，撤销复原；拖中按 Esc 放弃
    const strip = within(inspector()).getByRole('group', { name: '原片截取条' })
    const box = { left: 0, top: 0, right: 600, bottom: 26, width: 600, height: 26, x: 0, y: 0 }
    Object.defineProperty(strip, 'getBoundingClientRect', { value: () => box })
    fireEvent.pointerDown(strip, { button: 0, pointerId: 1, clientX: 300 })
    fireEvent.pointerMove(strip, { pointerId: 1, clientX: 590 })
    fireEvent.pointerUp(strip, { pointerId: 1, clientX: 590 })
    await waitSaved(() => expect(savedTag('clip-1')).toMatch(timed('0', '2', '4')))
    await user.click(undoButton())
    await waitSaved(() => expect(savedTag('clip-1')).toMatch(timed('0', '2', '1')))

    fireEvent.pointerDown(strip, { button: 0, pointerId: 2, clientX: 300 })
    await user.keyboard('{Escape}')
    fireEvent.pointerUp(strip, { pointerId: 2, clientX: 300 })
    expect(summary()).toHaveTextContent('1.00 – 3.00s')

    // 不在出片里的旧素材照常读总长 5.0s
    await pick(user, 'B · 镜头 1')
    await waitFor(() => expect(summary()).toHaveTextContent('0.00 – 1.00s / 5.0s'))
  })

  it('声音与节奏：音量（极值/双击归零/dB 直输校验）、淡入淡出互限、循环与倍速联动截取摘要', async () => {
    const user = await openWith([
      video({ src: URL_A, duration: 2_000 }),
      audio({ duration: 4_000, fadeOut: 1_000 }),
    ])
    await shot(/^出片 A 镜头 1，/)
    await pick(user, '配乐')

    // 音量 End / Home / 双击归零 / dB 直输与无效 Esc
    slider('音量').focus()
    await user.keyboard('{End}')
    await waitSaved(() => expect(savedAttribute('music-1', 'data-volume')).toBe('3.981072'))
    await user.keyboard('{Home}')
    await waitSaved(() => expect(savedAttribute('music-1', 'data-volume')).toBe('0'))
    fireEvent.doubleClick(track('音量'))
    await waitSaved(() => expect(savedAttribute('music-1', 'data-volume')).toBe('1'))

    await user.click(readout('音量'))
    const volBox = within(inspector()).getByRole('textbox', { name: '音量' })
    await user.clear(volBox)
    await user.type(volBox, '-6{Enter}')
    await waitSaved(() => expect(savedAttribute('music-1', 'data-volume')).toBe('0.501187'))
    await user.click(readout('音量'))
    const badBox = within(inspector()).getByRole('textbox', { name: '音量' })
    await user.clear(badBox)
    await user.type(badBox, '很响{Enter}')
    expect(badBox).toHaveAttribute('aria-invalid', 'true')
    await user.keyboard('{Escape}')
    expect(savedAttribute('music-1', 'data-volume')).toBe('0.501187')

    // 淡入淡出互限 + 循环开关
    await user.click(readout('淡入'))
    const fadeBox = within(inspector()).getByRole('textbox', { name: '淡入' })
    await user.clear(fadeBox)
    await user.type(fadeBox, '10{Enter}')
    await waitSaved(() => expect(savedAttribute('music-1', 'data-fade-in')).toBe('3'))
    await user.click(toggle('循环播放'))
    await waitSaved(() => expect(savedAttribute('music-1', 'loop')).toBe('true'))

    // 视频倍速极限、双击归 1 与 2x 同步截取摘要
    await pick(user, 'A · 镜头 1')
    slider('倍速').focus()
    await user.keyboard('{End}')
    await waitSaved(() => expect(savedAttribute('clip-1', 'data-playback-rate')).toBe('10'))
    fireEvent.doubleClick(track('倍速'))
    await waitSaved(() => expect(savedTag('clip-1')).not.toContain('data-playback-rate'))
    await user.click(readout('倍速'))
    const rateBox = within(inspector()).getByRole('textbox', { name: '倍速' })
    await user.clear(rateBox)
    await user.type(rateBox, '2x{Enter}')
    await waitSaved(() => expect(savedAttribute('clip-1', 'data-playback-rate')).toBe('2'))
    expect(within(inspector()).getByTestId('slip-summary')).toHaveTextContent('0.00 – 4.00s / 6.0s')
  })

  it('保留原声开关禁用/启用声音控件；无声素材禁用开关，不可读素材允许开启', async () => {
    const user = await openWith([
      video({ src: URL_A, duration: 2_000 }),
      video({ id: 'clip-2', src: URL_SILENT, label: '无声', start: 2_000, muted: true }),
      video({ id: 'clip-3', src: URL_UNREADABLE, label: '读不出', start: 4_000, muted: true }),
    ])
    await pick(user, 'A · 镜头 1')
    await user.click(toggle('保留原声'))
    await waitSaved(() => expect(savedAttribute('clip-1', 'muted')).toBe('true'))
    expect(slider('音量')).toHaveAttribute('aria-disabled', 'true')
    expect(slider('倍速')).not.toHaveAttribute('aria-disabled')
    await user.click(toggle('保留原声'))
    await waitSaved(() => expect(savedAttribute('clip-1', 'data-has-audio')).toBe('true'))

    await pick(user, '无声')
    await waitFor(() => expect(toggle('保留原声')).toHaveAttribute('aria-disabled', 'true'))
    await pick(user, '读不出')
    await user.click(toggle('保留原声'))
    await waitSaved(() => expect(savedAttribute('clip-3', 'data-has-audio')).toBe('true'))
  })
})

describe('final-cut 编辑器 · 画面设置与画布选项', () => {
  const trigger = () => screen.getByRole('button', { name: /^画面尺寸/ })
  const openPanel = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(trigger())
    return within(screen.getByRole('dialog', { name: '画面设置' }))
  }
  const savedCanvas = () => {
    const root = /<div [^>]*id="film"[^>]*data-width="(\d+)" data-height="(\d+)"/.exec(savedFilm())
    return root === null ? null : `${root[1]}×${root[2]}`
  }
  const savedRoot = () => /<div [^>]*id="film"[^>]*>/.exec(savedFilm())?.[0] ?? ''

  it('预设尺寸与互换宽高同步预览 size 命令并可撤销；画布底色落盘、参考线不入主文件且弹窗按键隔离', async () => {
    const user = await openWith([video()])
    await previewSettled()
    const previewSize = () =>
      previewPages.latest().commands.findLast((command) => command.type === 'size')
    await waitFor(() => expect(previewSize()).toMatchObject({ width: 720, height: 1280 }))

    // 切 16:9 与撤销
    await user.click((await openPanel(user)).getByRole('radio', { name: '16:9' }))
    await waitFor(() => expect(previewSize()).toMatchObject({ width: 1920, height: 1080 }))
    await waitSaved(() => expect(savedCanvas()).toBe('1920×1080'))
    await user.click(undoButton())
    await waitSaved(() => expect(savedCanvas()).toBe('720×1280'))

    // 互换宽高、底色与参考线
    await user.click((await openPanel(user)).getByRole('button', { name: '互换宽高' }))
    await waitSaved(() => expect(savedCanvas()).toBe('1280×720'))
    const quick = screen.getByRole('button', { name: '参考线' })
    await user.click(quick)
    expect(quick).toHaveAttribute('aria-pressed', 'true')
    const swatches = within((await openPanel(user)).getByRole('group', { name: '画布底色' }))
    await user.click(swatches.getByRole('button', { name: '纯白' }))
    await waitSaved(() => expect(savedRoot()).toContain('style="background-color: #ffffff"'))
    expect(savedFilm()).not.toMatch(/互动区|底部信息遮挡区|九宫格|framing/)

    // 弹窗输入框内按空格/Delete/Enter/Esc 不触发播放、删除或取消选中片段
    const clipBtn = within(row()).getByRole('button', { name: /^选中：A · 镜头 1，/ })
    await user.click(clipBtn)
    const widthBox = (await openPanel(user)).getByRole('textbox', { name: '宽' })
    await user.click(widthBox)
    await user.keyboard(' {Delete}{Enter}{Escape}')
    expect(screen.queryByRole('dialog', { name: '画面设置' })).toBeNull()
    expect(clipBtn).toHaveAttribute('aria-pressed', 'true')
    expect(savedClips()).toHaveLength(1)
  })

  it('无视频工程放进第一段视频自动匹配画幅并保留元素样式，撤销一并回退', async () => {
    const user = await openWith([host()], '', { width: 1920, height: 1080 })
    const hostBefore = savedTag('title-1')
    await user.click(await shot(/^出片 A 镜头 1，/))
    await user.keyboard('{Enter}')
    await waitSaved(() => expect(savedClips()).toHaveLength(1))
    expect(savedCanvas()).toBe('1080×1920')
    expect(savedTag('title-1')).toBe(hostBefore)

    await user.click(undoButton())
    await waitSaved(() => expect(savedClips()).toHaveLength(0))
    expect(savedCanvas()).toBe('1920×1080')
  })
})
