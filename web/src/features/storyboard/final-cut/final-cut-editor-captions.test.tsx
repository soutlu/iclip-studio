import { openComposition } from '@hyperframes/sdk'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { audio, caption, fixtureCatalog, host, mainFile, video } from '@/testing/final-cut'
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
  previewPages,
  previewSettled,
  putFilm,
  quietTakes,
  savedClips,
  savedFilm,
  savedSceneEntries as savedLines,
  savedSceneLines,
  savedSceneStyles as savedStyles,
  savedVariableTexts,
  savedVersion,
  sceneLine,
  setUpEditorCase,
  takes,
  tearDownEditorCase,
  twoVideos,
  undoButton,
  waitSaved,
} from '@/testing/final-cut-editor'
import { makeGenerationJob } from '@/testing/generation-job'
import { server } from '@/testing/mocks/server'
import { putMockProjectMain } from '@/testing/mocks/whole-film'
import { mockWorkspaceFile, putMockWorkspaceFile } from '@/testing/mocks/workspace'
import type { GenerationJob } from '../storyboard.api'
import {
  CAPTIONS_PATH,
  CAPTIONS_PROBLEM_TEXT,
  NO_CAPTION_STYLE,
  captionFontSize,
  captionsHostElement,
  captionsScene,
  captionStyleOf,
  captionStyleRule,
  captionStyles,
  captionVariable,
  withCaptionStyleRule,
  type CaptionStyle,
} from './composition/captions'

vi.mock('mediabunny', async () => (await import('@/testing/final-cut-media')).mediabunnyMock())
vi.setConfig({ testTimeout: 15_000 })

beforeEach(setUpEditorCase)
afterEach(tearDownEditorCase)

const CANVAS = { width: 720, height: 1280 }
const SCENE = `final-cut/${CAPTIONS_PATH}`
const PLAYFAIR_LINK = '<link rel="stylesheet" href="vendor/fonts/families/playfair-display.css">'

const side = () => screen.getByRole('complementary', { name: '镜头、元素、模板、配乐、字幕和属性' })
const panel = () => screen.getByRole('tabpanel', { name: /^字幕/ })
const openCaptionsTab = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(within(side()).getByRole('tab', { name: /^字幕/ }))
  return panel()
}
const savedScene = () => mockWorkspaceFile(CONVERSATION, SCENE)?.content ?? ''
const clipOf = (text: string) => screen.getByRole('group', { name: new RegExp(`^${text}，`) })
const bodyOf = (text: string) =>
  within(clipOf(text)).getByRole('button', { name: new RegExp(`^选中：${text}，`) })
const drag = (target: HTMLElement, dx: number) => {
  fireEvent.pointerDown(target, { button: 0, pointerId: 1, clientX: 10, clientY: 50 })
  fireEvent.pointerMove(target, { pointerId: 1, clientX: 10 + dx, clientY: 50 })
  fireEvent.pointerUp(target, { pointerId: 1, clientX: 10 + dx, clientY: 50 })
}

const threeLines = [
  caption({ id: 'cap-a1', variable: 'cap_a1', start: 0, duration: 1_000, text: '第一句' }),
  caption({ id: 'cap-b2', variable: 'cap_b2', start: 1_500, duration: 1_000, text: '第二句' }),
  caption({ id: 'cap-c3', variable: 'cap_c3', start: 3_000, duration: 1_000, text: '第三句' }),
]

const openStyled = async (
  captions = threeLines,
  own: Readonly<Record<string, Partial<CaptionStyle>>> = {},
  track: Partial<CaptionStyle> = {},
) => {
  const sceneDoc = await openComposition(captionsScene(CANVAS, fixtureCatalog, captions))
  for (const [id, style] of Object.entries(own))
    sceneDoc.setStyle(id, captionStyles(style, fixtureCatalog, CANVAS))
  const scene = withCaptionStyleRule(
    sceneDoc.serialize(),
    captionStyleRule(NO_CAPTION_STYLE, track, fixtureCatalog, CANVAS),
  )
  const main = await openComposition(
    mainFile([video({ src: URL_A, duration: 2_000 }), audio({ duration: 4_000 })], CANVAS),
  )
  main.addElement('film', 99, captionsHostElement(CANVAS, 4_000))
  for (const each of captions) main.declareVariable(captionVariable(each))
  putMockWorkspaceFile(CONVERSATION, SCENE, scene)
  putMockProjectMain(CONVERSATION, main.serialize())
  const user = userEvent.setup()
  await openEditor()
  return user
}

