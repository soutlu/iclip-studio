import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { audio, video } from '@/testing/final-cut'
import {
  DUB_URL,
  EN_FILE,
  ORIGINAL_B,
  SPEECH_URL,
  captionRow,
  dubWithOriginal,
  inspectDub,
  inspectorVoice,
  languages,
  lastSpeeches,
  legacyDub,
  lineChip,
  modeButton,
  openDubbing as open,
  panel,
  pickDefault,
  pickLineVoice,
  popVoices,
  savedDubs,
  savedModes,
  savedRecords,
  serveDubbings,
  sideTabs,
  voiceButton,
} from '@/testing/final-cut-dubbing'
import {
  CONVERSATION,
  TAKE_A,
  TAKE_B,
  URL_A,
  openEditor,
  previewSettled,
  putFilm,
  savedFilm,
  savedSceneLines,
  sceneLine,
  setUpEditorCase,
  shot,
  tearDownEditorCase,
  toolbar,
  undoButton,
  waitSaved,
} from '@/testing/final-cut-editor'
import { makeGenerationJob } from '@/testing/generation-job'
import { addMockReferenceAudio, resetMockReferenceAudios } from '@/testing/mocks/reference-audios'
import { server } from '@/testing/mocks/server'
import { putMockWorkspaceFile } from '@/testing/mocks/workspace'
import type { GenerationJob } from '../storyboard.api'
import type { FilmClip } from './composition/film'

vi.mock('mediabunny', async () => (await import('@/testing/final-cut-media')).mediabunnyMock())

vi.setConfig({ testTimeout: 15_000 })

beforeEach(setUpEditorCase)
afterEach(tearDownEditorCase)

