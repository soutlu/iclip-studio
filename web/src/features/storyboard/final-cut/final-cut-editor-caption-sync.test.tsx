import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { audio, video } from '@/testing/final-cut'
import {
  CONVERSATION,
  SCENE_FILE,
  TAKE_A,
  TAKE_B,
  TAKE_SILENT,
  URL_A,
  URL_B,
  URL_SILENT,
  editorRoot,
  openEditor,
  putFilm,
  quietTakes,
  savedClips,
  savedFilm,
  savedSceneLines,
  savedVariableTexts,
  savedVersion,
  sceneLine,
  setUpEditorCase,
  shot,
  takes,
  tearDownEditorCase,
  toolbar,
  undoButton,
  waitSaved,
} from '@/testing/final-cut-editor'
import { makeGenerationJob } from '@/testing/generation-job'
import { server } from '@/testing/mocks/server'
import { mockWorkspaceFile, putMockWorkspaceFile } from '@/testing/mocks/workspace'
import type { GenerationJob } from '../storyboard.api'

vi.mock('mediabunny', async () => (await import('@/testing/final-cut-media')).mediabunnyMock())

// 一条用例要开整个编辑器、走完一串操作，上限放宽到 15 秒
vi.setConfig({ testTimeout: 15_000 })

beforeEach(setUpEditorCase)
afterEach(tearDownEditorCase)

const subtitleJob = (sourceJobId: string, overrides: Partial<GenerationJob> = {}): GenerationJob =>
  makeGenerationJob({ kind: 'subtitle', sourceJobId, sentences: [], ...overrides })

const said = (startMs: number, endMs: number, text: string) => ({
  startMs,
  endMs,
  text,
  speaker: null,
  words: [],
})

/**
 * 字幕识别记录：`stored` 是已有的记录。发起识别时记下素材片，答复一条排队中的记录，之后读到的是
 * `outcome(素材片)` 给的那一条（默认识别完成、没有句子）；`hold` 给了时发起识别的答复等它放行。
 */
const serveSubtitles = (
  stored: GenerationJob[],
  outcome: (sourceJobId: string) => GenerationJob = (source) => subtitleJob(source),
  hold?: Promise<void>,
) => {
  const records = [...stored]
  const submitted: string[] = []
  server.use(
    http.get('*/api/generations', ({ request }) => {
      const params = new URL(request.url).searchParams
      if (params.get('kind') !== 'subtitle') return undefined
      const source = params.get('sourceJobId')
      return HttpResponse.json({ items: records.filter((job) => job.sourceJobId === source) })
    }),
    http.post('*/api/generations/subtitles', async ({ request }) => {
      const { sourceJobId } = (await request.json()) as { sourceJobId: string }
      submitted.push(sourceJobId)
      await hold
      records.unshift(outcome(sourceJobId))
      return HttpResponse.json(
        { generation: subtitleJob(sourceJobId, { status: 'submitted', sentences: null }) },
        { status: 202 },
      )
    }),
  )
  return submitted
}

