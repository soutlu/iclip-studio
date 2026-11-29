import { screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DUB_URL,
  KEEP_ORIGINAL_HINT,
  NOT_DUBBED_HINT,
  ORIGINAL_A,
  ORIGINAL_B,
  dubWithOriginal,
  languages,
  lastSpeeches,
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
  setUpEditorCase,
  tearDownEditorCase,
  toolbar,
  undoButton,
  waitSaved,
} from '@/testing/final-cut-editor'
import { makeGenerationJob } from '@/testing/generation-job'
import { addMockReferenceAudio, resetMockReferenceAudios } from '@/testing/mocks/reference-audios'
import { server } from '@/testing/mocks/server'

vi.mock('mediabunny', async () => (await import('@/testing/final-cut-media')).mediabunnyMock())

vi.setConfig({ testTimeout: 15_000 })

beforeEach(setUpEditorCase)
afterEach(tearDownEditorCase)

describe('final-cut 编辑器 · 配音', () => {
  it('English 下默认原声；切到「配音」只记下、不发起，默认音色是原片音色；点「生成配音」每条素材片发起一次，字幕时间换算到素材片里（切开、入点、变速），没翻的、没有音色的旁白句不配，参考用原声；原文也有「原声 | 配音」', async () => {
    const user = await open()
    const sent = serveDubbings()
    expect(modeButton('原声')).toBeChecked()
    expect(within(panel()).queryByRole('button', { name: '生成配音' })).toBeNull()
    expect(within(panel()).queryByRole('button', { name: /^默认音色/ })).toBeNull()
    // 时间线上还没有配音行：配音行的位置写一句去哪里配
    expect(screen.getByText(KEEP_ORIGINAL_HINT)).toBeVisible()
    await user.click(modeButton('配音'))
    await waitSaved(() => expect(savedModes()).toBe('{"en":{"mode":"dub","voice":null}}'))
    expect(modeButton('配音')).toBeChecked()
    expect(voiceButton('默认音色：原片音色')).toBeVisible()
    expect(sent).toEqual([])
    expect(savedDubs()).toEqual([])
    expect(screen.getByText(NOT_DUBBED_HINT)).toBeVisible()
    expect(screen.queryByText(KEEP_ORIGINAL_HINT)).toBeNull()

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
          // 第一句最晚占到下一句的开始，最后一句不写上限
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
    // 等配好的配音存下来再结束：卸载时没存的改动会存进同一份模拟的工作区，碰上下一条用例
    await waitSaved(() => expect(savedDubs()).toHaveLength(3))
    // 有了配音片段，引导收起
    await waitFor(() => expect(screen.queryByText(NOT_DUBBED_HINT)).toBeNull())

    await user.click(within(languages()).getByRole('radio', { name: '原文' }))
    expect(modeButton('原声')).toBeChecked()
    expect(modeButton('配音')).toBeVisible()
  })

  it('配好后每句一个配音片段：在配音行上和字幕对齐，从这句在素材片里的开始放、跟着视频片段的速度，占到下一句、不超出视频片段；片段上写音色名，加速的写倍数、截了尾的标出来；每段记着念的字、音色和倍数；一步撤销都回去', async () => {
    const user = await open()
    serveDubbings()
    await dubWithOriginal(user)
    await waitSaved(() =>
      expect(savedDubs()).toEqual([
        // 下一句在素材里从 2.5 秒开始，但前半段只到 2 秒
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
        // 最后一句占到音轨结尾（6 秒），但后半段只到 4 秒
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
        // 音轨里从 0.9 秒到结尾 6 秒，2 倍速放 2.55 秒，片段到 5.5 秒：放 1.3 秒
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
    expect(savedModes()).toBe('{"en":{"mode":"dub","voice":null}}')
    expect((await screen.findAllByText('已生成 3 句 English 配音')).length).toBeGreaterThan(0)
    expect((await screen.findAllByText(/2.*截短/)).length).toBeGreaterThan(0)
    expect(voiceButton('重新生成')).toBeVisible()
    const row = screen.getByRole('group', { name: '配音' })
    const trimmed = within(row).getByRole('group', { name: /^配音 · A one，2\.0 秒，倍速 · 截尾$/ })
    expect(trimmed).toBeVisible()
    expect(within(trimmed).getByText('原片音色')).toBeVisible()
    expect(within(trimmed).getByText('倍速 · 截尾')).toBeVisible()
    const faster = within(row).getByRole('group', { name: /^配音 · B two，1\.5 秒，1\.18×$/ })
    expect(within(faster).getByText('1.18×')).toBeVisible()

    // 撤销一步：配音片段都去掉，人声设置还是选音色时记下的
    await user.click(undoButton())
    await waitSaved(() => expect(savedDubs()).toEqual([]))
    expect(savedModes()).toBe('{"en":{"mode":"dub","voice":null}}')
    await user.click(undoButton())
    await waitSaved(() => expect(savedModes()).toBeNull())
  })

  it('改了译文的句子过期：按钮变成「重配 1 句」，时间线上这句的配音片段标着需重配，只重配这一句；撤销回去又不过期', async () => {
    const user = await open()
    const sent = serveDubbings()
    await dubWithOriginal(user)
    const stale = () => screen.queryAllByRole('group', { name: /^配音 · .*，需重配$/ })
    expect(stale()).toHaveLength(0)
    const field = within(panel()).getByRole('textbox', { name: '字幕文字 00:02.50 – 00:03.50' })
    await user.clear(field)
    await user.type(field, 'B again')
    await user.tab()
    await waitFor(() => expect(voiceButton('重配 1 句')).toBeVisible())
    expect(stale()).toEqual([screen.getByRole('group', { name: /^配音 · B two，/ })])

    await user.click(undoButton())
    await waitFor(() => expect(voiceButton('重新生成')).toBeVisible())
    expect(stale()).toHaveLength(0)
    await user.click(within(toolbar()).getByRole('button', { name: '重做' }))
    await user.click(await within(panel()).findByRole('button', { name: '重配 1 句' }))
    await waitFor(() => expect(sent).toHaveLength(3))
    expect(sent[2]).toMatchObject({
      sourceJobId: TAKE_A,
      lines: [{ startMs: 2_500, endMs: 3_500, text: 'B again' }],
    })
    await waitSaved(() =>
      expect(savedRecords().find((record) => record.caption === 'cap-b2')?.text).toBe('B again'),
    )
    expect(voiceButton('重新生成')).toBeVisible()
  })

  it('「原声 | 配音」来回切：写在主文件根上，各一步撤销，不发起；原声时时间线上不显示这种语言的配音片段；原文下看不到配音片段', async () => {
    const user = await open()
    const sent = serveDubbings()
    await dubWithOriginal(user)
    const dubClips = () => screen.queryAllByRole('group', { name: /^配音 · / })
    expect(dubClips()).toHaveLength(3)

    await user.click(modeButton('原声'))
    await waitSaved(() => expect(savedModes()).toBeNull())
    expect(dubClips()).toHaveLength(0)
    expect(screen.queryByRole('group', { name: '配音' })).toBeNull()
    expect(screen.getByText(KEEP_ORIGINAL_HINT)).toBeVisible()
    expect(savedDubs()).toHaveLength(3)
    // 再切回「配音」，配音片段都还在，不再生成
    await user.click(modeButton('配音'))
    await waitSaved(() => expect(savedModes()).toBe('{"en":{"mode":"dub","voice":null}}'))
    expect(savedDubs()).toHaveLength(3)
    expect(sent).toHaveLength(2)
    expect(dubClips()).toHaveLength(3)
    await user.click(undoButton())
    await waitSaved(() => expect(savedModes()).toBeNull())
    expect(dubClips()).toHaveLength(0)

    await user.click(within(languages()).getByRole('radio', { name: '原文' }))
    await waitFor(() =>
      expect(screen.queryAllByRole('group', { name: /^配音 · / })).toHaveLength(0),
    )
  })

  it('接口答 422：照原样提示它给的原因，不加配音；人声设置是切到配音时记下的', async () => {
    const user = await open()
    serveDubbings(() =>
      HttpResponse.json({ detail: '配音没有开通，暂时不能配音' }, { status: 422 }),
    )
    await user.click(modeButton('配音'))
    await user.click(voiceButton('生成配音'))
    await waitFor(() =>
      expect(screen.getAllByText(/的配音生成失败：配音没有开通，暂时不能配音$/)).toHaveLength(2),
    )
    expect(savedDubs()).toEqual([])
    expect(savedModes()).toBe('{"en":{"mode":"dub","voice":null}}')
    expect(voiceButton('生成配音')).toBeVisible()
  })

  it('一句都没翻：切到配音照样记下，「生成配音」置灰，点了说明先翻译，不发起', async () => {
    const user = await open({})
    const sent = serveDubbings()
    await user.click(modeButton('配音'))
    await waitSaved(() => expect(savedModes()).toBe('{"en":{"mode":"dub","voice":null}}'))
    expect(voiceButton('生成配音')).toHaveAttribute('aria-disabled', 'true')
    await user.click(voiceButton('生成配音'))
    expect(await screen.findByRole('tooltip')).toHaveTextContent('English')
    expect(sent).toEqual([])
  })

  it('默认音色浮层：首项「原片音色」打着「✓ 当前」；语种只列资料库里有的；按语种、性别、关键词筛（筛了以后不列原片音色）；选用只记下、收起浮层，不发起', async () => {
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
    const name = '选择默认音色'
    const pop = within(await screen.findByRole('dialog', { name }))
    expect(pop.getByRole('searchbox', { name: '搜索音色' })).toHaveFocus()
    expect(pop.getByRole('button', { name: '原片音色，当前' })).toBeVisible()
    await waitFor(() => expect(popVoices(name)).toEqual(['Hans', 'Emma', 'Klaus', '旁白']))
    await waitFor(() =>
      expect(
        within(pop.getByRole('radiogroup', { name: '语种' }))
          .getAllByRole('radio')
          .map((radio) => radio.textContent),
      ).toEqual(['全部', 'EN', 'DE', '多语']),
    )
    await user.click(pop.getByRole('radio', { name: 'DE' }))
    await waitFor(() => expect(popVoices(name)).toEqual(['Hans', 'Klaus', '旁白']))
    expect(pop.queryByRole('button', { name: /^原片音色/ })).toBeNull()
    await user.click(pop.getByRole('radio', { name: '男声' }))
    await waitFor(() => expect(popVoices(name)).toEqual(['Hans', 'Klaus']))
    await user.type(pop.getByRole('searchbox', { name: '搜索音色' }), '沉稳')
    await waitFor(() => expect(popVoices(name)).toEqual(['Klaus']))

    await user.click(pop.getByRole('button', { name: '选用：Klaus' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name })).toBeNull())
    await waitSaved(() => expect(savedModes()).toBe(`{"en":{"mode":"dub","voice":"${klaus}"}}`))
    expect(sent).toEqual([])
    expect(voiceButton('默认音色：Klaus')).toHaveFocus()
    expect(voiceButton('生成配音')).toBeVisible()
  })

  it('选音浮层：Esc、点外面都收起；收起时停下样音试听', async () => {
    resetMockReferenceAudios([])
    addMockReferenceAudio({ title: 'Emma', locale: 'en' })
    const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue()
    const user = await open()
    await user.click(modeButton('配音'))
    await user.click(voiceButton('默认音色：原片音色'))
    const pop = within(await screen.findByRole('dialog', { name: '选择默认音色' }))
    await user.click(await pop.findByRole('button', { name: '试听：Emma' }))
    expect(pop.getByRole('button', { name: '暂停试听：Emma' })).toBeVisible()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '选择默认音色' })).toBeNull())
    expect(pause).toHaveBeenCalled()

    await user.click(voiceButton('默认音色：原片音色'))
    expect(await screen.findByRole('dialog', { name: '选择默认音色' })).toBeVisible()
    await user.click(modeButton('配音'))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '选择默认音色' })).toBeNull())
  })

  it('资料库的音色作默认音色生成：参考是这个音色，旁白句也用它按文字合成；原声后再切回配音不重新生成；换成「原片音色」后跟着默认音色的句子都过期，「重配 N 句」用原声重配', async () => {
    resetMockReferenceAudios([])
    const emma = addMockReferenceAudio({ title: 'Emma', locale: 'en' })
    const user = await open()
    const sent = serveDubbings()
    await user.click(modeButton('配音'))
    await pickDefault(user, 'Emma')
    const dubbedWithEmma = `{"en":{"mode":"dub","voice":"${emma}"}}`
    await waitSaved(() => expect(savedModes()).toBe(dubbedWithEmma))
    expect(sent).toEqual([])
    await user.click(voiceButton('生成配音'))
    await waitFor(() => expect(sent).toHaveLength(2))
    expect(sent.map((body) => body.reference)).toEqual([
      { kind: 'reference_audio', referenceId: emma },
      { kind: 'reference_audio', referenceId: emma },
    ])
    // e5 是手动加的旁白句：有了库音色就按文字合成
    await waitFor(() => expect(lastSpeeches).toHaveLength(1))
    expect(lastSpeeches[0]).toEqual({
      conversationId: CONVERSATION,
      text: 'E five',
      locale: 'en',
      reference: { kind: 'reference_audio', referenceId: emma },
    })
    await waitSaved(() => expect(savedDubs()).toHaveLength(4))
    expect(voiceButton('默认音色：Emma')).toBeVisible()

    await user.click(modeButton('原声'))
    await waitSaved(() => expect(savedModes()).toBe(`{"en":{"mode":"original","voice":"${emma}"}}`))
    await user.click(modeButton('配音'))
    await waitSaved(() => expect(savedModes()).toBe(dubbedWithEmma))
    expect(sent).toHaveLength(2)

    await pickDefault(user, '原片音色')
    await waitSaved(() => expect(savedModes()).toBe('{"en":{"mode":"dub","voice":null}}'))
    expect(sent).toHaveLength(2)
    await user.click(voiceButton('重配 3 句'))
    await waitFor(() => expect(sent).toHaveLength(4))
    expect(
      sent
        .slice(2)
        .toSorted((left, right) => left.sourceJobId.localeCompare(right.sourceJobId))
        .map((body) => body.reference),
    ).toEqual([ORIGINAL_A, ORIGINAL_B])
    await waitSaved(() =>
      expect(savedRecords().filter((record) => record.voice === 'original')).toHaveLength(3),
    )
    expect(lastSpeeches).toHaveLength(1)
  })

  it('原文切到「配音」不发起；点「生成配音」按素材片配（不带语言、念原文），没选音色的旁白句不配', async () => {
    const user = await open()
    const sent = serveDubbings()
    await user.click(within(languages()).getByRole('radio', { name: '原文' }))
    await waitFor(() => expect(modeButton('原声')).toBeChecked())

    await user.click(modeButton('配音'))
    expect(sent).toEqual([])
    await user.click(voiceButton('生成配音'))

    await waitFor(() => expect(sent).toHaveLength(2))
    expect(sent.every((body) => !('locale' in body))).toBe(true)
    expect(sent.find((body) => body.sourceJobId === TAKE_A)?.lines).toEqual([
      { startMs: 0, endMs: 1_000, text: '字幕 a1', slotEndMs: 1_200 },
      { startMs: 1_200, endMs: 1_800, text: '字幕 d4', slotEndMs: 2_500 },
      { startMs: 2_500, endMs: 3_500, text: '字幕 b2' },
    ])
    await waitSaved(() => expect(savedDubs()).toHaveLength(4))
    expect(savedDubs().every((clip) => clip.locale === null)).toBe(true)
    expect(savedDubs().map((clip) => clip.caption)).toEqual([
      'cap-a1',
      'cap-d4',
      'cap-b2',
      'cap-c3',
    ])
    expect(lastSpeeches).toEqual([])
  })

  it('合成中把在合成的那句改成「不配音」，配好的那段不写回去', async () => {
    let release = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const records: ReturnType<typeof makeGenerationJob>[] = []
    const sent: { sourceJobId: string }[] = []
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
        sent.push(body)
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

    await user.click(modeButton('配音'))
    await user.click(voiceButton('生成配音'))
    await waitFor(() => expect(sent).toHaveLength(1))

    await pickLineVoice(user, 0, '不配音')
    release()
    await waitFor(() => expect(within(panel()).queryByText(/配音中/)).toBeNull())
    await waitSaved(() => expect(savedModes()).toContain('"cap-a1":{"dub":false}'))
    expect(savedDubs()).toEqual([])
  })
})