describe('final-cut 编辑器 · 单句音色与属性配音', () => {
  it('各句的音色按钮：原声时没有；配音时跟随默认的是「音色」，点了弹「选择本句音色」，最上面「跟随默认（原片音色）| 原片音色 | 不配音」，跟随的按下，列表里没有打「当前」的', async () => {
    resetMockReferenceAudios([])
    addMockReferenceAudio({ title: 'Emma', locale: 'en' })
    const user = await open()
    serveDubbings()
    expect(within(captionRow(0)).queryByRole('button', { name: /^本句音色：/ })).toBeNull()

    await dubWithOriginal(user)
    expect(lineChip(0)).toHaveAccessibleName('本句音色：跟随默认')
    expect(lineChip(0)).toHaveTextContent('音色')
    // 选音色只记下：还没翻的 d4、手动加的 e5 也能选
    expect(lineChip(1)).not.toHaveAttribute('aria-disabled')
    expect(lineChip(4)).not.toHaveAttribute('aria-disabled')

    await user.click(lineChip(2))
    const pop = within(await screen.findByRole('dialog', { name: '选择本句音色' }))
    const modes = within(pop.getByRole('radiogroup', { name: '本句音色' }))
    expect(modes.getAllByRole('radio').map((radio) => radio.textContent)).toEqual([
      '跟随默认（原片音色）',
      '原片音色',
      '不配音',
    ])
    expect(modes.getByRole('radio', { name: /^跟随默认/ })).toBeChecked()
    await waitFor(() => expect(popVoices('选择本句音色')).toEqual(['Emma']))
    expect(pop.queryByText('当前')).toBeNull()
    // 浮层没有「原片音色」那一行：单句的原片音色在最上面一排
    expect(pop.queryByRole('button', { name: /^原片音色，/ })).toBeNull()
  })

  it('给一句选资料库的音色：只记下、不发起，这句过期；「重配 1 句」只发这一句（带上限和这个音色），配好后换掉这句的配音、别的句子不动；撤销一步回到配之前', async () => {
    resetMockReferenceAudios([])
    const emma = addMockReferenceAudio({ title: 'Emma', locale: 'en' })
    const user = await open()
    const sent = serveDubbings()
    await dubWithOriginal(user)
    const before = savedDubs()

    await pickLineVoice(user, 0, 'Emma')
    const chosen = `{"en":{"mode":"dub","voice":null,"lines":{"cap-a1":{"voice":"${emma}"}}}}`
    await waitSaved(() => expect(savedModes()).toBe(chosen))
    expect(sent).toHaveLength(2)
    expect(lineChip(0)).toHaveAccessibleName('本句音色：Emma')
    expect(lineChip(0)).toHaveTextContent('Emma')
    // 这句过期：行里常驻琥珀色「重配」
    expect(within(captionRow(0)).getByRole('button', { name: '重配' })).toBeVisible()

    await user.click(voiceButton('重配 1 句'))
    await waitFor(() => expect(sent).toHaveLength(3))
    expect(sent[2]).toEqual({
      conversationId: CONVERSATION,
      sourceJobId: TAKE_A,
      locale: 'en',
      lines: [{ startMs: 0, endMs: 1_000, text: 'A one', slotEndMs: 2_500 }],
      reference: { kind: 'reference_audio', referenceId: emma },
    })
    await waitSaved(() =>
      expect(savedRecords().find((record) => record.caption === 'cap-a1')?.voice).toBe(emma),
    )
    expect(savedDubs().map((dub) => dub.caption)).toEqual(['cap-a1', 'cap-b2', 'cap-c3'])
    expect(lineChip(2)).toHaveAccessibleName('本句音色：跟随默认')
    expect(voiceButton('重新生成')).toBeVisible()

    await user.click(undoButton())
    await waitSaved(() => expect(savedDubs()).toEqual(before))
    expect(savedModes()).toBe(chosen)
  })

  it('给一句选「不配音」：不发起，删掉这句的配音、记下选择，一步撤销都回去；删掉这句字幕时选择一起去掉，撤销时一起回来', async () => {
    const user = await open()
    const sent = serveDubbings()
    await dubWithOriginal(user)
    const unvoiced = '{"en":{"mode":"dub","voice":null,"lines":{"cap-b2":{"dub":false}}}}'

    await pickLineVoice(user, 2, '不配音')
    await waitSaved(() =>
      expect(savedDubs().map((dub) => dub.caption)).toEqual(['cap-a1', 'cap-c3']),
    )
    expect(savedModes()).toBe(unvoiced)
    expect(sent).toHaveLength(2)
    expect(lineChip(2)).toHaveAccessibleName('本句音色：不配音')
    expect(lineChip(2)).toHaveTextContent('不配音')
    await user.click(undoButton())
    await waitSaved(() => expect(savedDubs()).toHaveLength(3))
    expect(savedModes()).toBe('{"en":{"mode":"dub","voice":null}}')

    await user.click(within(toolbar()).getByRole('button', { name: '重做' }))
    await waitSaved(() => expect(savedModes()).toBe(unvoiced))
    await user.click(within(captionRow(2)).getByRole('button', { name: /^删除 / }))
    await waitSaved(() => expect(savedModes()).toBe('{"en":{"mode":"dub","voice":null}}'))
    await user.click(undoButton())
    await waitSaved(() => expect(savedModes()).toBe(unvoiced))
  })

  /**
   * 第二句 d4 翻了、选了不配音，第一句 a1 已有一个 English 配音片段（0–2 秒，占过了 d4 的开始）；打开以后给 d4
   * 选回跟随整体音色（只记下），再点「重配 1 句」。
   */
  const voiceSkippedLine = async () => {
    const user = await open(
      { cap_a1: 'A one', cap_d4: 'D four', cap_b2: 'B two', cap_c3: 'C three' },
      {
        dubs: [
          audio({
            id: 'dub-a1',
            label: '配音 · A one',
            src: DUB_URL(TAKE_A),
            duration: 2_000,
            dub: legacyDub('en', 'cap-a1'),
          }),
        ],
        modes: '{"en":{"mode":"dub","voice":null,"lines":{"cap-d4":{"dub":false}}}}',
      },
    )
    const sent = serveDubbings()
    await pickLineVoice(user, 1, '跟随默认')
    await waitSaved(() => expect(savedModes()).toBe('{"en":{"mode":"dub","voice":null}}'))
    expect(sent).toEqual([])
    // a1 的配音片段没有记录（老的），不算过期；b2、c3 还没配，d4 改回了配音：都待处理
    await user.click(voiceButton('重配 3 句'))
    await waitFor(() => expect(sent).toHaveLength(2))
    return user
  }

  it('不配音的一句改回配音、配好以后：前一句的配音收短到它的开始、标成截短，两个片段在同一条配音行', async () => {
    await voiceSkippedLine()
    await waitSaved(() =>
      expect(
        savedDubs()
          .filter((dub) => ['cap-a1', 'cap-d4'].includes(dub.caption ?? ''))
          .map(({ caption, start, duration, trimmed }) => ({
            caption,
            start,
            duration,
            trimmed,
          })),
      ).toEqual([
        { caption: 'cap-a1', start: 0, duration: 1.2, trimmed: true },
        // 下一句 b2 在素材里从 2.5 秒开始，但前半段只到 2 秒
        { caption: 'cap-d4', start: 1.2, duration: 0.8, trimmed: true },
      ]),
    )
    expect(screen.queryByRole('group', { name: '配音 2' })).toBeNull()
    expect(
      within(screen.getByRole('group', { name: '配音' })).getAllByRole('group', {
        name: /^配音 · /,
      }),
    ).toHaveLength(4)
  })

  it('不配音的一句改回配音、配好以后撤销一次：回到配之前，前一句的配音照原样', async () => {
    const user = await voiceSkippedLine()
    await waitSaved(() => expect(savedDubs()).toHaveLength(4))
    await user.click(undoButton())
    await waitSaved(() =>
      expect(savedDubs()).toEqual([
        {
          caption: 'cap-a1',
          locale: 'en',
          start: 0,
          duration: 2,
          mediaStart: 0,
          rate: null,
          src: DUB_URL(TAKE_A),
          trimmed: false,
        },
      ]),
    )
    expect(savedModes()).toBe('{"en":{"mode":"dub","voice":null}}')
  })

  it('有句子单独选过时：换默认音色只让跟着它的句子过期，「重配 N 句」只配它们；「重新生成」各用各的音色，不配音的不配', async () => {
    resetMockReferenceAudios([])
    const emma = addMockReferenceAudio({ title: 'Emma', locale: 'en' })
    const user = await open()
    const sent = serveDubbings()
    await dubWithOriginal(user)
    await pickLineVoice(user, 2, '不配音')
    await waitSaved(() => expect(savedDubs()).toHaveLength(2))
    // c3 本来就是原片音色、有配音：只记下它自己选了原片音色，不过期
    await pickLineVoice(user, 3, '原片音色')
    await waitSaved(() => expect(savedModes()).toContain('"cap-c3":{"voice":null}'))

    // 跟着默认音色的 a1 过期，e5 有了库音色要配；b2 不配音，a1 后面没有要配的素材片句子，不写上限
    await pickDefault(user, 'Emma')
    await waitSaved(() =>
      expect(JSON.parse(savedModes() ?? 'null')).toEqual({
        en: {
          mode: 'dub',
          voice: emma,
          lines: { 'cap-b2': { dub: false }, 'cap-c3': { voice: null } },
        },
      }),
    )
    expect(sent).toHaveLength(2)
    await user.click(voiceButton('重配 2 句'))
    await waitFor(() => expect(sent).toHaveLength(3))
    expect(sent[2]).toMatchObject({
      sourceJobId: TAKE_A,
      reference: { kind: 'reference_audio', referenceId: emma },
    })
    expect(sent[2]?.lines).toEqual([{ startMs: 0, endMs: 1_000, text: 'A one' }])
    await waitFor(() => expect(lastSpeeches.map((body) => body.text)).toEqual(['E five']))
    await waitSaved(() => expect(savedDubs()).toHaveLength(3))

    await user.click(voiceButton('重新生成'))
    await waitFor(() => expect(sent).toHaveLength(5))
    expect(
      sent
        .slice(3)
        .map(({ sourceJobId, lines, reference }) => ({ sourceJobId, lines, reference }))
        .toSorted((left, right) => left.sourceJobId.localeCompare(right.sourceJobId)),
    ).toEqual(
      [
        {
          sourceJobId: TAKE_A,
          lines: [{ startMs: 0, endMs: 1_000, text: 'A one' }],
          reference: { kind: 'reference_audio', referenceId: emma },
        },
        {
          sourceJobId: TAKE_B,
          lines: [{ startMs: 900, endMs: 1_900, text: 'C three' }],
          reference: ORIGINAL_B,
        },
      ].toSorted((left, right) => left.sourceJobId.localeCompare(right.sourceJobId)),
    )
    await waitFor(() => expect(lastSpeeches).toHaveLength(2))
    await waitSaved(() =>
      expect(savedDubs().map((dub) => dub.caption)).toEqual(['cap-a1', 'cap-c3', 'cap-e5']),
    )
  })

  it('给一句选的音色和它现在用的一样：只改记着的选择，不过期，一步撤销', async () => {
    resetMockReferenceAudios([])
    const emma = addMockReferenceAudio({ title: 'Emma', locale: 'en' })
    const user = await open()
    const sent = serveDubbings()
    await user.click(modeButton('配音'))
    await pickDefault(user, 'Emma')
    await user.click(voiceButton('生成配音'))
    const following = `{"en":{"mode":"dub","voice":"${emma}"}}`
    await waitSaved(() => expect(savedDubs()).toHaveLength(4))
    const dubs = savedDubs()

    await pickLineVoice(user, 0, 'Emma')
    const own = `{"en":{"mode":"dub","voice":"${emma}","lines":{"cap-a1":{"voice":"${emma}"}}}}`
    await waitSaved(() => expect(savedModes()).toBe(own))
    expect(lineChip(0)).toHaveAccessibleName('本句音色：Emma')
    expect(voiceButton('重新生成')).toBeVisible()
    await pickLineVoice(user, 0, '跟随默认')
    await waitSaved(() => expect(savedModes()).toBe(following))
    expect(lineChip(0)).toHaveAccessibleName('本句音色：跟随默认')
    await user.click(undoButton())
    await waitSaved(() => expect(savedModes()).toBe(own))
    expect(sent).toHaveLength(2)
    expect(savedDubs()).toEqual(dubs)
  })

  it('合成中：主按钮换成转圈和还剩几句、不能点，合成中的句子各一个小转圈；各句照样能选音色（只记下）；结束后「重新生成」又能点', async () => {
    const user = await open()
    serveDubbings()
    await dubWithOriginal(user)
    let release = () => {}
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    let posted = 0
    server.use(
      http.post('*/api/generations/dubbings', async () => {
        posted += 1
        await held
        return HttpResponse.json({ detail: '配音没有开通，暂时不能配音' }, { status: 422 })
      }),
    )

    await user.click(voiceButton('重新生成'))
    expect(
      await within(panel()).findByRole('status', { name: '正在生成配音，还剩 3 句' }),
    ).toHaveTextContent(/还剩 3 句/)
    expect(within(panel()).queryByRole('button', { name: '重新生成' })).toBeNull()
    expect(within(captionRow(0)).getByRole('img', { name: '本句配音合成中' })).toBeVisible()
    expect(posted).toBe(2)
    await pickLineVoice(user, 0, '不配音')
    await waitSaved(() => expect(savedModes()).toContain('"cap-a1":{"dub":false}'))
    expect(posted).toBe(2)

    release()
    await waitFor(() => expect(voiceButton('重新生成')).not.toHaveAttribute('aria-disabled'))
  })

  it('单句试听：点「试听本句配音」放这句的配音片段（从它在音轨里的起点、按它的倍速），行内展开进度条，再点暂停', async () => {
    const played: { src: string | null; at: number; rate: number }[] = []
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(function (
      this: HTMLMediaElement,
    ) {
      played.push({ src: this.getAttribute('src'), at: this.currentTime, rate: this.playbackRate })
      return Promise.resolve()
    })
    const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
    const user = await open()
    serveDubbings()
    await dubWithOriginal(user)

    // c3：音轨里从 0.9 秒起、2 倍速
    await user.click(within(captionRow(3)).getByRole('button', { name: '试听本句配音' }))
    expect(played).toEqual([{ src: DUB_URL(TAKE_B), at: 0.9, rate: 2 }])
    expect(within(captionRow(3)).getByRole('slider', { name: /^本句配音播放进度/ })).toBeVisible()
    await user.click(within(captionRow(3)).getByRole('button', { name: '暂停本句配音试听' }))
    expect(pause).toHaveBeenCalled()
    expect(within(captionRow(3)).getByRole('button', { name: '试听本句配音' })).toBeVisible()

    // 试听着切到原文：这句的配音不在列表里了，停下
    await user.click(within(captionRow(3)).getByRole('button', { name: '试听本句配音' }))
    pause.mockClear()
    await user.click(within(languages()).getByRole('radio', { name: '原文' }))
    await waitFor(() => expect(pause).toHaveBeenCalled())
  })

  it('单句浮层选资料库的音色：只记下、收起，行里常驻写着音色名；「重配 1 句」只配这一句', async () => {
    resetMockReferenceAudios([])
    const klaus = addMockReferenceAudio({ title: 'Klaus', locale: 'de' })
    const user = await open()
    const sent = serveDubbings()
    await dubWithOriginal(user)

    await pickLineVoice(user, 0, 'Klaus')
    await waitSaved(() =>
      expect(savedModes()).toBe(
        `{"en":{"mode":"dub","voice":null,"lines":{"cap-a1":{"voice":"${klaus}"}}}}`,
      ),
    )
    expect(sent).toHaveLength(2)
    expect(lineChip(0)).toHaveTextContent('Klaus')
    expect(lineChip(2)).toHaveAccessibleName('本句音色：跟随默认')

    await user.click(voiceButton('重配 1 句'))
    await waitFor(() => expect(sent).toHaveLength(3))
    expect(sent[2]).toMatchObject({
      sourceJobId: TAKE_A,
      lines: [{ startMs: 0, endMs: 1_000, text: 'A one', slotEndMs: 2_500 }],
      reference: { kind: 'reference_audio', referenceId: klaus },
    })
    await waitSaved(() =>
      expect(savedRecords().find((record) => record.caption === 'cap-a1')?.voice).toBe(klaus),
    )
  })

  it('「属性」里点配音片段的「音色」：弹出选本句音色的浮层，最上面「跟随默认 | 原片音色 | 不配音」；选资料库的音色只记下、不发起，浮层收起，「音色」换成它，焦点回到这个按钮', async () => {
    resetMockReferenceAudios([])
    const emma = addMockReferenceAudio({ title: 'Emma', locale: 'en' })
    const user = await open()
    const sent = serveDubbings()
    await dubWithOriginal(user)
    await inspectDub(user)
    expect(inspectorVoice()).toHaveAccessibleName('音色：原片音色')

    await user.click(inspectorVoice())
    const pop = within(await screen.findByRole('dialog', { name: '选择本句音色' }))
    expect(
      within(pop.getByRole('radiogroup', { name: '本句音色' }))
        .getAllByRole('radio')
        .map((radio) => radio.textContent),
    ).toEqual(['跟随默认（原片音色）', '原片音色', '不配音'])
    await user.click(await pop.findByRole('button', { name: '选用：Emma' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '选择本句音色' })).toBeNull())
    await waitSaved(() =>
      expect(savedModes()).toBe(
        `{"en":{"mode":"dub","voice":null,"lines":{"cap-a1":{"voice":"${emma}"}}}}`,
      ),
    )
    expect(sent).toHaveLength(2)
    expect(lastSpeeches).toEqual([])
    expect(inspectorVoice()).toHaveAccessibleName('音色：Emma')
    expect(inspectorVoice()).toHaveFocus()
    // 槽位倍速与截尾状态 + 标题行「重新合成」单句合成
    const inspector = screen.getByRole('tabpanel', { name: '属性' })
    expect(within(inspector).getByText('倍速 · 截尾')).toBeVisible()
    await user.click(within(inspector).getByRole('button', { name: '重新合成' }))
    await waitFor(() => expect(sent).toHaveLength(3))
    await waitSaved(() =>
      expect(savedRecords().find((record) => record.caption === 'cap-a1')?.voice).toBe(emma),
    )
  })

  it('「属性」里弹着选音浮层时换到别的页签：浮层收起，切回「属性」也不再弹', async () => {
    resetMockReferenceAudios([])
    addMockReferenceAudio({ title: 'Emma', locale: 'en' })
    const user = await open()
    serveDubbings()
    await dubWithOriginal(user)
    await inspectDub(user)
    await user.click(inspectorVoice())
    expect(await screen.findByRole('dialog', { name: '选择本句音色' })).toBeVisible()

    await user.click(sideTabs().getByRole('tab', { name: /^字幕/ }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '选择本句音色' })).toBeNull())
    await user.click(sideTabs().getByRole('tab', { name: '属性' }))
    expect(inspectorVoice()).toBeVisible()
    expect(screen.queryByRole('dialog', { name: '选择本句音色' })).toBeNull()
  })
})