describe('final-cut 编辑器 · 识别', () => {
  const openCaptions = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(
      within(
        screen.getByRole('complementary', { name: '镜头、元素、模板、配乐、字幕和属性' }),
      ).getByRole('tab', { name: /^字幕/ }),
    )
    return screen.getByRole('tabpanel', { name: /^字幕/ })
  }
  const recognizeButton = (panel: HTMLElement) =>
    within(panel).getByRole('button', { name: /^(识别|识别中…)$/ })
  const clipA = video({ label: 'A · 镜头 1', src: URL_A, duration: 2_000 })
  const clipB = video({
    id: 'clip-2',
    label: 'B · 镜头 1',
    src: URL_B,
    start: 2_000,
    duration: 1_500,
  })

  it('已有识别完成的记录：不发起识别，各片段的句子换算到 final-cut 里一次写进去，属于各自的片段，一步撤销', async () => {
    await putFilm([clipA, clipB])
    const user = userEvent.setup()
    await openEditor()
    const submitted = serveSubtitles([
      subtitleJob(TAKE_A, { sentences: [said(300, 1_200, '第一句话')] }),
      // 片段只用到素材的前 1.5 秒：后一句开头在片段里，结尾超出片段也照句子的结尾
      subtitleJob(TAKE_B, {
        sentences: [said(200, 1_000, '第二段'), said(1_200, 2_500, '说到片段外')],
      }),
    ])
    const panel = await openCaptions(user)
    await user.click(recognizeButton(panel))
    await waitSaved(() =>
      expect(savedSceneLines()).toEqual([
        ['第一句话', 0.3, 0.9, 'clip-1'],
        ['第二段', 2.2, 0.8, 'clip-2'],
        ['说到片段外', 3.2, 1.3, 'clip-2'],
      ]),
    )
    expect(savedVariableTexts()).toEqual(['第一句话', '第二段', '说到片段外'])
    // 新加的句子不带行内样式，跟着字幕样式
    expect(mockWorkspaceFile(CONVERSATION, SCENE_FILE)?.content).not.toMatch(/<div [^>]*style=/)
    expect(submitted).toEqual([])
    expect(await screen.findByText('已加入 3 句字幕')).toBeVisible()
    // 都有字幕了：不再识别
    expect(recognizeButton(panel)).toHaveAttribute('aria-disabled', 'true')

    await user.click(undoButton())
    await waitSaved(() => expect(savedSceneLines()).toEqual([]))
    expect(savedVariableTexts()).toEqual([])
    expect(undoButton()).toHaveAttribute('aria-disabled', 'true')
  })

  it('没有记录：同一条素材的两个片段只发起一次识别；识别中按钮写「识别中…」、写着在识别几个片段，结果来了一次写进去', async () => {
    // 两个片段用同一条素材的前后两段
    await putFilm([
      video({ label: '前半', src: URL_A, duration: 2_000 }),
      video({
        id: 'clip-2',
        label: '后半',
        src: URL_A,
        start: 2_000,
        duration: 2_000,
        mediaStart: 2_000,
      }),
    ])
    const user = userEvent.setup()
    await openEditor()
    let release = () => {}
    const hold = new Promise<void>((resolve) => {
      release = resolve
    })
    const submitted = serveSubtitles(
      [],
      (source) =>
        subtitleJob(source, {
          sentences: [said(500, 1_500, '前一句'), said(2_500, 3_500, '后一句')],
        }),
      hold,
    )
    const panel = await openCaptions(user)
    await user.click(recognizeButton(panel))
    await waitFor(() => expect(recognizeButton(panel)).toHaveTextContent('识别中…'))
    expect(recognizeButton(panel)).toHaveAttribute('aria-disabled', 'true')
    expect(within(panel).getByText('正在识别 2 个视频片段的字幕，可继续编辑')).toBeVisible()
    // 识别中再点不会再发起
    await user.click(recognizeButton(panel))
    release()
    await waitSaved(() =>
      expect(savedSceneLines()).toEqual([
        ['前一句', 0.5, 1, 'clip-1'],
        ['后一句', 2.5, 1, 'clip-2'],
      ]),
    )
    expect(submitted).toEqual([TAKE_A])
    expect(recognizeButton(panel)).toHaveTextContent(/^识别$/)
    expect(within(panel).queryByText(/^正在识别/)).toBeNull()
  })

  it('这条素材正在识别：不再发起，等着它', async () => {
    await putFilm([clipA])
    const user = userEvent.setup()
    await openEditor()
    const submitted = serveSubtitles([
      subtitleJob(TAKE_A, { status: 'submitted', sentences: null }),
    ])
    const panel = await openCaptions(user)
    await user.click(recognizeButton(panel))
    await act(() => new Promise((resolve) => setTimeout(resolve, 300)))
    expect(submitted).toEqual([])
    expect(recognizeButton(panel)).toHaveTextContent('识别中…')
    expect(within(panel).getByText('正在识别 1 个视频片段的字幕，可继续编辑')).toBeVisible()
  })

  it('已经有字幕的片段、关闭了原声又没分离的片段不识别，别的照常', async () => {
    await putFilm(
      [
        clipA,
        video({
          id: 'clip-2',
          label: '静音',
          src: URL_B,
          start: 2_000,
          duration: 1_500,
          muted: true,
        }),
        video({ id: 'clip-3', label: '有声', src: URL_B, start: 4_000, duration: 1_500 }),
      ],
      [sceneLine('a1', 0, 1_000, 'clip-1')],
    )
    const user = userEvent.setup()
    await openEditor()
    const submitted = serveSubtitles([
      subtitleJob(TAKE_A, { sentences: [said(1_200, 1_800, '不会写进去')] }),
      subtitleJob(TAKE_B, { sentences: [said(100, 900, '有声的话')] }),
    ])
    const panel = await openCaptions(user)
    await user.click(recognizeButton(panel))
    await waitSaved(() =>
      expect(savedSceneLines()).toEqual([
        ['字幕 a1', 0, 1, 'clip-1'],
        ['有声的话', 4.1, 0.8, 'clip-3'],
      ]),
    )
    expect(submitted).toEqual([])
  })

  it('一个片段识别失败：其余照常写进去，提示失败的片段，可以再点重试；识别出来没有话的片段也提示', async () => {
    await putFilm([
      clipA,
      clipB,
      video({ id: 'clip-3', label: '安静', src: URL_SILENT, start: 4_000 }),
    ])
    const user = userEvent.setup()
    await openEditor([...takes, ...quietTakes])
    const submitted = serveSubtitles(
      [
        subtitleJob(TAKE_A, { status: 'failed', sentences: null }),
        subtitleJob(TAKE_B, { sentences: [said(200, 1_000, '照常写')] }),
        subtitleJob(TAKE_SILENT, { sentences: [] }),
      ],
      (source) => subtitleJob(source, { status: 'failed', sentences: null }),
    )
    const panel = await openCaptions(user)
    await user.click(recognizeButton(panel))
    await waitSaved(() => expect(savedSceneLines()).toEqual([['照常写', 2.2, 0.8, 'clip-2']]))
    expect(await screen.findByText('A · 镜头 1 的字幕识别失败，请点击「识别」重试')).toBeVisible()
    expect(await screen.findByText('安静 未识别到口播内容，未新增字幕')).toBeVisible()
    // 上次失败了的那条重新发起一次
    expect(submitted).toEqual([TAKE_A])
    await waitFor(() => expect(recognizeButton(panel)).not.toHaveAttribute('aria-disabled'))
    await user.click(recognizeButton(panel))
    await waitFor(() => expect(submitted).toEqual([TAKE_A, TAKE_A]))
  })

  it('一句话跨过两个相接的片段：第一次写进前一个片段名下、不提示归属；再点识别，在「识别」旁提示字幕归起始片段，不再写、不再发起', async () => {
    await putFilm([
      video({ label: '前半', src: URL_A, duration: 2_000 }),
      video({
        id: 'clip-2',
        label: '后半',
        src: URL_A,
        start: 2_000,
        duration: 2_000,
        mediaStart: 2_000,
      }),
    ])
    const user = userEvent.setup()
    await openEditor()
    const submitted = serveSubtitles([
      subtitleJob(TAKE_A, { sentences: [said(1_500, 2_500, '跨过接缝的一句')] }),
    ])
    const elsewhereText = '字幕归口播起始的片段，未新增字幕'
    const panel = await openCaptions(user)
    await user.click(recognizeButton(panel))
    await waitSaved(() => expect(savedSceneLines()).toEqual([['跨过接缝的一句', 1.5, 1, 'clip-1']]))
    await act(() => new Promise((resolve) => setTimeout(resolve, 300)))
    expect(screen.queryByRole('tooltip')).toBeNull()

    await waitFor(() => expect(recognizeButton(panel)).not.toHaveAttribute('aria-disabled'))
    await user.click(recognizeButton(panel))
    await waitFor(() => expect(recognizeButton(panel)).toHaveAccessibleDescription(elsewhereText))
    expect(savedSceneLines()).toEqual([['跨过接缝的一句', 1.5, 1, 'clip-1']])
    expect(submitted).toEqual([])
  })

  it('没有可识别的片段时「识别」置灰，点了说明原因', async () => {
    const user = userEvent.setup()
    await openEditor()
    const panel = await openCaptions(user)
    expect(recognizeButton(panel)).toHaveAttribute('aria-disabled', 'true')
    await user.click(recognizeButton(panel))
    expect(await screen.findByRole('tooltip')).not.toBeEmptyDOMElement()
  })

  it('视频片段都关了原声：「识别」置灰，说明原因', async () => {
    await putFilm([{ ...clipA, muted: true }])
    const user = userEvent.setup()
    await openEditor()
    // 素材片读完了才知道片段对不对得上素材
    await shot(/^出片 A 镜头 1，/)
    const panel = await openCaptions(user)
    expect(recognizeButton(panel)).toHaveAttribute('aria-disabled', 'true')
    await user.click(recognizeButton(panel))
    expect(await screen.findByRole('tooltip')).not.toBeEmptyDOMElement()
  })
})