const subtitleJob = (sourceJobId: string, overrides: Partial<GenerationJob> = {}): GenerationJob =>
  makeGenerationJob({ kind: 'subtitle', sourceJobId, sentences: [], ...overrides })
const said = (startMs: number, endMs: number, text: string) => ({
  startMs,
  endMs,
  text,
  speaker: null,
  words: [],
})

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

describe('final-cut 编辑器 · 字幕编辑与样式', () => {
  it('字幕页签添加字幕自动聚焦、同处再加置灰、回车换行同步变量与场景、删除清空', async () => {
    const user = userEvent.setup()
    putMockProjectMain(CONVERSATION, twoVideos())
    await openEditor()
    await openCaptionsTab(user)
    const addButton = () => within(panel()).getByRole('button', { name: '在播放头处添加字幕' })

    await user.click(addButton())
    const field = await within(panel()).findByRole('textbox', {
      name: '字幕文字 00:00.00 – 00:02.00',
    })
    expect(field).toHaveFocus()
    expect(addButton()).toHaveAttribute('aria-disabled', 'true')

    await user.clear(field)
    await user.type(field, '第一句{Enter}第二行')
    await waitSaved(() => expect(savedVariableTexts()).toEqual(['第一句\n第二行']))
    await waitSaved(() => expect(savedScene()).toContain('>第一句<br>第二行</div>'))

    await user.click(
      within(panel()).getByRole('button', { name: '删除 00:00.00 – 00:02.00 的字幕' }),
    )
    await waitSaved(() => expect(savedVariableTexts()).toEqual([]))
    expect(savedScene()).not.toContain('class="clip caption"')
  })

  it('字幕宿主带取值时禁用导出并在字幕页签显示告警', async () => {
    const user = userEvent.setup()
    const badHost = captionsHostElement(CANVAS, 2_000).replace(
      'data-no-timeline',
      'data-no-timeline data-variable-values="{}"',
    )
    putMockProjectMain(
      CONVERSATION,
      mainFile([video({ src: URL_A })], CANVAS).replace(
        '</div>\n</body>',
        `${badHost}\n</div>\n</body>`,
      ),
    )
    putMockWorkspaceFile(CONVERSATION, SCENE, captionsScene(CANVAS, fixtureCatalog))
    await openEditor()
    expect(screen.getByRole('button', { name: '导出' })).toHaveAttribute('aria-disabled', 'true')
    await openCaptionsTab(user)
    expect(within(panel()).getByRole('alert')).toHaveTextContent(CAPTIONS_PROBLEM_TEXT)
  })

  it('时间线字幕拖移碰撞停止、把手裁剪、行头隐藏、多选与视频联动移动删除及撤销', async () => {
    const user = await openStyled()
    const hostHidden = () =>
      new DOMParser()
        .parseFromString(savedFilm(), 'text/html')
        .getElementById('captions')
        ?.hasAttribute('data-hidden')

    // 拖移碰到后一句停住 + 把手裁剪结尾 + 撤销恢复
    drag(bodyOf('第一句'), 80)
    await waitSaved(() => expect(savedLines()[0]).toEqual(['cap-a1', 0.5, 1]))
    await user.click(bodyOf('第二句'))
    const end = within(clipOf('第二句')).getByRole('slider', { name: '裁剪结尾' })
    end.focus()
    await user.keyboard('{ArrowLeft}')
    await waitSaved(() => expect(savedLines()[1]).toEqual(['cap-b2', 1.5, 0.9]))
    await user.click(undoButton())
    await user.click(undoButton())
    await waitSaved(() => expect(savedLines()[0]).toEqual(['cap-a1', 0, 1]))

    // 行头眼睛切换隐藏标记在字幕宿主上
    await user.click(screen.getByRole('button', { name: '隐藏字幕' }))
    await waitSaved(() => expect(hostHidden()).toBe(true))
    await user.click(screen.getByRole('button', { name: '显示字幕' }))
    await waitSaved(() => expect(hostHidden()).toBe(false))

    // 与视频多选一起移动与删除，单步撤销恢复
    await user.click(within(screen.getByRole('group', { name: '画面 1' })).getByRole('button'))
    await user.keyboard('{Shift>}')
    await user.click(bodyOf('第三句'))
    await user.keyboard('{/Shift}')
    drag(bodyOf('第三句'), 350)
    await waitSaved(() => expect(savedLines()[2]).toEqual(['cap-c3', 3.5, 1]))
    expect(savedClips()[0]).toContain('data-start="0.5"')

    await user.keyboard('{Delete}')
    await waitSaved(() => expect(savedClips()).toHaveLength(0))
    expect(savedLines().map(([id]) => id)).toEqual(['cap-a1', 'cap-b2'])
    await user.click(undoButton())
    await waitSaved(() => expect(savedClips()).toHaveLength(1))
    expect(savedLines()).toHaveLength(3)
  })

  it('字幕属性与样式：改字、延长受后句约束；全局样式与单句「单独设置」互不干扰且可撤销', async () => {
    const user = await openStyled(threeLines, { 'cap-c3': { color: '#00ff00' } })
    await user.click(bodyOf('第一句'))
    const inspector = within(screen.getByRole('tabpanel', { name: '属性' }))

    // 属性改字与延长时长
    const field = inspector.getByRole('textbox', { name: '内容' })
    await user.clear(field)
    await user.type(field, '改过的{Enter}两行')
    await waitSaved(() => expect(savedScene()).toContain('>改过的<br>两行</div>'))
    await user.click(inspector.getByRole('button', { name: '延长 0.5 秒' }))
    await waitSaved(() => expect(savedLines()[0]).toEqual(['cap-a1', 0, 1.5]))
    expect(inspector.getByRole('button', { name: '延长 0.5 秒' })).toBeDisabled()

    // 关闭「单独设置」改全局字体、颜色与字号：写入全局规则、链上字体、不覆盖已单独设置的第三句
    await user.click(bodyOf('第二句'))
    await user.click(inspector.getByRole('button', { name: '字体：默认' }))
    await user.click(screen.getByRole('menuitemradio', { name: 'Playfair Display' }))
    await waitSaved(() => expect(captionStyleOf(savedScene()).font).toBe('Playfair Display'))
    expect(savedFilm()).toContain(PLAYFAIR_LINK)
    expect(savedStyles()['cap-c3']).toBe('color: #00ff00')

    const size = captionFontSize(CANVAS)
    await user.click(inspector.getByRole('button', { name: `字号 ${size} px，点击可直接输入` }))
    await user.keyboard('60{Enter}')
    await waitSaved(() => expect(captionStyleOf(savedScene()).fontSize).toBe(60))

    // 开启「单独设置」后改颜色只改该句；关闭清除行内样式，撤销还原
    const own = inspector.getByRole('switch', { name: '单独设置' })
    await user.click(own)
    await waitSaved(() => expect(savedStyles()['cap-b2']).toContain('Playfair Display'))
    const hex = inspector.getByRole('textbox', { name: '颜色' })
    await user.clear(hex)
    await user.type(hex, '#ff3366')
    await waitSaved(() => expect(savedStyles()['cap-b2']).toContain('color: #ff3366;'))
    expect(captionStyleOf(savedScene()).color).toBeNull()
    await user.click(own)
    await waitSaved(() => expect(savedStyles()['cap-b2'] ?? '').toBe(''))
    await user.click(undoButton())
    await waitSaved(() => expect(savedStyles()['cap-b2']).toContain('color: #ff3366;'))
  })

  it('字幕页签选中与跳播联动：点时间落在可见帧，选带文字元素自动切到「画面文字」', async () => {
    const late = caption({
      id: 'cap-c3',
      variable: 'cap_c3',
      start: 3_010,
      duration: 990,
      text: '第三句',
    })
    const main = await openComposition(
      mainFile(
        [
          video({ src: URL_A, duration: 2_000 }),
          host({ id: 'title-1', start: 1_000, duration: 2_000 }),
        ],
        CANVAS,
      ),
    )
    const lines = [...threeLines.slice(0, 2), late]
    main.addElement('film', 99, captionsHostElement(CANVAS, 4_000))
    for (const line of lines) main.declareVariable(captionVariable(line))
    putMockProjectMain(CONVERSATION, main.serialize())
    putMockWorkspaceFile(CONVERSATION, SCENE, captionsScene(CANVAS, fixtureCatalog, lines))
    const user = userEvent.setup()
    await openEditor()
    await previewSettled()
    await openCaptionsTab(user)

    // 点第三句非帧边界时间（3.01s）：发送的 seek 落在可见帧区间 [3010, 4000) 且停在字幕页签
    await user.click(within(panel()).getByRole('button', { name: '00:03.01 – 00:04.00' }))
    await waitFor(() => {
      const seek = previewPages.latest().commands.findLast((command) => command.type === 'seek')
      const ms = seek?.type === 'seek' ? seek.ms : 0
      expect(ms).toBeGreaterThanOrEqual(3_010)
      expect(ms).toBeLessThan(4_000)
    })
    expect(panel()).toBeVisible()

    // 选中元素切到「画面文字」，手动切回「字幕」保持直到选区变化
    const viewOf = (name: RegExp) =>
      within(screen.getByRole('radiogroup', { name: '字幕或画面文字' })).getByRole('radio', {
        name,
      })
    await user.click(screen.getByRole('button', { name: /^选中：测试可填项，/ }))
    expect(viewOf(/^画面文字/)).toBeChecked()
    await user.click(viewOf(/^字幕/))
    expect(viewOf(/^字幕/)).toBeChecked()
  })
})

