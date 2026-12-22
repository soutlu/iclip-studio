import { parseAutomation } from '@hyperframes/core/audio-automation'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { audio, mainFile, video } from '@/testing/final-cut'
import {
  CONVERSATION,
  URL_A,
  openEditor,
  savedFilm,
  setUpEditorCase,
  shot,
  tearDownEditorCase,
  undoButton,
  waitSaved,
} from '@/testing/final-cut-editor'
import { server } from '@/testing/mocks/server'
import { putMockProjectMain } from '@/testing/mocks/whole-film'

vi.mock('mediabunny', async () => (await import('@/testing/final-cut-media')).mediabunnyMock())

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

  beforeEach(() => {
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
      http.get(url, () => HttpResponse.arrayBuffer(samples.buffer))
    server.use(serve(URL_A, voice), serve(MUSIC, music))
  })

  afterEach(() => vi.unstubAllGlobals())

  it('配乐重叠有声视频时默认开启自动避让、调幅落盘、可关闭', async () => {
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

    await user.click(control('自动避让'))
    await waitFor(() => expect(control('自动避让')).toHaveAttribute('aria-checked', 'true'))
    await typeNumeric(user, '压低幅度', '25%', '50')
    await waitSaved(() => expect(savedCarve('music-1')).toMatchObject({ strength: 0.5 }))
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

  it('裁剪开头时音量关键帧跟着平移并可撤销', async () => {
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
  })

  it('裁人声后重选配乐重新测算避让曲线', async () => {
    const user = await openWith([
      video({ src: URL_A, duration: 2_000 }),
      audio({ duration: 4_000 }),
    ])
    await pick(user, '配乐')
    await waitSaved(() => expect(savedAttribute('music-1', 'data-fx-chain')).toContain('peaking'))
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