describe('final-cut 编辑器 · 字幕跟着视频片段、配音片段走', () => {
  /** 画面 1：视频 0–4 秒；字幕：它的两句 0.5–1 秒、2.5–3 秒，手动加的一句 6–7 秒。 */
  const open = async () => {
    await putFilm(
      [video({ label: 'A · 镜头 1', src: URL_A, duration: 4_000 })],
      [
        sceneLine('a1', 500, 500, 'clip-1'),
        sceneLine('b2', 2_500, 500, 'clip-1'),
        sceneLine('m3', 6_000, 1_000),
      ],
    )
    const user = userEvent.setup()
    await openEditor()
    return user
  }
  const lane = () => screen.getByRole('group', { name: '画面 1' })
  const videoBodies = () => within(lane()).getAllByRole('button', { name: /^选中：/ })
  /** 拖片段：测试里时间线按一秒 100 像素排，拖 `dx` 像素就是想挪到第 `dx` × 10 毫秒。 */
  const drag = (target: HTMLElement, dx: number) => {
    fireEvent.pointerDown(target, { button: 0, pointerId: 1, clientX: 10, clientY: 50 })
    fireEvent.pointerMove(target, { pointerId: 1, clientX: 10 + dx, clientY: 50 })
    fireEvent.pointerUp(target, { pointerId: 1, clientX: 10 + dx, clientY: 50 })
  }
  const timingsOf = () => savedSceneLines().map(([text, start]) => [text, start])

  it('在时间线上拖视频片段：它的字幕挪同样的时间，手动加的不动；一步撤销都回去', async () => {
    const user = await open()
    const [body] = videoBodies()
    if (body === undefined) throw new Error('没有视频片段')
    drag(body, 100)
    await waitSaved(() =>
      expect(timingsOf()).toEqual([
        ['字幕 a1', 1.5],
        ['字幕 b2', 3.5],
        ['字幕 m3', 6],
      ]),
    )
    expect(savedClips()[0]).toContain('data-start="1"')
    await user.click(undoButton())
    await waitSaved(() =>
      expect(timingsOf()).toEqual([
        ['字幕 a1', 0.5],
        ['字幕 b2', 2.5],
        ['字幕 m3', 6],
      ]),
    )
    expect(savedClips()[0]).toContain('data-start="0"')
    expect(undoButton()).toHaveAttribute('aria-disabled', 'true')
  })

  it('拖视频片段：它的字幕上配的各语言配音（原文下不显示）跟着字幕挪；一步撤销都回去', async () => {
    const dub = (id: string, locale: string, caption: string, start: number) =>
      audio({
        id,
        label: `配音 ${id}`,
        src: `https://media.test/${id}.m4a`,
        start,
        duration: 500,
        dub: { locale, caption, trimmed: false, text: null, voice: null, speed: 1 },
      })
    await putFilm(
      [
        video({ label: 'A · 镜头 1', src: URL_A, duration: 4_000 }),
        dub('en-a1', 'en', 'cap-a1', 500),
        dub('de-b2', 'de', 'cap-b2', 2_500),
      ],
      [sceneLine('a1', 500, 500, 'clip-1'), sceneLine('b2', 2_500, 500, 'clip-1')],
    )
    const user = userEvent.setup()
    await openEditor()
    const dubStarts = () =>
      [
        ...new DOMParser()
          .parseFromString(savedFilm(), 'text/html')
          .querySelectorAll('audio[data-dub-of]'),
      ].map((element) => [element.id, Number(element.getAttribute('data-start'))])
    expect(screen.queryAllByRole('group', { name: /^配音 / })).toHaveLength(0)
    const [body] = videoBodies()
    if (body === undefined) throw new Error('没有视频片段')
    drag(body, 100)
    await waitSaved(() =>
      expect(dubStarts()).toEqual([
        ['en-a1', 1.5],
        ['de-b2', 3.5],
      ]),
    )
    await user.click(undoButton())
    await waitSaved(() =>
      expect(dubStarts()).toEqual([
        ['en-a1', 0.5],
        ['de-b2', 2.5],
      ]),
    )
  })

  it('删掉视频片段：它的字幕和变量一起删，手动加的留着；一步撤销都回来', async () => {
    const user = await open()
    const [body] = videoBodies()
    if (body === undefined) throw new Error('没有视频片段')
    await user.click(body)
    await user.keyboard('{Delete}')
    await waitSaved(() => expect(timingsOf()).toEqual([['字幕 m3', 6]]))
    expect(savedVariableTexts()).toEqual(['字幕 m3'])
    expect(savedClips()).toHaveLength(0)
    await user.click(undoButton())
    await waitSaved(() => expect(timingsOf()).toHaveLength(3))
    expect(savedClips()).toHaveLength(1)
  })

  it('开着波纹编辑删视频片段，后一段的字幕跟着补上来会压到别的字幕：不删，提示原因，片段还选中着', async () => {
    // 画面 1：视频 0–2 秒、2–4 秒；后一段的一句 2.5–3 秒，手动加的一句 0.6–1 秒。
    // 删掉前一段时后一段补到 0 秒，它的字幕挪到 0.5–1 秒，压到手动加的那句
    await putFilm(
      [
        video({ src: URL_A, duration: 2_000 }),
        video({ id: 'clip-2', label: 'B · 镜头 1', src: URL_B, start: 2_000, duration: 2_000 }),
      ],
      [sceneLine('m1', 600, 400), sceneLine('b2', 2_500, 500, 'clip-2')],
    )
    const user = userEvent.setup()
    await openEditor()
    const savedVersions = () => [
      savedVersion(),
      mockWorkspaceFile(CONVERSATION, SCENE_FILE)?.version,
    ]
    const versionsBefore = savedVersions()
    const [first] = videoBodies()
    if (first === undefined) throw new Error('没有视频片段')
    await user.click(first)
    expect(first).toHaveAttribute('aria-pressed', 'true')

    await user.keyboard('{Delete}')
    expect(
      (
        await within(screen.getByRole('region', { name: /Notifications/ })).findAllByRole(
          'listitem',
        )
      ).length,
    ).toBeGreaterThan(0)
    expect(videoBodies()).toHaveLength(2)
    expect(videoBodies()[0]).toHaveAttribute('aria-pressed', 'true')
    expect(undoButton()).toHaveAttribute('aria-disabled', 'true')
    // 过了自动保存的等待时间也不存：主文件和字幕场景都还是原来那一版
    await act(() => new Promise((resolve) => setTimeout(resolve, 1_500)))
    expect(savedVersions()).toEqual(versionsBefore)
  })

  it('切开以后挪后半段：切点以后的字幕跟着后半段走，切点以前的留在原处', async () => {
    const user = await open()
    editorRoot().focus()
    await user.keyboard('b')
    // 剃刀点在 2 秒处（一秒 100 像素）
    fireEvent.pointerDown(lane(), {
      button: 0,
      pointerId: 1,
      pointerType: 'mouse',
      clientX: 200,
      clientY: 10,
    })
    await waitSaved(() => expect(savedClips()).toHaveLength(2))
    const halfId = /id="(clip-[^"]+)"/.exec(
      savedClips().find((tag) => tag.includes('data-start="2"')) ?? '',
    )?.[1]
    expect(halfId).toBeDefined()
    expect(savedSceneLines().map(([text, , , owner]) => [text, owner])).toEqual([
      ['字幕 a1', 'clip-1'],
      ['字幕 b2', halfId],
      ['字幕 m3', null],
    ])

    editorRoot().focus()
    await user.keyboard('v')
    const second = videoBodies()[1]
    if (second === undefined) throw new Error('没有后半段')
    // 后半段从 2 秒挪到 4.5 秒
    drag(second, 450)
    await waitSaved(() =>
      expect(timingsOf()).toEqual([
        ['字幕 a1', 0.5],
        ['字幕 b2', 5],
        ['字幕 m3', 6],
      ]),
    )
  })

  it('English 下拖配音片段：它配的那句字幕和这句别的语言的配音挪同样的时间，视频片段不动；一步撤销都回去', async () => {
    const dub = (id: string, locale: string, caption: string, start: number) =>
      audio({
        id,
        label: `配音 ${id}`,
        src: `https://media.test/${id}.m4a`,
        start,
        duration: 500,
        dub: { locale, caption, trimmed: false, text: null, voice: null, speed: 1 },
      })
    await putFilm(
      [
        video({ label: 'A · 镜头 1', src: URL_A, duration: 4_000 }),
        dub('en-a1', 'en', 'cap-a1', 500),
        dub('de-a1', 'de', 'cap-a1', 500),
        dub('en-b2', 'en', 'cap-b2', 2_500),
      ],
      [sceneLine('a1', 500, 500, 'clip-1'), sceneLine('b2', 2_500, 500, 'clip-1')],
      // 保留原声时这种语言的配音片段不显示，先切到 AI 配音
      '{"en":{"mode":"dub","voice":null}}',
    )
    putMockWorkspaceFile(CONVERSATION, 'final-cut/locales/en.json', '{"cap_a1": "A one"}')
    const user = userEvent.setup()
    await openEditor()
    await user.click(
      within(within(toolbar()).getByRole('radiogroup', { name: '语言' })).getByRole('radio', {
        name: 'English（EN）',
      }),
    )
    const dubStarts = () =>
      [
        ...new DOMParser()
          .parseFromString(savedFilm(), 'text/html')
          .querySelectorAll('audio[data-dub-of]'),
      ].map((element) => [element.id, Number(element.getAttribute('data-start'))])
    const row = await screen.findByRole('group', { name: '配音' })
    const [first] = within(row).getAllByRole('button', { name: /^选中：/ })
    if (first === undefined) throw new Error('没有配音片段')

    // 0.5 秒挪到 1.2 秒
    drag(first, 120)
    await waitSaved(() =>
      expect(dubStarts()).toEqual([
        ['en-a1', 1.2],
        ['de-a1', 1.2],
        ['en-b2', 2.5],
      ]),
    )
    expect(timingsOf()).toEqual([
      ['字幕 a1', 1.2],
      ['字幕 b2', 2.5],
    ])
    expect(savedClips()[0]).toContain('data-start="0"')

    await user.click(undoButton())
    await waitSaved(() =>
      expect(dubStarts()).toEqual([
        ['en-a1', 0.5],
        ['de-a1', 0.5],
        ['en-b2', 2.5],
      ]),
    )
    expect(timingsOf()).toEqual([
      ['字幕 a1', 0.5],
      ['字幕 b2', 2.5],
    ])
    expect(undoButton()).toHaveAttribute('aria-disabled', 'true')
  })
})

