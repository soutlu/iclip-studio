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
  previewPlayer,
  previewSettled,
  savedFilm,
  setUpEditorCase,
  shot,
  tearDownEditorCase,
  toolbar,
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
  const inspector = () => screen.getByRole('tabpanel', { name: '属性' })
  const pick = (user: ReturnType<typeof userEvent.setup>, label: string) =>
    user.click(screen.getByRole('button', { name: new RegExp(`^选中：${label}，`) }))
  const pastDelay = () => new Promise((resolve) => setTimeout(resolve, 400))
  const undoButton = () => within(toolbar()).getByRole('button', { name: '撤销' })
  const savedTag = (id: string) =>
    new RegExp(`<[a-z]+ [^>]*\\bid="${id}"[^>]*>`).exec(savedFilm())?.[0] ?? ''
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

  describe('智能调音', () => {
    const MUSIC = 'https://media.test/audio/music.mp3'
    const TALK = 'https://media.test/audio/talk.mp3'
    const control = (name: string) => within(inspector()).getByRole('switch', { name })
    const carveSwitch = () => control('自动避让')
    const savedAttribute = (id: string, name: string) =>
      new RegExp(` ${name}="([^"]*)"`).exec(savedTag(id))?.[1]?.replaceAll('&quot;', '"')
    const savedCarve = (id: string): unknown =>
      JSON.parse(savedAttribute(id, 'data-fx-carve') ?? 'null')
    const musicClip = () => screen.getByRole('button', { name: /^选中：配乐，/ })
    const typeStrength = async (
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
    // 各素材地址被取了几次
    let fetched: string[] = []

    beforeEach(() => {
      fetched = []
      // 人声：1 kHz 的声音，前一秒轻、后一秒响；配乐：噪声。文件内容直接是解好的采样，离线音频上下文原样读出来
      const rate = 48_000
      const voice = Float32Array.from(
        { length: 2 * rate },
        (_, i) => Math.sin((2 * Math.PI * 1_000 * i) / rate) * (i < rate ? 0.03 : 0.3),
      )
      const music = Float32Array.from(
        { length: 4 * rate },
        (_, i) => ((i * 7_919) % 97) / 160 - 0.3,
      )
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
      server.use(serve(URL_A, voice), serve(TALK, voice), serve(MUSIC, music))
    })

    afterEach(() => vi.unstubAllGlobals())

    it('选中和有声视频重叠的配乐：默认打开，设置和效果链写进配乐，时间线上标「自动避让」；关掉后不再自动打开', async () => {
      const user = await openWith([
        video({ src: URL_A, duration: 2_000 }),
        audio({ duration: 4_000 }),
      ])
      await pick(user, '配乐')
      await waitFor(() => expect(carveSwitch()).toHaveAttribute('aria-checked', 'true'))
      expect(musicClip()).toHaveAccessibleName('选中：配乐，4.0 秒，自动避让')
      expect(within(musicClip()).getByText('自动避让')).toBeVisible()
      await waitSaved(() => expect(savedAttribute('music-1', 'data-fx-chain')).toContain('peaking'))
      // 压人声组：重叠的视频片段一起放进人声组
      expect(savedCarve('music-1')).toEqual({ enabled: true, sources: ['voice'], strength: 0.25 })
      expect(savedAttribute('clip-1', 'data-audio-group')).toBe('voice')
      expect(savedAttribute('music-1', 'data-automation')).toContain('.gain')

      await user.click(carveSwitch())
      await waitSaved(() => expect(savedCarve('music-1')).toMatchObject({ enabled: false }))
      expect(savedAttribute('music-1', 'data-fx-chain')).toBeUndefined()
      expect(musicClip()).toHaveAccessibleName('选中：配乐，4.0 秒')
      await pick(user, 'A · 镜头 1')
      await pick(user, '配乐')
      await pastDelay()
      expect(carveSwitch()).toHaveAttribute('aria-checked', 'false')
      expect(within(inspector()).queryByRole('slider', { name: '压低幅度' })).toBeNull()

      // 再打开，改强度：一个素材地址只读一次声音
      await user.click(carveSwitch())
      await waitFor(() => expect(carveSwitch()).toHaveAttribute('aria-checked', 'true'))
      await typeStrength(user, '压低幅度', '25%', '50')
      await waitSaved(() => expect(savedCarve('music-1')).toMatchObject({ strength: 0.5 }))
      expect(within(inspector()).getByRole('slider', { name: '压低幅度' })).toHaveAttribute(
        'aria-valuetext',
        '50%',
      )
      expect(fetched.toSorted()).toEqual([MUSIC, URL_A])
    })

    it('改角色，压低的名单跟着变：唯一的人声改成音效后，配乐没有人声可压，生成的去掉', async () => {
      const user = await openWith([
        video({ src: URL_A, duration: 2_000 }),
        audio({ duration: 4_000 }),
      ])
      await pick(user, '配乐')
      await waitSaved(() => expect(savedAttribute('music-1', 'data-fx-chain')).toContain('peaking'))

      // 视频片段从人声改成音效：换到音效组，平稳音量换成「同时开启自动平稳音量」
      await pick(user, 'A · 镜头 1')
      expect(control('自动平稳人声音量')).toBeVisible()
      await user.click(within(inspector()).getByRole('button', { name: '角色：人声' }))
      await user.click(screen.getByRole('menuitemradio', { name: /^音效/ }))
      await waitSaved(() => expect(savedAttribute('clip-1', 'data-audio-group')).toBe('sfx'))
      expect(within(inspector()).getByRole('button', { name: '角色：音效' })).toBeVisible()
      expect(carveSwitch()).toHaveAttribute('aria-checked', 'false')
      expect(control('同时开启自动平稳音量')).toHaveAttribute('aria-checked', 'false')

      // 再选中配乐：人声组里没有片段了，名单清空，生成的滤波和曲线去掉
      await pick(user, '配乐')
      await waitSaved(() =>
        expect(savedCarve('music-1')).toEqual({ enabled: true, sources: [], strength: 0.25 }),
      )
      expect(savedAttribute('music-1', 'data-fx-chain')).toBeUndefined()
      expect(savedAttribute('music-1', 'data-automation')).toBeUndefined()

      // 改回人声：重新打开压低时又压它
      await pick(user, 'A · 镜头 1')
      await user.click(within(inspector()).getByRole('button', { name: '角色：音效' }))
      await user.click(screen.getByRole('menuitemradio', { name: /^人声/ }))
      await waitSaved(() => expect(savedAttribute('clip-1', 'data-audio-group')).toBe('voice'))
      await pick(user, '配乐')
      await waitSaved(() => expect(savedAttribute('music-1', 'data-fx-chain')).toContain('peaking'))
      expect(savedCarve('music-1')).toMatchObject({ sources: ['voice'] })
    })

    it('人声开、关自动平稳音量：只有开关，各算一步撤销；不会自动打开', async () => {
      const user = await openWith([video({ src: URL_A, duration: 2_000 })])
      await pick(user, 'A · 镜头 1')
      expect(within(inspector()).getByRole('button', { name: '角色：人声' })).toBeVisible()
      const leveller = () => control('自动平稳人声音量')
      await pastDelay()
      expect(leveller()).toHaveAttribute('aria-checked', 'false')
      expect(savedTag('clip-1')).not.toContain('data-fx-chain')

      await user.click(leveller())
      await waitSaved(() =>
        expect(savedAttribute('clip-1', 'data-fx-chain')).toContain('"fromLeveller":true'),
      )
      expect(savedAttribute('clip-1', 'data-automation')).toMatch(/"target":"fx\.[^"]+\.gain"/)
      expect(leveller()).toHaveAttribute('aria-checked', 'true')
      // 只有开关，没有强度
      expect(within(inspector()).queryByRole('slider', { name: /平稳|强度|幅度/ })).toBeNull()
      expect(savedFilm()).not.toContain('data-fx-leveller')

      await user.click(leveller())
      await waitSaved(() => expect(savedTag('clip-1')).not.toContain('data-fx-chain'))
      expect(savedTag('clip-1')).not.toContain('data-automation')
      expect(leveller()).toHaveAttribute('aria-checked', 'false')
      await user.click(undoButton())
      await waitSaved(() =>
        expect(savedAttribute('clip-1', 'data-fx-chain')).toContain('"fromLeveller":true'),
      )
      expect(leveller()).toHaveAttribute('aria-checked', 'true')
      await user.click(undoButton())
      await waitSaved(() => expect(savedTag('clip-1')).not.toContain('data-fx-chain'))
      // 一个素材地址只读一次声音
      expect(fetched).toEqual([URL_A])
    })

    it('切开一段开着压低的配乐：前半段的曲线只到切点，后半段的从切点起、时间从 0 开始', async () => {
      const user = await openWith([
        video({ src: URL_A, duration: 2_000 }),
        audio({ duration: 4_000 }),
      ])
      await pick(user, '配乐')
      await waitSaved(() => expect(savedAttribute('music-1', 'data-fx-chain')).toContain('peaking'))
      const lanesOf = (id: string) =>
        parseAutomation(savedAttribute(id, 'data-automation') ?? '').lanes
      const whole = lanesOf('music-1')
      expect(whole.length).toBeGreaterThan(0)

      editorRoot().focus()
      await user.keyboard('{Shift>}{ArrowRight}{/Shift}')
      expect(fireEvent.keyDown(editorRoot(), { key: 's' })).toBe(false)
      await waitSaved(() => expect(savedFilm().match(/<audio /g)).toHaveLength(2))
      const secondId = [...savedFilm().matchAll(/<audio [^>]*\bid="([^"]+)"/g)]
        .map((match) => match[1] ?? '')
        .find((id) => id !== 'music-1')
      const first = lanesOf('music-1')
      const second = lanesOf(secondId ?? '')
      whole.forEach((lane, index) => {
        expect(first[index]?.points.at(-1)?.t).toBe(1)
        expect(second[index]?.points[0]?.t).toBe(0)
        for (const t of [0, 0.5, 1, 2.5]) {
          expect(sampleAutomationLane(first[index] ?? lane, Math.min(t, 1))).toBeCloseTo(
            sampleAutomationLane(lane, Math.min(t, 1)),
            4,
          )
          expect(sampleAutomationLane(second[index] ?? lane, t)).toBeCloseTo(
            sampleAutomationLane(lane, 1 + t),
            4,
          )
        }
      })
    })

    it('配乐同时开平稳音量：声音已经很平稳时提示，不写', async () => {
      const user = await openWith([audio({ duration: 4_000 })])
      await pick(user, '配乐')
      await user.click(control('同时开启自动平稳音量'))
      expect(
        (
          await within(screen.getByRole('region', { name: /Notifications/ })).findAllByRole(
            'listitem',
          )
        ).length,
      ).toBeGreaterThan(0)
      await pastDelay()
      expect(control('同时开启自动平稳音量')).toHaveAttribute('aria-checked', 'false')
      expect(savedTag('music-1')).not.toContain('data-fx-chain')
    })

    it('人声开「自动避让」：压人声组里别的人声，不含自己', async () => {
      const user = await openWith([
        video({ src: URL_A, duration: 2_000 }),
        audio({
          id: 'talk',
          label: '对白',
          src: TALK,
          duration: 2_000,
          track: 1,
          audioGroup: 'voice',
        }),
      ])
      await pick(user, 'A · 镜头 1')
      const carve = () => control('自动避让')
      await pastDelay()
      expect(carve()).toHaveAttribute('aria-checked', 'false')
      expect(savedTag('clip-1')).not.toContain('data-fx-carve')

      await user.click(carve())
      await waitSaved(() =>
        expect(savedCarve('clip-1')).toEqual({ enabled: true, sources: ['voice'], strength: 0.25 }),
      )
      expect(savedAttribute('clip-1', 'data-fx-chain')).toContain('"fromCarve":true')
      expect(carve()).toHaveAttribute('aria-checked', 'true')
      // 量的是「对白」，没有拿自己当人声
      expect(fetched.toSorted()).toEqual([TALK, URL_A])
      expect(screen.getByRole('button', { name: /^选中：A · 镜头 1，.*自动避让$/ })).toBeVisible()
    })

    it('自动打开以后撤销：回到没设置过，不会又自动打开', async () => {
      const user = await openWith([
        video({ src: URL_A, duration: 2_000 }),
        audio({ duration: 4_000 }),
      ])
      await pick(user, '配乐')
      await waitSaved(() => expect(savedCarve('music-1')).toMatchObject({ enabled: true }))
      await user.click(undoButton())
      await waitSaved(() => expect(savedCarve('music-1')).toBeNull())
      await pastDelay()
      expect(savedCarve('music-1')).toBeNull()
      expect(carveSwitch()).toHaveAttribute('aria-checked', 'false')
      expect(undoButton()).toHaveAttribute('aria-disabled', 'true')
    })

    it('分离出来的原声是人声，不自动压低；配乐读不出声音时提示，不写', async () => {
      server.use(
        http.get(MUSIC, () => {
          fetched.push(MUSIC)
          return new HttpResponse(null, { status: 404 })
        }),
      )
      const user = await openWith([
        video({ src: URL_A, duration: 2_000, muted: true, link: 'lk-1', syncOrigin: 'lk-1' }),
        audio({
          id: 'orig',
          label: '原声',
          src: URL_A,
          duration: 2_000,
          link: 'lk-1',
          syncOrigin: 'lk-1',
        }),
        audio({ duration: 4_000, track: 1 }),
      ])
      await pick(user, '原声')
      expect(within(inspector()).getByRole('button', { name: '角色：人声' })).toBeVisible()
      expect(within(inspector()).getAllByRole('switch', { name: '自动避让' })).toHaveLength(1)
      expect(control('自动避让')).toHaveAttribute('aria-checked', 'false')
      expect(within(inspector()).queryByRole('slider', { name: '压低幅度' })).toBeNull()
      await pick(user, '配乐')
      expect(
        (
          await within(screen.getByRole('region', { name: /Notifications/ })).findAllByRole(
            'listitem',
          )
        ).length,
      ).toBeGreaterThan(0)
      expect(carveSwitch()).toHaveAttribute('aria-checked', 'false')
      await pastDelay()
      expect(savedTag('music-1')).not.toContain('data-fx-carve')
      // 读失败以后不会一直重试：人声读一次；配乐打开时节拍分析读过一次（失败不重试），压低最多再读一次
      expect(fetched.filter((url) => url === URL_A)).toHaveLength(1)
      expect(fetched.filter((url) => url === MUSIC).length).toBeLessThanOrEqual(2)
    })

    // 音色风格和精细调音：一条用例只做一样，连着做会超过单条用例的时限
    const fxChain = () =>
      parseAudioFxChain(savedAttribute('clip-1', 'data-fx-chain') ?? '{"version":1,"nodes":[]}')
    const styleTile = (name: string) =>
      within(within(inspector()).getByRole('radiogroup', { name: '音色风格' })).getByRole('radio', {
        name,
      })
    const eqGains = () => eqBandsOf(fxChain()).map((band) => band.gain)
    const fineTune = () => within(inspector()).getByRole('button', { name: /^精细调音/ })
    const openVoiceClip = async () => {
      const user = await openWith([video({ src: URL_A, duration: 2_000 })])
      await pick(user, 'A · 镜头 1')
      await pastDelay()
      return user
    }

    it('选预设、从更多风格里换一个：各是一步撤销，链上只有现在这个预设的节点', async () => {
      const user = await openVoiceClip()
      expect(styleTile('原声')).toHaveAttribute('aria-checked', 'true')

      await user.click(styleTile('纯净人声'))
      await waitSaved(() => expect(presetOf(fxChain())).toBe('voice-clean'))
      expect(styleTile('纯净人声')).toHaveAttribute('aria-checked', 'true')
      // 从更多风格里换一个：只剩它的节点，快捷小块的最后一个换成它
      await user.click(within(inspector()).getByRole('button', { name: '更多风格' }))
      await user.click(screen.getByRole('menuitemradio', { name: /^花栗鼠/ }))
      await waitSaved(() => expect(presetOf(fxChain())).toBe('chipmunk'))
      expect(fxChain().nodes.every((node) => node.fromPreset === 'chipmunk')).toBe(true)
      expect(styleTile('花栗鼠')).toHaveAttribute('aria-checked', 'true')

      await user.click(undoButton())
      await waitSaved(() => expect(presetOf(fxChain())).toBe('voice-clean'))
      await user.click(undoButton())
      await waitSaved(() => expect(savedTag('clip-1')).not.toContain('data-fx-chain'))
      expect(styleTile('原声')).toHaveAttribute('aria-checked', 'true')
    })

    it('调一段均衡、双击滑杆归零：各是一步撤销，三段都回到 0 时去掉均衡', async () => {
      const user = await openVoiceClip()
      expect(fineTune()).toHaveAttribute('aria-expanded', 'false')
      expect(fineTune()).toHaveTextContent('默认')
      await user.click(fineTune())
      const curve = within(inspector()).getByTestId('eq-curve')
      expect(curve.closest('svg')).toHaveAttribute('aria-hidden', 'true')
      const flatCurve = curve.getAttribute('d')

      await typeStrength(user, '中频 1kHz', '0.0dB', '2')
      await waitSaved(() => expect(eqGains()).toEqual([0, 2, 0]))
      expect(within(inspector()).getByTestId('eq-curve').getAttribute('d')).not.toBe(flatCurve)
      await user.dblClick(within(inspector()).getByRole('slider', { name: '中频 1kHz' }))
      await waitSaved(() => expect(savedTag('clip-1')).not.toContain('data-fx-chain'))

      await user.click(undoButton())
      await waitSaved(() => expect(eqGains()).toEqual([0, 2, 0]))
      await user.click(undoButton())
      await waitSaved(() => expect(savedTag('clip-1')).not.toContain('data-fx-chain'))
    })

    it('调一段均衡：改动直接打进正在播的预览，不重新加载', async () => {
      const user = await openVoiceClip()
      await previewSettled()
      const loads = () =>
        previewPages.latest().commands.filter((command) => command.type === 'load').length
      const before = loads()
      const player = previewPlayer()
      await user.click(fineTune())

      await typeStrength(user, '中频 1kHz', '0.0dB', '2')
      await waitFor(() =>
        expect(
          player.iframeElement.contentDocument
            ?.querySelector('[data-hf-id="clip-1"]')
            ?.getAttribute('data-fx-chain'),
        ).toContain('peaking'),
      )
      expect(previewPlayer()).toBe(player)
      expect(loads()).toBe(before)
      // 等存完：没存完的保存会落到下一条用例的工程上
      await waitSaved(() => expect(eqGains()).toEqual([0, 2, 0]))
    })

    it('升降调以后点右上「归零」：一起清掉，是一步撤销', async () => {
      const user = await openVoiceClip()
      await user.click(fineTune())
      expect(within(inspector()).queryByRole('button', { name: '归零' })).toBeNull()

      await typeStrength(user, '升降音调', '0半音', '3')
      await waitSaved(() => expect(savedTag('clip-1')).toContain('pitchshift'))
      await user.click(within(inspector()).getByRole('button', { name: '归零' }))
      await waitSaved(() => expect(savedTag('clip-1')).not.toContain('data-fx-chain'))
      expect(within(inspector()).queryByRole('button', { name: '归零' })).toBeNull()

      await user.click(undoButton())
      await waitSaved(() => expect(savedTag('clip-1')).toContain('pitchshift'))
    })

    it('加一个效果再改参数：各是一步撤销，均衡不动，摘要跟着变', async () => {
      const user = await openVoiceClip()
      await user.click(fineTune())
      await typeStrength(user, '低频 200Hz', '0.0dB', '3')
      await waitSaved(() => expect(eqGains()).toEqual([3, 0, 0]))

      await user.click(within(inspector()).getByRole('button', { name: /添加效果/ }))
      await user.click(screen.getByRole('menuitem', { name: /^隔门闷音过滤/ }))
      await waitSaved(() =>
        expect(ownEffects(fxChain()).map((node) => node.type)).toEqual(['lowpass']),
      )
      expect(within(inspector()).getByRole('group', { name: '隔门闷音过滤' })).toBeVisible()
      await typeStrength(user, '保留频率', '8000Hz', '1800')
      await waitSaved(() =>
        expect(ownEffects(fxChain())[0]?.params).toMatchObject({ frequency: 1800 }),
      )
      expect(eqGains()).toEqual([3, 0, 0])
      expect(fineTune()).toHaveTextContent('均衡 · 1 个效果')

      await user.click(undoButton())
      await waitSaved(() =>
        expect(ownEffects(fxChain())[0]?.params).toMatchObject({ frequency: 8000 }),
      )
      await user.click(undoButton())
      await waitSaved(() => expect(ownEffects(fxChain())).toEqual([]))
      expect(eqGains()).toEqual([3, 0, 0])
    })

    const volumeLane = (id: string) =>
      parseAutomation(
        savedAttribute(id, 'data-automation') ?? '{"version":1,"lanes":[]}',
      ).lanes.find((lane) => lane.target === 'volume')?.points

    it('波形音量关键帧：打开加平的一条、关掉去掉曲线，各算一步撤销；开没开从文件里读', async () => {
      const user = await openWith([video({ src: URL_A, duration: 2_000 })])
      await pick(user, 'A · 镜头 1')
      await pastDelay()
      await user.click(within(inspector()).getByRole('button', { name: /^精细调音/ }))
      const toggle = () => control('波形音量关键帧')
      expect(toggle()).toHaveAttribute('aria-checked', 'false')
      expect(within(inspector()).queryByRole('button', { name: '重置' })).toBeNull()

      await user.click(toggle())
      await waitSaved(() =>
        expect(volumeLane('clip-1')).toEqual([
          { t: 0, v: 1 },
          { t: 2, v: 1 },
        ]),
      )
      expect(toggle()).toHaveAttribute('aria-checked', 'true')
      // 视频片段上不写字：时间线上看得到的是选中片段上那条能拖的曲线
      expect(
        within(screen.getByRole('group', { name: /^A · 镜头 1，/ })).getByRole('group', {
          name: '音量关键帧',
        }),
      ).toBeVisible()
      expect(within(inspector()).getByRole('button', { name: /^精细调音/ })).toHaveTextContent(
        '关键帧',
      )

      await user.click(toggle())
      await waitSaved(() => expect(savedTag('clip-1')).not.toContain('data-automation'))
      expect(toggle()).toHaveAttribute('aria-checked', 'false')

      await user.click(undoButton())
      await waitSaved(() => expect(volumeLane('clip-1')?.[0]?.v).toBe(1))
      expect(toggle()).toHaveAttribute('aria-checked', 'true')
      await user.click(undoButton())
      await waitSaved(() => expect(savedTag('clip-1')).not.toContain('data-automation'))
      expect(toggle()).toHaveAttribute('aria-checked', 'false')
    })

    it('波形音量关键帧的「重置」：调过的曲线换回平的一条，算一步撤销', async () => {
      const dipped = JSON.stringify({
        version: 1,
        lanes: [
          {
            target: 'volume',
            points: [
              { t: 0, v: 0.5 },
              { t: 2, v: 1 },
            ],
          },
        ],
      })
      const user = await openWith([video({ src: URL_A, duration: 2_000, automation: dipped })])
      await pick(user, 'A · 镜头 1')
      await pastDelay()
      await user.click(within(inspector()).getByRole('button', { name: /^精细调音/ }))
      expect(control('波形音量关键帧')).toHaveAttribute('aria-checked', 'true')

      await user.click(within(inspector()).getByRole('button', { name: '重置' }))
      await waitSaved(() =>
        expect(volumeLane('clip-1')).toEqual([
          { t: 0, v: 1 },
          { t: 2, v: 1 },
        ]),
      )
      await user.click(undoButton())
      await waitSaved(() => expect(volumeLane('clip-1')?.[0]?.v).toBe(0.5))
    })

    it('时间线上的音量关键帧：没选中的片段只画线、改不了；选中后每个点是滑杆，方向键调音量、Delete 删中间的点，各一步撤销', async () => {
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
      const music = () => screen.getByRole('group', { name: /^配乐，/ })
      const shot = () => screen.getByRole('group', { name: /^A · 镜头 1，/ })
      expect(within(music()).getByTestId('volume-envelope')).toBeInTheDocument()
      expect(within(music()).queryAllByRole('slider', { name: /^音量关键帧/ })).toEqual([])
      expect(within(music()).queryByTestId('volume-envelope-line')).toBeNull()

      await pick(user, 'A · 镜头 1')
      expect(within(music()).queryAllByRole('slider', { name: /^音量关键帧/ })).toEqual([])
      const points = within(shot()).getAllByRole('slider', { name: /^音量关键帧/ })
      expect(points).toHaveLength(3)
      expect(points[1]).toHaveAttribute('aria-valuetext', '0.0 dB，第 1.0 秒')

      points[1]?.focus()
      await user.keyboard('{Shift>}{ArrowDown}{/Shift}')
      await waitSaved(() => expect(volumeLane('clip-1')?.[1]?.v).toBeLessThan(0.6))
      expect(volumeLane('clip-1')?.[1]?.t).toBe(1)
      expect(within(shot()).getByRole('slider', { name: '音量关键帧 2' })).toHaveFocus()
      // 两头的点按 Delete 不删，片段也还在
      within(shot()).getByRole('slider', { name: '音量关键帧 1' }).focus()
      await user.keyboard('{Delete}')
      within(shot()).getByRole('slider', { name: '音量关键帧 2' }).focus()
      await user.keyboard('{Delete}')
      await waitSaved(() => expect(volumeLane('clip-1')).toHaveLength(2))
      expect(savedTag('clip-1')).toContain('<video')
      // 别的片段的曲线没动
      expect(volumeLane('music-1')).toHaveLength(3)

      await user.click(undoButton())
      await waitSaved(() => expect(volumeLane('clip-1')).toHaveLength(3))
      await user.click(undoButton())
      await waitSaved(() => expect(volumeLane('clip-1')?.[1]?.v).toBe(1))
    })

    describe('曲线跟着编辑走', () => {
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
      const timedClip = (start: string, mediaStart: string) =>
        new RegExp(`data-start="${start}"[^>]* data-media-start="${mediaStart}"`)

      it('在时间线上裁左边：音量关键帧跟着平移，0 秒上补原曲线在那里的值；撤销一步都回去', async () => {
        const user = await openWith([video({ src: URL_A, duration: 2_000, automation: dipped })])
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
        expect(savedTag('clip-1')).toMatch(timedClip('0.1', '0.1'))

        await user.click(undoButton())
        await waitSaved(() => expect(savedTag('clip-1')).toMatch(timedClip('0', '0')))
        expect(savedAttribute('clip-1', 'data-automation')).toBe(dipped)
        expect(undoButton()).toHaveAttribute('aria-disabled', 'true')
      })

      it('改成 2 倍速：音量关键帧按比例压到一半的时间', async () => {
        const user = await openWith([video({ src: URL_A, duration: 2_000, automation: dipped })])
        await shot(/^出片 A 镜头 1，/)
        await pick(user, 'A · 镜头 1')
        await user.click(within(inspector()).getByRole('button', { name: /^倍速 1x，/ }))
        const box = within(inspector()).getByRole('textbox', { name: '倍速' })
        await user.clear(box)
        await user.type(box, '2x{Enter}')
        await waitSaved(() =>
          expect(volumeLane('clip-1')).toEqual([
            { t: 0, v: 1 },
            { t: 0.5, v: 0.25 },
            { t: 1, v: 1 },
          ]),
        )
        expect(savedAttribute('clip-1', 'data-playback-rate')).toBe('2')
      })

      it('「原片截取」里把入点往前挪：平稳音量的曲线跟着内容往后移', async () => {
        // 声音换成噪声：选中着时按新的入点重量，量出来已经平稳，不写，留下的就是跟着挪的曲线
        server.use(
          http.get(URL_A, () =>
            HttpResponse.arrayBuffer(
              Float32Array.from({ length: 4 * 48_000 }, (_, i) => ((i * 7_919) % 97) / 160 - 0.3)
                .buffer,
            ),
          ),
        )
        const chain = JSON.stringify({
          version: 1,
          nodes: [{ type: 'gain', id: 'n1', enabled: true, fromLeveller: true, params: {} }],
        })
        const levelled = JSON.stringify({
          version: 1,
          lanes: [
            {
              target: 'fx.n1.gain',
              points: [
                { t: 0, v: 0 },
                { t: 1, v: 6 },
                { t: 2, v: 0 },
              ],
            },
          ],
        })
        const user = await openWith([
          video({
            src: URL_A,
            duration: 2_000,
            mediaStart: 1_000,
            fxChain: chain,
            automation: levelled,
          }),
        ])
        await shot(/^出片 A 镜头 1，/)
        await pick(user, 'A · 镜头 1')
        expect(control('自动平稳人声音量')).toHaveAttribute('aria-checked', 'true')
        await waitFor(() =>
          expect(within(inspector()).getByTestId('slip-summary')).toHaveTextContent('1.00 – 3.00s'),
        )
        within(inspector()).getByRole('slider', { name: '裁剪开头' }).focus()
        await user.keyboard('{ArrowLeft}')
        await waitSaved(() => expect(savedTag('clip-1')).toMatch(timedClip('0', '0.9')))
        expect(
          parseAutomation(savedAttribute('clip-1', 'data-automation') ?? '').lanes[0]?.points,
        ).toEqual([
          { t: 0.1, v: 0 },
          { t: 1.1, v: 6 },
          { t: 2.1, v: 0 },
        ])
      })

      /** 视频 0–2 秒、配乐 0–4 秒：选中配乐默认打开压低，量好写进去；答复那时配乐的曲线。 */
      const carvedMusic = async () => {
        const user = await openWith([
          video({ src: URL_A, duration: 2_000 }),
          audio({ duration: 4_000 }),
        ])
        await pick(user, '配乐')
        await waitSaved(() =>
          expect(savedAttribute('music-1', 'data-fx-chain')).toContain('peaking'),
        )
        return { user, measured: savedAttribute('music-1', 'data-automation') }
      }
      /**
       * 选中视频片段，在时间线上把它的结尾裁掉 1 秒（人声变了，不是整体挪动，压低不能靠平移跟上）；等存好。
       * 量和写都在同一批微任务里做完，存下来的就是这一步以后的样子。
       */
      const trimVoice = async (user: ReturnType<typeof userEvent.setup>) => {
        await pick(user, 'A · 镜头 1')
        within(screen.getByRole('group', { name: '画面 1' }))
          .getByRole('slider', { name: '裁剪结尾' })
          .focus()
        await user.keyboard('{Shift>}{ArrowLeft}{/Shift}')
        await waitSaved(() => expect(savedTag('clip-1')).toContain('data-duration="1"'))
      }
      const redoButton = () => within(toolbar()).getByRole('button', { name: '重做' })
      // 让选中以后的分析（声音已经读过，都在微任务里）做完
      const settled = () => new Promise((resolve) => setTimeout(resolve, 0))

      it('裁了人声以后再选中配乐：按人声现在的样子重新量压低，写进去；没选中时不重量', async () => {
        const { user, measured } = await carvedMusic()
        await trimVoice(user)
        expect(savedAttribute('music-1', 'data-automation')).toBe(measured)

        await pick(user, '配乐')
        await waitSaved(() =>
          expect(savedAttribute('music-1', 'data-automation')).not.toBe(measured),
        )
        expect(savedCarve('music-1')).toEqual({ enabled: true, sources: ['voice'], strength: 0.25 })
      })

      it('撤销掉重新量的那一步以后，同样的人声再选中配乐不再重量', async () => {
        const { user, measured } = await carvedMusic()
        await trimVoice(user)
        await pick(user, '配乐')
        await waitSaved(() =>
          expect(savedAttribute('music-1', 'data-automation')).not.toBe(measured),
        )
        await user.click(undoButton())
        expect(redoButton()).not.toHaveAttribute('aria-disabled', 'true')

        // 重量过就会多一步、把重做清掉
        await pick(user, 'A · 镜头 1')
        await pick(user, '配乐')
        await settled()
        expect(redoButton()).not.toHaveAttribute('aria-disabled', 'true')
        await waitSaved(() => expect(savedAttribute('music-1', 'data-automation')).toBe(measured))
      })

      it('人声改回原样时重量出来和原来一样：不写，重做还在', async () => {
        const { user, measured } = await carvedMusic()
        await trimVoice(user)
        await pick(user, '配乐')
        await waitSaved(() =>
          expect(savedAttribute('music-1', 'data-automation')).not.toBe(measured),
        )
        // 撤销重量、再撤销裁剪：选中着的配乐按人声原来的样子重量，结果和原来一样
        await user.click(undoButton())
        await user.click(undoButton())
        await settled()
        expect(redoButton()).not.toHaveAttribute('aria-disabled', 'true')
        await waitSaved(() => expect(savedTag('clip-1')).toContain('data-duration="2"'))
        expect(savedAttribute('music-1', 'data-automation')).toBe(measured)
      })

      it('人声改回原样时确实重量过：重做裁剪以后又和上次量的不一样，再重量一次', async () => {
        const { user, measured } = await carvedMusic()
        await trimVoice(user)
        await pick(user, '配乐')
        await waitSaved(() =>
          expect(savedAttribute('music-1', 'data-automation')).not.toBe(measured),
        )
        await user.click(undoButton())
        await user.click(undoButton())
        await settled()
        // 没按原样重量的话，记着的还是裁过的人声，重做以后不会再量
        await user.click(redoButton())
        await waitSaved(() =>
          expect(savedAttribute('music-1', 'data-automation')).not.toBe(measured),
        )
        expect(savedTag('clip-1')).toContain('data-duration="1"')
      })

      it('配乐和它压的人声一起选中、整体拖动：存下的压低曲线不变', async () => {
        const carve = JSON.stringify({ enabled: true, sources: ['voice'], strength: 0.25 })
        const chain = JSON.stringify({
          version: 1,
          nodes: [{ type: 'gain', id: 'n1', enabled: true, fromCarve: true, params: {} }],
        })
        const ducked = JSON.stringify({
          version: 1,
          lanes: [
            {
              target: 'fx.n1.gain',
              points: [
                { t: 0, v: 0 },
                { t: 1, v: -6 },
                { t: 2, v: 0 },
              ],
            },
          ],
        })
        const user = await openWith([
          video({ src: URL_A, duration: 2_000, audioGroup: 'voice' }),
          audio({ duration: 4_000, fxCarve: carve, fxChain: chain, automation: ducked }),
        ])
        await pick(user, 'A · 镜头 1')
        await user.keyboard('{Shift>}')
        await pick(user, '配乐')
        await user.keyboard('{/Shift}')
        // 拖视频片段 1 秒（测试里一秒 100 像素），选中的两段一起挪
        const body = screen.getByRole('button', { name: /^选中：A · 镜头 1，/ })
        fireEvent.pointerDown(body, { button: 0, pointerId: 1, clientX: 10, clientY: 50 })
        fireEvent.pointerMove(body, { pointerId: 1, clientX: 110, clientY: 50 })
        fireEvent.pointerUp(body, { pointerId: 1, clientX: 110, clientY: 50 })
        await waitSaved(() => expect(savedTag('music-1')).toContain('data-start="1"'))
        expect(savedTag('clip-1')).toContain('data-start="1"')
        expect(savedAttribute('music-1', 'data-automation')).toBe(ducked)
      })
    })
  })
})