describe('final-cut 编辑器 · 旁白配音', () => {
  const narrationClips = () => screen.queryAllByRole('group', { name: /^旁白 · / })

  /** 存下来的主文件里的配音片段：配的哪句、语言、起止（秒）、音色、念的字、地址。 */
  const savedDubs = () =>
    [
      ...new DOMParser()
        .parseFromString(savedFilm(), 'text/html')
        .querySelectorAll('audio[data-dub-of]'),
    ].map((element) => ({
      caption: element.getAttribute('data-dub-of'),
      locale: element.getAttribute('data-locale'),
      start: Number(element.getAttribute('data-start')),
      duration: Number(element.getAttribute('data-duration')),
      voice: element.getAttribute('data-dub-voice'),
      text: element.getAttribute('data-dub-text'),
      src: element.getAttribute('src'),
    }))

  /** 合成接口：记下请求体，答复排队中的记录；之后读到的是合成好的那一条（1.5 秒）。 */
  const serveSpeeches = () => {
    const records: GenerationJob[] = []
    const sent: Record<string, unknown>[] = []
    server.use(
      http.get('*/api/generations', ({ request }) =>
        new URL(request.url).searchParams.get('kind') === 'speech'
          ? HttpResponse.json({ items: records })
          : undefined,
      ),
      http.post('*/api/generations/speeches', async ({ request }) => {
        sent.push((await request.json()) as Record<string, unknown>)
        const id = crypto.randomUUID()
        records.unshift(
          makeGenerationJob({ id, kind: 'speech', outputUrl: SPEECH_URL, durationMs: 1_500 }),
        )
        return HttpResponse.json(
          { generation: makeGenerationJob({ id, kind: 'speech', status: 'submitted' }) },
          { status: 202 },
        )
      }),
    )
    return sent
  }

  /** 旁白片段：配 `cap-n1`（2–3 秒），用音色 `voice`（老的旁白片段，没有记录）。 */
  const narration = (voice: string) =>
    audio({
      id: 'narr-1',
      label: '旁白 · 欢迎光临',
      src: SPEECH_URL,
      start: 2_000,
      duration: 1_000,
      dub: legacyDub(null, 'cap-n1', voice),
    })

  /**
   * 工程：素材 A 一段（0–4 秒），字幕 a1（0–1 秒）属于它；给了 `voice` 时还有一句旁白 n1（2–3 秒），`voice` 是音色时
   * 再加它用这个音色的旁白片段（null 时没有旁白片段、也没选音色），`dubbed` 时再加 n1 的 English 配音（记着念的是旧的字，已经过期）、English 是 AI 配音。打开编辑器，切到
   * 「字幕」页签。
   */
  const open = async ({
    voice,
    dubbed = false,
  }: { voice?: string | null; dubbed?: boolean } = {}) => {
    const lines = [sceneLine('a1', 0, 1_000, 'clip-1')]
    const clips: FilmClip[] = [video({ src: URL_A, duration: 4_000 })]
    if (voice !== undefined) lines.push(sceneLine('n1', 2_000, 1_000))
    if (typeof voice === 'string') clips.push(narration(voice))
    if (dubbed)
      clips.push(
        audio({
          id: 'narr-en',
          label: '配音 · Welcome',
          src: 'https://media.test/speech-en.m4a',
          start: 2_000,
          duration: 1_000,
          dub: { ...legacyDub('en', 'cap-n1'), text: 'Old welcome', voice: 'v-own' },
        }),
      )
    await putFilm(clips, lines, dubbed ? '{"en":{"mode":"dub","voice":null}}' : undefined)
    putMockWorkspaceFile(
      CONVERSATION,
      EN_FILE,
      JSON.stringify({ cap_a1: 'A one', cap_n1: 'Welcome' }),
    )
    const user = userEvent.setup()
    await openEditor()
    await previewSettled()
    await shot(/^出片 A 镜头 1，/)
    await user.click(
      within(
        screen.getByRole('complementary', { name: '镜头、元素、模板、配乐、字幕和属性' }),
      ).getByRole('tab', { name: /^字幕/ }),
    )
    return user
  }

  it('原文原声下手动加的旁白句：属于视频片段的句子没有音色按钮；给旁白句选资料库音色只记下，行里常驻音色名和琥珀色「配音」，点它按文字合成（不带语言），写成记着字和音色的旁白片段', async () => {
    resetMockReferenceAudios([])
    const emma = addMockReferenceAudio({ title: 'Emma' })
    const user = await open({ voice: null })
    const sent = serveSpeeches()
    const rows = () =>
      within(within(panel()).getByRole('list', { name: '字幕' })).getAllByRole('listitem')
    const [owned, narrated] = rows()
    if (owned === undefined || narrated === undefined) throw new Error('应有两句字幕')
    expect(within(owned).queryByRole('button', { name: /^本句音色/ })).toBeNull()

    await user.click(within(narrated).getByRole('button', { name: '本句音色：跟随默认' }))
    const pop = within(await screen.findByRole('dialog', { name: '选择本句音色' }))
    // 原文原声时没有默认音色可跟：第一段不写音色名
    expect(
      within(pop.getByRole('radiogroup', { name: '本句音色' })).getAllByRole('radio')[0],
    ).toHaveTextContent(/^跟随默认$/)
    await user.click(await pop.findByRole('button', { name: '选用：Emma' }))
    const savedModes = () =>
      new DOMParser()
        .parseFromString(savedFilm(), 'text/html')
        .getElementById('film')
        ?.getAttribute('data-voice-modes') ?? null
    await waitSaved(() =>
      expect(JSON.parse(savedModes() ?? 'null')).toMatchObject({
        _source: { lines: { 'cap-n1': { voice: emma } } },
      }),
    )
    expect(sent).toEqual([])
    expect(within(narrated).getByRole('button', { name: '本句音色：Emma' })).toHaveTextContent(
      'Emma',
    )

    await user.click(within(narrated).getByRole('button', { name: '配音' }))
    await waitFor(() => expect(sent).toHaveLength(1))
    expect(sent[0]).toMatchObject({
      conversationId: CONVERSATION,
      text: '字幕 n1',
      reference: { kind: 'reference_audio', referenceId: emma },
    })
    expect(sent[0]).not.toHaveProperty('locale')
    await waitSaved(() =>
      expect(savedDubs()).toEqual([
        {
          caption: 'cap-n1',
          locale: null,
          start: 2,
          duration: expect.any(Number),
          voice: emma,
          text: '字幕 n1',
          src: SPEECH_URL,
        },
      ]),
    )
  })

  it('切到 AI 配音的语言：时间线上不显示原文的旁白，显示这种语言给它配的音', async () => {
    const user = await open({ voice: 'v-own', dubbed: true })
    expect(narrationClips()).toHaveLength(1)

    await user.click(within(languages()).getByRole('radio', { name: 'English（EN）' }))

    await waitFor(() => expect(narrationClips()).toHaveLength(0))
    expect(screen.getByRole('group', { name: /^配音 · Welcome/ })).toBeVisible()
  })

  it('AI 配音的语言下「重配 N 句」：过期的旁白这句按译文合成，音色取「原声」时用旁白记着的音色，配好换掉它原来的配音、记下用的音色', async () => {
    const user = await open({ voice: 'v-own', dubbed: true })
    const sent = serveSpeeches()
    server.use(
      http.post('*/api/generations/dubbings', () =>
        HttpResponse.json({ detail: '配音没有开通，暂时不能配音' }, { status: 422 }),
      ),
    )
    await user.click(within(languages()).getByRole('radio', { name: 'English（EN）' }))

    // a1 还没配，n1 记着的字是旧的：两句待处理
    await user.click(await within(panel()).findByRole('button', { name: '重配 2 句' }))

    await waitFor(() => expect(sent).toHaveLength(1))
    expect(sent[0]).toEqual({
      conversationId: CONVERSATION,
      text: 'Welcome',
      locale: 'en',
      reference: { kind: 'reference_audio', referenceId: 'v-own' },
    })
    await waitSaved(() =>
      expect(savedDubs().filter((dub) => dub.locale === 'en')).toEqual([
        {
          caption: 'cap-n1',
          locale: 'en',
          start: 2,
          duration: 1.5,
          voice: 'v-own',
          text: 'Welcome',
          src: SPEECH_URL,
        },
      ]),
    )
  })

  it('删掉有旁白的那句字幕：旁白片段一起删', async () => {
    const user = await open({ voice: 'v-own' })

    await user.click(
      within(panel()).getByRole('button', { name: '删除 00:02.00 – 00:03.00 的字幕' }),
    )

    await waitSaved(() => expect(savedDubs()).toEqual([]))
    expect(savedSceneLines()).toEqual([['字幕 a1', 0, 1, 'clip-1']])
  })
})