/** 从镜头组出的素材片：照服务端存的样子，台词写在镜头文字的花括号里。 */
const scriptedTake = makeGenerationJob({
  id: TAKE_A,
  createdAt: '2026-09-01T10:00:00Z',
  outputUrl: URL_A,
  shotIndex: 1,
  durationMs: 6_000,
  metadata: { film_node: 'video-1' },
  request: {
    shot: {
      global_settings: '',
      timeline: [
        { timestamps: [0, 6], prompt: '她看向镜头说{We open at nine.}', image_indexes: [] },
      ],
    },
  },
})

/** 只读已有的字幕识别记录；记下发起识别的素材片。 */
const serveScriptSubtitles = () => {
  const submitted: string[] = []
  const done = makeGenerationJob({
    kind: 'subtitle',
    sourceJobId: TAKE_A,
    sentences: [{ startMs: 0, endMs: 1_500, text: 'We open at ten.', speaker: null, words: [] }],
  })
  server.use(
    http.get('*/api/generations', ({ request }) => {
      const params = new URL(request.url).searchParams
      if (params.get('kind') !== 'subtitle') return undefined
      const source = params.get('sourceJobId')
      return HttpResponse.json({ items: [done].filter((job) => job.sourceJobId === source) })
    }),
    http.post('*/api/generations/subtitles', async ({ request }) => {
      const { sourceJobId } = (await request.json()) as { sourceJobId: string }
      submitted.push(sourceJobId)
      return HttpResponse.json({ detail: '不该发起识别' }, { status: 500 })
    }),
  )
  return submitted
}

