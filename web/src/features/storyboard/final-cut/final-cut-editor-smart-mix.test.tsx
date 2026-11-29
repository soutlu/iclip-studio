import { parseAutomation, sampleAutomationLane } from '@hyperframes/core/audio-automation'
import { parseAudioFxChain } from '@hyperframes/core/audio-fx'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { audio, mainFile, video } from '@/testing/final-cut'
import {
  CONVERSATION,
  URL_A,
  editorRoot,
  openEditor,
  previewPages,
  previewSettled,
  savedFilm,
  setUpEditorCase,
  shot,
  tearDownEditorCase,
  undoButton,
  waitSaved,
} from '@/testing/final-cut-editor'
import { server } from '@/testing/mocks/server'
import { putMockProjectMain } from '@/testing/mocks/whole-film'
import { eqBandsOf, ownEffects, presetOf } from './mix-fx'

vi.mock('mediabunny', async () => (await import('@/testing/final-cut-media')).mediabunnyMock())
vi.setConfig({ testTimeout: 15_000 })

beforeEach(setUpEditorCase)
afterEach(tearDownEditorCase)

describe('final-cut 编辑器 · 属性 · 智能调音', () => {
  const MUSIC = 'https://media.test/audio/music.mp3'
  const inspector = () => screen.getByRole('tabpanel', { name: '属性' })
  const control = (name: string) => within(inspector()).getByRole('switch', { name })
  const pick = (user: ReturnType<typeof userEvent.setup>, label: string) =>
    user.click(screen.getByRole('button', { name: new RegExp(`^选中：${label}，`) }))
  const savedTag = (id: string) =>
    new RegExp(`<[a-z]+ [^>]*\\bid="${id}"[^>]*>`).exec(savedFilm())?.[0] ?? ''
  const savedAttribute = (id: string, name: string) =>
    new RegExp(` ${name}="([^"]*)"`).exec(savedTag(id))?.[1]?.replaceAll('&quot;', '"')
  const savedCarve = (id: string): unknown =>
    JSON.parse(savedAttribute(id, 'data-fx-carve') ?? 'null')
  const fxChain = (id = 'clip-1') =>
    parseAudioFxChain(savedAttribute(id, 'data-fx-chain') ?? '{"version":1,"nodes":[]}')
  const eqGains = () => eqBandsOf(fxChain()).map((band) => band.gain)
  const volumeLane = (id: string) =>
    parseAutomation(savedAttribute(id, 'data-automation') ?? '{"version":1,"lanes":[]}').lanes.find(
      (lane) => lane.target === 'volume',
    )?.points

  const openWith = async (clips: Parameters<typeof mainFile>[0]) => {
    putMockProjectMain(CONVERSATION, mainFile(clips, { width: 720, height: 1280 }))
    const user = userEvent.setup()
    await openEditor()
    return user
  }

  const typeNumeric = async (
    user: ReturnType<typeof userEvent.setup>,
    label: string,
    from: string,
    to: string,
  ) => {
    await user.click(
      within(inspector()).getByRole('button', { name: `${label} ${from}，点击可直接输入` }),
    )
    const box = within(inspector()).getByRole('textbox', { name: label })
    await user.clear(box)
    await user.type(box, `${to}{Enter}`)
  }

  let fetched: string[] = []

  beforeEach(() => {
    fetched = []
    const rate = 48_000
    const voice = Float32Array.from(
      { length: 2 * rate },
      (_, i) => Math.sin((2 * Math.PI * 1_000 * i) / rate) * (i < rate ? 0.03 : 0.3),
    )
    const music = Float32Array.from({ length: 4 * rate }, (_, i) => ((i * 7_919) % 97) / 160 - 0.3)
    vi.stubGlobal(
      'OfflineAudioContext',
      class {
        decodeAudioData(data: ArrayBuffer) {
          return Promise.resolve({ getChannelData: () => new Float32Array(data) })
        }
      },
    )
    const serve = (url: string, samples: Float32Array<ArrayBuffer>) =>
      http.get(url, () => {
        fetched.push(url)
        return HttpResponse.arrayBuffer(samples.buffer)
      })
    server.use(serve(URL_A, voice), serve(MUSIC, music))
  })

  afterEach(() => vi.unstubAllGlobals())

  it('配乐重叠有声视频时默认开启自动避让、调幅落盘，关闭后不再自动开启且音频解码按地址缓存', async () => {
    const user = await openWith([
      video({ src: URL_A, duration: 2_000 }),
      audio({ duration: 4_000 }),
    ])
    await pick(user, '配乐')
    await waitFor(() => expect(control('自动避让')).toHaveAttribute('aria-checked', 'true'))
    await waitSaved(() => expect(savedAttribute('music-1', 'data-fx-chain')).toContain('peaking'))
    expect(savedCarve('music-1')).toEqual({ enabled: true, sources: ['voice'], strength: 0.25 })
    expect(savedAttribute('clip-1', 'data-audio-group')).toBe('voice')
    expect(savedAttribute('music-1', 'data-automation')).toContain('.gain')

    await user.click(control('自动避让'))
    await waitSaved(() => expect(savedCarve('music-1')).toMatchObject({ enabled: false }))
    expect(savedAttribute('music-1', 'data-fx-chain')).toBeUndefined()

    await pick(user, 'A · 镜头 1')
    await pick(user, '配乐')
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(control('自动避让')).toHaveAttribute('aria-checked', 'false')

    await user.click(control('自动避让'))
    await waitFor(() => expect(control('自动避让')).toHaveAttribute('aria-checked', 'true'))
    await typeNumeric(user, '压低幅度', '25%', '50')
    await waitSaved(() => expect(savedCarve('music-1')).toMatchObject({ strength: 0.5 }))
    expect(fetched.toSorted()).toEqual([MUSIC, URL_A])
  })

  it('切换视频角色同步避让来源；人声开关自动平稳音量并可撤销', async () => {
    const user = await openWith([
      video({ src: URL_A, duration: 2_000 }),
      audio({ duration: 4_000 }),
    ])
    await pick(user, '配乐')
    await waitSaved(() => expect(savedAttribute('music-1', 'data-fx-chain')).toContain('peaking'))

    await pick(user, 'A · 镜头 1')
    await user.click(within(inspector()).getByRole('button', { name: '角色：人声' }))
    await user.click(screen.getByRole('menuitemradio', { name: /^音效/ }))
    await waitSaved(() => expect(savedAttribute('clip-1', 'data-audio-group')).toBe('sfx'))

    await pick(user, '配乐')
    await waitSaved(() =>
      expect(savedCarve('music-1')).toEqual({ enabled: true, sources: [], strength: 0.25 }),
    )
    expect(savedAttribute('music-1', 'data-fx-chain')).toBeUndefined()

    // 改回人声并验证自动平稳人声音量开关与撤销
    await pick(user, 'A · 镜头 1')
    await user.click(within(inspector()).getByRole('button', { name: '角色：音效' }))
    await user.click(screen.getByRole('menuitemradio', { name: /^人声/ }))
    await waitSaved(() => expect(savedAttribute('clip-1', 'data-audio-group')).toBe('voice'))
    const leveller = () => control('自动平稳人声音量')
    expect(leveller()).toHaveAttribute('aria-checked', 'false')

    await user.click(leveller())
    await waitSaved(() =>
      expect(savedAttribute('clip-1', 'data-fx-chain')).toContain('"fromLeveller":true'),
    )
    expect(savedAttribute('clip-1', 'data-automation')).toMatch(/"target":"fx\.[^"]+\.gain"/)
    await user.click(undoButton())
    await waitSaved(() => expect(savedTag('clip-1')).not.toContain('data-fx-chain'))
  })

  it('音色预设、均衡热更新预览（不重载）、添加效果与归零均可撤销', async () => {
    const user = await openWith([video({ src: URL_A, duration: 2_000 })])
    await previewSettled()
    await pick(user, 'A · 镜头 1')
    const styleTile = (name: string) =>
      within(within(inspector()).getByRole('radiogroup', { name: '音色风格' })).getByRole('radio', {
        name,
      })

    // 切换预设与更多风格
    await user.click(styleTile('纯净人声'))
    await waitSaved(() => expect(presetOf(fxChain())).toBe('voice-clean'))
    await user.click(within(inspector()).getByRole('button', { name: '更多风格' }))
    await user.click(screen.getByRole('menuitemradio', { name: /^花栗鼠/ }))
    await waitSaved(() => expect(presetOf(fxChain())).toBe('chipmunk'))
    await user.click(undoButton())
    await user.click(undoButton())
    await waitSaved(() => expect(savedTag('clip-1')).not.toContain('data-fx-chain'))

    // 精细调音：调均衡通过 patch 热更新不重载，添加效果与改参数，最后点归零清空
    await previewSettled()
    const loadsBefore = previewPages
      .latest()
      .commands.filter((command) => command.type === 'load').length
    await user.click(within(inspector()).getByRole('button', { name: /^精细调音/ }))
    await typeNumeric(user, '中频 1kHz', '0.0dB', '2')
    await waitSaved(() => expect(eqGains()).toEqual([0, 2, 0]))
    expect(
      previewPages.latest().commands.filter((command) => command.type === 'load'),
    ).toHaveLength(loadsBefore)
    expect(previewPages.latest().commands.some((command) => command.type === 'patch')).toBe(true)

    await user.click(within(inspector()).getByRole('button', { name: /添加效果/ }))
    await user.click(screen.getByRole('menuitem', { name: /^隔门闷音过滤/ }))
    await waitSaved(() =>
      expect(ownEffects(fxChain()).map((node) => node.type)).toEqual(['lowpass']),
    )
    await typeNumeric(user, '保留频率', '8000Hz', '1800')
    await waitSaved(() =>
      expect(ownEffects(fxChain())[0]?.params).toMatchObject({ frequency: 1800 }),
    )
    await user.click(within(inspector()).getByRole('button', { name: '归零' }))
    await waitSaved(() => expect(eqGains()).toEqual([0, 0, 0]))
    expect(ownEffects(fxChain())).toHaveLength(1)
    await user.click(undoButton())
    await waitSaved(() => expect(eqGains()).toEqual([0, 2, 0]))
  })

  it('波形音量关键帧支持开关、时间线键盘调节与删中间点（端点受保护）及重置撤销', async () => {
    const lane = JSON.stringify({
      version: 1,
      lanes: [
        {
          target: 'volume',
          points: [
            { t: 0, v: 1 },
            { t: 1, v: 1 },
            { t: 2, v: 1 },
          ],
        },
      ],
    })
    const user = await openWith([
      video({ src: URL_A, duration: 2_000, automation: lane }),
      audio({ start: 3_000, duration: 2_000, automation: lane }),
    ])
    const shotGroup = () => screen.getByRole('group', { name: /^A · 镜头 1，/ })
    await pick(user, 'A · 镜头 1')
    const points = within(shotGroup()).getAllByRole('slider', { name: /^音量关键帧/ })
    expect(points).toHaveLength(3)

    points[1]?.focus()
    await user.keyboard('{Shift>}{ArrowDown}{/Shift}')
    await waitSaved(() => expect(volumeLane('clip-1')?.[1]?.v).toBeLessThan(0.6))
    // 端点 Delete 不删，中间点 Delete 删掉
    within(shotGroup()).getByRole('slider', { name: '音量关键帧 1' }).focus()
    await user.keyboard('{Delete}')
    within(shotGroup()).getByRole('slider', { name: '音量关键帧 2' }).focus()
    await user.keyboard('{Delete}')
    await waitSaved(() => expect(volumeLane('clip-1')).toHaveLength(2))

    await user.click(within(inspector()).getByRole('button', { name: /^精细调音/ }))
    await user.click(within(inspector()).getByRole('button', { name: '重置' }))
    await waitSaved(() =>
      expect(volumeLane('clip-1')).toEqual([
        { t: 0, v: 1 },
        { t: 2, v: 1 },
      ]),
    )
    await user.click(control('波形音量关键帧'))
    await waitSaved(() => expect(savedTag('clip-1')).not.toContain('data-automation'))
    await user.click(undoButton())
    await waitSaved(() => expect(volumeLane('clip-1')).toHaveLength(2))
  })

  it('裁剪与倍速同步平移缩放音量关键帧并可撤销', async () => {
    const dipped = JSON.stringify({
      version: 1,
      lanes: [
        {
          target: 'volume',
          points: [
            { t: 0, v: 1 },
            { t: 1, v: 0.25 },
            { t: 2, v: 1 },
          ],
        },
      ],
    })
    const user = await openWith([video({ src: URL_A, duration: 2_000, automation: dipped })])
    await shot(/^出片 A 镜头 1，/)
    await pick(user, 'A · 镜头 1')
    within(screen.getByRole('group', { name: '画面 1' }))
      .getByRole('slider', { name: '裁剪开头' })
      .focus()
    await user.keyboard('{ArrowRight}')
    await waitSaved(() =>
      expect(volumeLane('clip-1')).toEqual([
        { t: 0, v: 0.925 },
        { t: 0.9, v: 0.25 },
        { t: 1.9, v: 1 },
      ]),
    )
    await user.click(undoButton())
    await waitSaved(() => expect(savedAttribute('clip-1', 'data-automation')).toBe(dipped))
    await user.click(within(inspector()).getByRole('button', { name: /^倍速 1x，/ }))
    const rateBox = within(inspector()).getByRole('textbox', { name: '倍速' })
    await user.clear(rateBox)
    await user.type(rateBox, '2x{Enter}')
    await waitSaved(() =>
      expect(volumeLane('clip-1')).toEqual([
        { t: 0, v: 1 },
        { t: 0.5, v: 0.25 },
        { t: 1, v: 1 },
      ]),
    )
  })

  it('切开避让配乐拆分曲线；裁人声后重选配乐重新测算避让曲线', async () => {
    const user = await openWith([
      video({ src: URL_A, duration: 2_000 }),
      audio({ duration: 4_000 }),
    ])
    await pick(user, '配乐')
    await waitSaved(() => expect(savedAttribute('music-1', 'data-fx-chain')).toContain('peaking'))
    const whole = parseAutomation(savedAttribute('music-1', 'data-automation') ?? '').lanes
    editorRoot().focus()
    await user.keyboard('{Shift>}{ArrowRight}{/Shift}')
    expect(fireEvent.keyDown(editorRoot(), { key: 's' })).toBe(false)
    await waitSaved(() => expect(savedFilm().match(/<audio /g)).toHaveLength(2))
    const secondId = [...savedFilm().matchAll(/<audio [^>]*\bid="([^"]+)"/g)]
      .map((match) => match[1] ?? '')
      .find((id) => id !== 'music-1')
    const first = parseAutomation(savedAttribute('music-1', 'data-automation') ?? '').lanes
    const second = parseAutomation(savedAttribute(secondId ?? '', 'data-automation') ?? '').lanes
    whole.forEach((lane, index) => {
      expect(first[index]?.points.at(-1)?.t).toBe(1)
      expect(second[index]?.points[0]?.t).toBe(0)
      expect(sampleAutomationLane(second[index] ?? lane, 0.5)).toBeCloseTo(
        sampleAutomationLane(lane, 1.5),
        4,
      )
    })

    const measured = savedAttribute('music-1', 'data-automation')
    await pick(user, 'A · 镜头 1')
    within(screen.getByRole('group', { name: '画面 1' }))
      .getByRole('slider', { name: '裁剪结尾' })
      .focus()
    await user.keyboard('{Shift>}{ArrowLeft}{/Shift}')
    await waitSaved(() => expect(savedTag('clip-1')).toContain('data-duration="1"'))
    const firstMusic = screen.getAllByRole('button', { name: /^选中：配乐，/ })[0]
    if (firstMusic === undefined) throw new Error('应有配乐片段')
    await user.click(firstMusic)
    await waitSaved(() => expect(savedAttribute('music-1', 'data-automation')).not.toBe(measured))
  })
})