describe('final-cut 编辑器 · 识别、随视频同步与台词对照', () => {
  const clipA = video({ label: 'A · 镜头 1', src: URL_A, duration: 2_000 })
  const clipB = video({
    id: 'clip-2',
    label: 'B · 镜头 1',
    src: URL_B,
    start: 2_000,
    duration: 1_500,
  })
  const recognizeButton = () => within(panel()).getByRole('button', { name: /^(识别|识别中…)$/ })

  it('字幕识别：复用已有记录、跳过已有字幕和静音片段、同素材多段合并发一次并支持部分失败重试与撤销', async () => {
    // 1. 已有记录直接入轨（跳过已有字幕和静音片段），一步撤销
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
    await openCaptionsTab(user)
    await user.click(recognizeButton())
    await waitSaved(() =>
      expect(savedSceneLines()).toEqual([
        ['字幕 a1', 0, 1, 'clip-1'],
        ['有声的话', 4.1, 0.8, 'clip-3'],
      ]),
    )
    expect(submitted).toEqual([])
    expect(recognizeButton()).toHaveAttribute('aria-disabled', 'true')
    await user.click(undoButton())
    await waitSaved(() => expect(savedSceneLines()).toEqual([['字幕 a1', 0, 1, 'clip-1']]))
  })

  it('无记录时同素材两段只发起一次识别；部分失败时其余照常入轨并允许重试', async () => {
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
      video({ id: 'clip-3', label: '安静', src: URL_SILENT, start: 4_000 }),
    ])
    const user = userEvent.setup()
    await openEditor([...takes, ...quietTakes])
    let attempt = 0
    const submitted = serveSubtitles(
      [
        subtitleJob(TAKE_A, { status: 'failed', sentences: null }),
        subtitleJob(TAKE_SILENT, { sentences: [] }),
      ],
      (source) => {
        attempt += 1
        return attempt === 1
          ? subtitleJob(source, { status: 'failed', sentences: null })
          : subtitleJob(source, {
              sentences: [said(500, 1_500, '前一句'), said(2_500, 3_500, '后一句')],
            })
      },
    )
    await openCaptionsTab(user)
    await user.click(recognizeButton())
    await waitFor(() => expect(submitted).toEqual([TAKE_A]))
    await waitFor(() => expect(recognizeButton()).not.toHaveAttribute('aria-disabled'))

    // 点击重试后一次发起、两段各落各自字幕
    await user.click(recognizeButton())
    await waitSaved(() =>
      expect(savedSceneLines()).toEqual([
        ['前一句', 0.5, 1, 'clip-1'],
        ['后一句', 2.5, 1, 'clip-2'],
      ]),
    )
    expect(submitted).toEqual([TAKE_A, TAKE_A])
  })

  it('视频拖动、切开、删除带动所属字幕与配音同步，波纹冲突时阻止删除不落盘', async () => {
    const dub = (id: string, locale: string, captionId: string, start: number) =>
      audio({
        id,
        label: `配音 ${id}`,
        src: `https://media.test/${id}.m4a`,
        start,
        duration: 500,
        dub: { locale, caption: captionId, trimmed: false, text: null, voice: null, speed: 1 },
      })
    await putFilm(
      [
        video({ label: 'A · 镜头 1', src: URL_A, duration: 4_000 }),
        dub('en-a1', 'en', 'cap-a1', 500),
        dub('de-b2', 'de', 'cap-b2', 2_500),
      ],
      [
        sceneLine('a1', 500, 500, 'clip-1'),
        sceneLine('b2', 2_500, 500, 'clip-1'),
        sceneLine('m3', 6_000, 1_000),
      ],
    )
    const user = userEvent.setup()
    await openEditor()
    const lane = () => screen.getByRole('group', { name: '画面 1' })
    const videoBodies = () => within(lane()).getAllByRole('button', { name: /^选中：/ })
    const dubStarts = () =>
      [
        ...new DOMParser()
          .parseFromString(savedFilm(), 'text/html')
          .querySelectorAll('audio[data-dub-of]'),
      ].map((element) => [element.id, Number(element.getAttribute('data-start'))])

    // 1. 拖视频带动所属字幕和隐藏的多语言配音，手动字幕不动，一步撤销还原
    const [first] = videoBodies()
    if (first === undefined) throw new Error('没有视频片段')
    drag(first, 100)
    await waitSaved(() =>
      expect(savedSceneLines().map(([text, start]) => [text, start])).toEqual([
        ['字幕 a1', 1.5],
        ['字幕 b2', 3.5],
        ['字幕 m3', 6],
      ]),
    )
    expect(dubStarts()).toEqual([
      ['en-a1', 1.5],
      ['de-b2', 3.5],
    ])
    await user.click(undoButton())
    await waitSaved(() => expect(dubStarts()[0]).toEqual(['en-a1', 0.5]))

    // 2. 切开视频后后半段字幕归属随动
    editorRoot().focus()
    await user.keyboard('b')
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
    expect(savedSceneLines().map(([text, , , owner]) => [text, owner])).toEqual([
      ['字幕 a1', 'clip-1'],
      ['字幕 b2', halfId],
      ['字幕 m3', null],
    ])

    // 3. 删除前半段连带删掉其字幕，手动字幕保留
    editorRoot().focus()
    await user.keyboard('v')
    const [left] = videoBodies()
    if (left === undefined) throw new Error('没有前半段')
    await user.click(left)
    await user.keyboard('{Delete}')
    await waitSaved(() => expect(savedClips()).toHaveLength(1))
    expect(savedSceneLines().map(([text]) => text)).toEqual(['字幕 b2', '字幕 m3'])
  })

  it('波纹删除后段字幕冲突时阻止落盘并保持原选区', async () => {
    await putFilm(
      [clipA, { ...clipB, duration: 2_000 }],
      [sceneLine('m1', 600, 400), sceneLine('b2', 2_500, 500, 'clip-2')],
    )
    const user = userEvent.setup()
    await openEditor()
    const versionsBefore = [savedVersion(), mockWorkspaceFile(CONVERSATION, SCENE_FILE)?.version]
    const [first] = within(screen.getByRole('group', { name: '画面 1' })).getAllByRole('button', {
      name: /^选中：/,
    })
    if (first === undefined) throw new Error('没有视频片段')
    await user.click(first)
    await user.keyboard('{Delete}')
    expect(
      (
        await within(screen.getByRole('region', { name: /Notifications/ })).findAllByRole(
          'listitem',
        )
      ).length,
    ).toBeGreaterThan(0)
    await act(() => new Promise((resolve) => setTimeout(resolve, 150)))
    expect([savedVersion(), mockWorkspaceFile(CONVERSATION, SCENE_FILE)?.version]).toEqual(
      versionsBefore,
    )
  })

  it('识别字幕与分镜台词有差异时在原文下显示对照并可一键采用或撤销，外语下隐藏对照', async () => {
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
    await putFilm(
      [video({ src: URL_A, duration: 2_000 })],
      [{ ...sceneLine('a1', 0, 1_500, 'clip-1'), text: 'We open at ten.' }],
    )
    putMockWorkspaceFile(CONVERSATION, 'final-cut/locales/en.json', '{}')
    const user = userEvent.setup()
    await openEditor([scriptedTake])
    const submitted = serveSubtitles([
      subtitleJob(TAKE_A, { sentences: [said(0, 1_500, 'We open at ten.')] }),
    ])
    await openCaptionsTab(user)

    expect(await within(panel()).findByRole('deletion')).toHaveTextContent(/^ten$/)
    expect(within(panel()).getByRole('insertion')).toHaveTextContent(/^nine$/)
    await user.click(within(panel()).getByRole('button', { name: /^采用 .+ 的台词$/ }))
    await waitSaved(() => expect(savedVariableTexts()).toEqual(['We open at nine.']))

    await user.click(undoButton())
    await waitFor(() =>
      expect(within(panel()).getByRole('textbox', { name: /^字幕文字 / })).toHaveValue(
        'We open at ten.',
      ),
    )

    const languages = within(panel()).getByRole('radiogroup', { name: '原文与译文' })
    await user.click(within(languages).getByRole('radio', { name: 'English（EN）' }))
    await waitFor(() =>
      expect(within(panel()).queryByRole('button', { name: /^采用 .+ 的台词$/ })).toBeNull(),
    )
    expect(submitted).toEqual([])
  })
})