describe('final-cut 编辑器 · 字幕对照台词', () => {
  const panel = () => screen.getByRole('tabpanel', { name: /^字幕/ })
  const field = () => within(panel()).getByRole('textbox', { name: /^字幕文字 / })
  const adoptButton = () => within(panel()).queryByRole('button', { name: /^采用 .+ 的台词$/ })

  it('识别出的字幕和台词差一个词：原文下出现对照行，「采用」换成台词、对照行收起，撤销后回来；其它语言不显示；不发起识别', async () => {
    await putFilm(
      [video({ src: URL_A, duration: 2_000 })],
      [{ ...sceneLine('a1', 0, 1_500, 'clip-1'), text: 'We open at ten.' }],
    )
    putMockWorkspaceFile(CONVERSATION, 'final-cut/locales/en.json', '{}')
    const user = userEvent.setup()
    await openEditor([scriptedTake])
    const submitted = serveScriptSubtitles()
    await user.click(
      within(
        screen.getByRole('complementary', { name: '镜头、元素、模板、配乐、字幕和属性' }),
      ).getByRole('tab', { name: /^字幕/ }),
    )

    expect(await within(panel()).findByRole('deletion')).toHaveTextContent(/^ten$/)
    expect(within(panel()).getByRole('insertion')).toHaveTextContent(/^nine$/)
    expect(within(panel()).getByText('台词')).toBeVisible()

    const adopt = adoptButton()
    if (adopt === null) throw new Error('应有「采用」')
    await user.click(adopt)
    expect(field()).toHaveValue('We open at nine.')
    expect(adoptButton()).toBeNull()
    await waitSaved(() => expect(savedVariableTexts()).toEqual(['We open at nine.']))

    await user.click(undoButton())
    await waitFor(() => expect(field()).toHaveValue('We open at ten.'))
    expect(await within(panel()).findByRole('deletion')).toHaveTextContent(/^ten$/)

    const languages = within(panel()).getByRole('radiogroup', { name: '原文与译文' })
    await user.click(within(languages).getByRole('radio', { name: 'English（EN）' }))
    await waitFor(() => expect(within(panel()).queryByText('台词')).toBeNull())
    expect(adoptButton()).toBeNull()

    await user.click(within(languages).getByRole('radio', { name: '原文' }))
    expect(await within(panel()).findByRole('deletion')).toHaveTextContent(/^ten$/)
    expect(submitted).toEqual([])
  })
})
