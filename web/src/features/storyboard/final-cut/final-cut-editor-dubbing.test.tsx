import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { audio, video } from '@/testing/final-cut'
import {
  DUB_URL,
  EN_FILE,
  ORIGINAL_A,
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
import type { FilmClip } from './composition/film'

vi.mock('mediabunny', async () => (await import('@/testing/final-cut-media')).mediabunnyMock())
vi.setConfig({ testTimeout: 15_000 })

beforeEach(setUpEditorCase)
afterEach(tearDownEditorCase)

describe('final-cut 编辑器 · 配音', () => {
  it('切到「配音」后按素材片生成配音并对齐落盘；原声↔配音切换与撤销均生效', async () => {
    const user = await open()
    const sent = serveDubbings()
    expect(modeButton('原声')).toBeChecked()
    expect(within(panel()).queryByRole('button', { name: '生成配音' })).toBeNull()

    await user.click(modeButton('配音'))
    await waitSaved(() => expect(savedModes()).toBe('{"en":{"mode":"dub","voice":null}}'))
    expect(sent).toEqual([])
    expect(voiceButton('默认音色：原片音色')).toBeVisible()

    await user.click(voiceButton('生成配音'))
    await waitFor(() => expect(sent).toHaveLength(2))
    expect(
      sent.toSorted((left, right) => left.sourceJobId.localeCompare(right.sourceJobId)),
    ).toEqual(
      [
        {
          conversationId: CONVERSATION,
          sourceJobId: TAKE_A,
          locale: 'en',
          lines: [
            { startMs: 0, endMs: 1_000, text: 'A one', slotEndMs: 2_500 },
            { startMs: 2_500, endMs: 3_500, text: 'B two' },
          ],
          reference: ORIGINAL_A,
        },
        {
          conversationId: CONVERSATION,
          sourceJobId: TAKE_B,
          locale: 'en',
          lines: [{ startMs: 900, endMs: 1_900, text: 'C three' }],
          reference: ORIGINAL_B,
        },
      ].toSorted((left, right) => left.sourceJobId.localeCompare(right.sourceJobId)),
    )
    expect(lastSpeeches).toEqual([])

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
          trimmed: true,
        },
        {
          caption: 'cap-b2',
          locale: 'en',
          start: 2.5,
          duration: 1.5,
          mediaStart: 2.5,
          rate: null,
          src: DUB_URL(TAKE_A),
          trimmed: false,
        },
        {
          caption: 'cap-c3',
          locale: 'en',
          start: 4.2,
          duration: 1.3,
          mediaStart: 0.9,
          rate: '2',
          src: DUB_URL(TAKE_B),
          trimmed: true,
        },
      ]),
    )
    expect(savedRecords()).toEqual([
      { caption: 'cap-a1', text: 'A one', voice: 'original', speed: null },
      { caption: 'cap-b2', text: 'B two', voice: 'original', speed: '1.183' },
      { caption: 'cap-c3', text: 'C three', voice: 'original', speed: null },
    ])
    const row = screen.getByRole('group', { name: '配音' })
    expect(
      within(row).getByRole('group', { name: /^配音 · A one，2\.0 秒，倍速 · 截尾$/ }),
    ).toBeVisible()
    expect(
      within(row).getByRole('group', { name: /^配音 · B two，1\.5 秒，1\.18×$/ }),
    ).toBeVisible()

    // 切回原声隐藏时间线配音行但保留落盘片段；再切回配音不重发
    await user.click(modeButton('原声'))
    await waitSaved(() => expect(savedModes()).toBeNull())
    expect(screen.queryByRole('group', { name: '配音' })).toBeNull()
    expect(savedDubs()).toHaveLength(3)
    await user.click(modeButton('配音'))
    await waitSaved(() => expect(savedModes()).toBe('{"en":{"mode":"dub","voice":null}}'))
    expect(sent).toHaveLength(2)
    expect(screen.queryAllByRole('group', { name: /^配音 · / })).toHaveLength(3)

    // 连续撤销回到未生成状态
    await user.click(undoButton())
    await user.click(undoButton())
    await user.click(undoButton())
    await waitSaved(() => expect(savedDubs()).toEqual([]))
  })

  it('筛选并选用资料库默认音色后连同旁白一并合成；改译文或换默认音色仅增量重配过期句子', async () => {
    resetMockReferenceAudios([])
    addMockReferenceAudio({ title: '旁白', gender: 'female' })
    const klaus = addMockReferenceAudio({
      title: 'Klaus',
      locale: 'de',
      gender: 'male',
      description: '沉稳的德语男声',
    })
    addMockReferenceAudio({ title: 'Emma', locale: 'en', gender: 'female' })
    addMockReferenceAudio({ title: 'Hans', locale: 'de', gender: 'male' })
    const user = await open()
    const sent = serveDubbings()

    await user.click(modeButton('配音'))
    await user.click(voiceButton('默认音色：原片音色'))
    const pop = within(await screen.findByRole('dialog', { name: '选择默认音色' }))
    await waitFor(() =>
      expect(popVoices('选择默认音色')).toEqual(['Hans', 'Emma', 'Klaus', '旁白']),
    )
    await user.click(pop.getByRole('radio', { name: 'DE' }))
    await user.click(pop.getByRole('radio', { name: '男声' }))
    await user.type(pop.getByRole('searchbox', { name: '搜索音色' }), '沉稳')
    await waitFor(() => expect(popVoices('选择默认音色')).toEqual(['Klaus']))
    await user.click(pop.getByRole('button', { name: '选用：Klaus' }))
    await waitSaved(() => expect(savedModes()).toBe(`{"en":{"mode":"dub","voice":"${klaus}"}}`))
    expect(sent).toEqual([])

    await user.click(voiceButton('生成配音'))
    await waitFor(() => expect(sent).toHaveLength(2))
    expect(sent.map((body) => body.reference)).toEqual([
      { kind: 'reference_audio', referenceId: klaus },
      { kind: 'reference_audio', referenceId: klaus },
    ])
    await waitFor(() => expect(lastSpeeches).toHaveLength(1))
    expect(lastSpeeches[0]).toMatchObject({
      text: 'E five',
      locale: 'en',
      reference: { kind: 'reference_audio', referenceId: klaus },
    })
    await waitSaved(() => expect(savedDubs()).toHaveLength(4))

    // 修改一句译文：只重配这一句
    const field = within(panel()).getByRole('textbox', { name: '字幕文字 00:02.50 – 00:03.50' })
    await user.clear(field)
    await user.type(field, 'B again')
    await user.tab()
    await user.click(await within(panel()).findByRole('button', { name: '重配 1 句' }))
    await waitFor(() => expect(sent).toHaveLength(3))
    expect(sent[2]).toMatchObject({
      sourceJobId: TAKE_A,
      lines: [{ startMs: 2_500, endMs: 3_500, text: 'B again' }],
    })
    await waitSaved(() =>
      expect(savedRecords().find((record) => record.caption === 'cap-b2')?.text).toBe('B again'),
    )

    // 换回原片音色：跟随默认的视频句子过期，点击重配改用原声
    await pickDefault(user, '原片音色')
    await waitSaved(() => expect(savedModes()).toBe('{"en":{"mode":"dub","voice":null}}'))
    await user.click(voiceButton('重配 3 句'))
    await waitFor(() => expect(sent).toHaveLength(5))
    expect(
      sent
        .slice(3)
        .toSorted((left, right) => left.sourceJobId.localeCompare(right.sourceJobId))
        .map((body) => body.reference),
    ).toEqual([ORIGINAL_A, ORIGINAL_B])
    await waitSaved(() =>
      expect(savedRecords().filter((record) => record.voice === 'original')).toHaveLength(3),
    )
  })

  it('单句音色（库音色、不配音）、属性面板单句重新合成与删字幕清理均可撤销', async () => {
    resetMockReferenceAudios([])
    const emma = addMockReferenceAudio({ title: 'Emma', locale: 'en' })
    const user = await open()
    const sent = serveDubbings()
    await dubWithOriginal(user)

    // 字幕行设单句为不配音：立即删除该句配音，撤销恢复，删字幕同步清理模式表
    await pickLineVoice(user, 2, '不配音')
    await waitSaved(() =>
      expect(savedDubs().map((dub) => dub.caption)).toEqual(['cap-a1', 'cap-c3']),
    )
    expect(savedModes()).toBe('{"en":{"mode":"dub","voice":null,"lines":{"cap-b2":{"dub":false}}}}')
    expect(lineChip(2)).toHaveAccessibleName('本句音色：不配音')
    await user.click(undoButton())
    await waitSaved(() => expect(savedDubs()).toHaveLength(3))
    await user.click(within(toolbar()).getByRole('button', { name: '重做' }))
    await waitSaved(() => expect(savedDubs()).toHaveLength(2))
    await user.click(within(captionRow(2)).getByRole('button', { name: /^删除 / }))
    await waitSaved(() => expect(savedModes()).toBe('{"en":{"mode":"dub","voice":null}}'))

    // 属性面板选单句库音色并点「重新合成」：只重配该句
    await inspectDub(user)
    await user.click(inspectorVoice())
    const pop = within(await screen.findByRole('dialog', { name: '选择本句音色' }))
    await user.click(await pop.findByRole('button', { name: '选用：Emma' }))
    await waitSaved(() =>
      expect(savedModes()).toBe(
        `{"en":{"mode":"dub","voice":null,"lines":{"cap-a1":{"voice":"${emma}"}}}}`,
      ),
    )
    expect(inspectorVoice()).toHaveAccessibleName('音色：Emma')
    const inspector = screen.getByRole('tabpanel', { name: '属性' })
    await user.click(within(inspector).getByRole('button', { name: '重新合成' }))
    await waitFor(() => expect(sent).toHaveLength(3))
    expect(sent[2]).toMatchObject({
      sourceJobId: TAKE_A,
      lines: [{ startMs: 0, endMs: 1_000, text: 'A one' }],
      reference: { kind: 'reference_audio', referenceId: emma },
    })
    await waitSaved(() =>
      expect(savedRecords().find((record) => record.caption === 'cap-a1')?.voice).toBe(emma),
    )
  })

  it('原文旁白按文字合成并随删除清理；切到配音语言后按译文重配过期旁白', async () => {
    resetMockReferenceAudios([])
    const emma = addMockReferenceAudio({ title: 'Emma' })
    const openNarration = async (opts: { voice?: string | null; dubbed?: boolean }) => {
      const clips: FilmClip[] = [video({ src: URL_A, duration: 4_000 })]
      const lines = [sceneLine('a1', 0, 1_000, 'clip-1'), sceneLine('n1', 2_000, 1_000)]
      if (typeof opts.voice === 'string') {
        clips.push(
          audio({
            id: 'narr-1',
            label: '旁白 · 欢迎光临',
            src: SPEECH_URL,
            start: 2_000,
            duration: 1_000,
            dub: legacyDub(null, 'cap-n1', opts.voice),
          }),
        )
      }
      if (opts.dubbed === true) {
        clips.push(
          audio({
            id: 'narr-en',
            label: '配音 · Welcome',
            src: 'https://media.test/speech-en.m4a',
            start: 2_000,
            duration: 1_000,
            dub: { ...legacyDub('en', 'cap-n1'), text: 'Old welcome', voice: emma },
          }),
        )
      }
      await putFilm(
        clips,
        lines,
        opts.dubbed === true ? '{"en":{"mode":"dub","voice":null}}' : undefined,
      )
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

    const user = await openNarration({ voice: null })
    serveDubbings()
    expect(within(captionRow(0)).queryByRole('button', { name: /^本句音色/ })).toBeNull()
    await pickLineVoice(user, 1, 'Emma')
    await waitSaved(() =>
      expect(JSON.parse(savedModes() ?? 'null')).toMatchObject({
        _source: { lines: { 'cap-n1': { voice: emma } } },
      }),
    )
    await user.click(within(captionRow(1)).getByRole('button', { name: '配音' }))
    await waitFor(() => expect(lastSpeeches).toHaveLength(1))
    expect(lastSpeeches[0]).toMatchObject({
      text: '字幕 n1',
      reference: { kind: 'reference_audio', referenceId: emma },
    })
    expect(lastSpeeches[0]).not.toHaveProperty('locale')
    await waitSaved(() =>
      expect(savedDubs()).toMatchObject([
        { caption: 'cap-n1', locale: null, start: 2, src: SPEECH_URL },
      ]),
    )

    // 删掉旁白字幕连同旁白片段一起清理
    await user.click(within(captionRow(1)).getByRole('button', { name: /^删除 / }))
    await waitSaved(() => expect(savedDubs()).toEqual([]))
    expect(savedSceneLines()).toEqual([['字幕 a1', 0, 1, 'clip-1']])
  })

  it('未翻译禁用「生成配音」；合成中改「不配音」丢弃返回；接口 422 不落盘；单句试听切语言停播', async () => {
    let release = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const inFlight: { sourceJobId: string }[] = []
    const records: ReturnType<typeof makeGenerationJob>[] = []
    const user = await open({ cap_a1: 'A one' })
    server.use(
      http.get('*/api/generations', ({ request }) => {
        const params = new URL(request.url).searchParams
        if (params.get('kind') !== 'dubbing') return undefined
        const source = params.get('sourceJobId')
        return HttpResponse.json({ items: records.filter((job) => job.sourceJobId === source) })
      }),
      http.post('*/api/generations/dubbings', async ({ request }) => {
        const body = (await request.json()) as { sourceJobId: string }
        inFlight.push(body)
        await gate
        const id = crypto.randomUUID()
        records.unshift(
          makeGenerationJob({
            id,
            kind: 'dubbing',
            sourceJobId: body.sourceJobId,
            outputUrl: DUB_URL(body.sourceJobId),
            durationMs: 6_000,
            dubbedLines: [{ index: 0, speed: 1, trimmed: false }],
          }),
        )
        return HttpResponse.json(
          {
            generation: makeGenerationJob({
              id,
              kind: 'dubbing',
              status: 'submitted',
              sourceJobId: body.sourceJobId,
              outputUrl: null,
            }),
          },
          { status: 202 },
        )
      }),
    )

    // 1. 合成中改「不配音」：返回后不写回
    await user.click(modeButton('配音'))
    await user.click(voiceButton('生成配音'))
    await waitFor(() => expect(inFlight).toHaveLength(1))
    await pickLineVoice(user, 0, '不配音')
    release()
    await waitFor(() =>
      expect(within(panel()).queryByRole('status', { name: /正在生成配音/ })).toBeNull(),
    )
    await waitSaved(() => expect(savedModes()).toContain('"cap-a1":{"dub":false}'))
    expect(savedDubs()).toEqual([])

    // 2. 改回跟随默认后接口 422 报错不落盘，恢复后生成并验证单句试听与切语言停播
    await pickLineVoice(user, 0, '跟随默认')
    serveDubbings(() => HttpResponse.json({ detail: '配音未开通' }, { status: 422 }))
    await user.click(await within(panel()).findByRole('button', { name: '生成配音' }))
    await waitFor(() => expect(screen.getAllByText(/配音未开通/).length).toBeGreaterThan(0))
    expect(savedDubs()).toEqual([])

    const played: { src: string | null; at: number; rate: number }[] = []
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(function (
      this: HTMLMediaElement,
    ) {
      played.push({ src: this.getAttribute('src'), at: this.currentTime, rate: this.playbackRate })
      return Promise.resolve()
    })
    const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
    serveDubbings()
    await user.click(voiceButton('生成配音'))
    await waitSaved(() => expect(savedDubs()).toHaveLength(1))
    await user.click(within(captionRow(0)).getByRole('button', { name: '试听本句配音' }))
    expect(played).toEqual([{ src: DUB_URL(TAKE_A), at: 0, rate: 1 }])
    await user.click(within(languages()).getByRole('radio', { name: '原文' }))
    await waitFor(() => expect(pause).toHaveBeenCalled())
  })
})
