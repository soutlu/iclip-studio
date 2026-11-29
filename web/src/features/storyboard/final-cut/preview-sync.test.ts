import type { JsonPatchOp } from '@hyperframes/sdk'
import { describe, expect, it } from 'vitest'
import { FONT_BLOCK_END, FONT_BLOCK_START } from './composition/film'
import { previewSync, type PreviewCaptions, type PreviewFilm } from './preview-sync'
import type { PatchChange } from './undo-history'

const HEAD = '<head><base href="https://p.test/files/token-1/"><!-- fonts --></head>'
const SHOWN: PreviewFilm = {
  html: `<!doctype html><html>${HEAD}<body><div id="film"></div></body></html>`,
  runtimeSrc: 'https://p.test/runtime.js',
  revision: 4,
  step: null,
  locale: null,
  filesRevision: 0,
  captions: null,
}

const main = (...patches: JsonPatchOp[]): PatchChange => ({
  file: 'index.html',
  patches,
  inversePatches: [],
})

const totalChange = (before: number, after: number): PatchChange => ({
  file: 'index.html',
  patches: [{ op: 'replace', path: '/metadata/duration', value: after }],
  inversePatches: [{ op: 'replace', path: '/metadata/duration', value: before }],
})

const next = (...changes: PatchChange[]): PreviewFilm => ({
  ...SHOWN,
  html: SHOWN.html.replace('<div id="film">', '<div id="film" data-duration="5">'),
  revision: SHOWN.revision + 1,
  step: changes,
})

const VIDEO = {
  html: '<video id="v9" data-hf-id="v9" data-start="1" data-duration="2" preload="auto"></video>',
  parentId: 'film',
  siblingIndex: 0,
}
const AUDIO = { html: '<audio id="a9" data-hf-id="a9"></audio>', parentId: 'film', siblingIndex: 0 }
const HOST = {
  html: '<div id="h9" data-hf-id="h9" data-composition-src="compositions/title.html"></div>',
  parentId: 'film',
  siblingIndex: 0,
}
const MOVE: JsonPatchOp = { op: 'replace', path: '/elements/v1/timing/start', value: 3 }

describe('主文件热更新与整份重载', () => {
  it.each<[string, JsonPatchOp[]]>([
    [
      '挪动、改时长、换行',
      [
        MOVE,
        { op: 'replace', path: '/elements/v1/timing/duration', value: 2 },
        { op: 'replace', path: '/elements/v1/timing/trackIndex', value: 1 },
      ],
    ],
    [
      '加视频与音频',
      [
        { op: 'add', path: '/elements/v9', value: VIDEO },
        { op: 'add', path: '/elements/a9', value: AUDIO },
      ],
    ],
    [
      '删视频与宿主',
      [
        { op: 'remove', path: '/elements/v1' },
        { op: 'remove', path: '/elements/h1' },
      ],
    ],
    [
      '隐藏、静音、音量、入点与层级',
      [
        { op: 'add', path: '/elements/v1/attributes/data-hidden', value: '' },
        { op: 'remove', path: '/elements/v1/attributes/muted' },
        { op: 'replace', path: '/elements/a1/attributes/data-volume', value: '0.5' },
        { op: 'replace', path: '/elements/v1/attributes/data-media-start', value: '2' },
        { op: 'replace', path: '/elements/v1/inlineStyles/zIndex', value: '3' },
      ],
    ],
    [
      '画布位移、缩放与旋转',
      [
        { op: 'add', path: '/elements/v1/attributes/data-hf-edit-base-x', value: '0' },
        { op: 'add', path: '/elements/v1/attributes/data-x', value: '12' },
        { op: 'add', path: '/elements/v1/inlineStyles/width', value: '300px' },
        { op: 'add', path: '/elements/v1/inlineStyles/boxSizing', value: 'border-box' },
        { op: 'add', path: '/elements/v1/inlineStyles/rotate', value: '15deg' },
      ],
    ],
  ])('直接热打：%s', (_name, patches) => {
    expect(previewSync(SHOWN, next(main(...patches)))).toEqual({
      kind: 'live',
      patches,
      captions: [],
    })
  })

  it('总长变长/不变与多步补丁按序热打；总长变短或未知旧时长重载', () => {
    const rm = { op: 'remove', path: '/elements/v1' } as const
    const longer = totalChange(2, 3)
    expect(previewSync(SHOWN, next(main(rm), longer))).toEqual({
      kind: 'live',
      patches: [rm, ...longer.patches],
      captions: [],
    })
    expect(previewSync(SHOWN, next(totalChange(8, 8)))).toMatchObject({ kind: 'live' })
    expect(previewSync(SHOWN, next(totalChange(8, 6.5)))).toEqual({ kind: 'reload' })
    expect(
      previewSync(SHOWN, next(main({ op: 'replace', path: '/metadata/duration', value: 9 }))),
    ).toEqual({ kind: 'reload' })
  })

  it.each<[string, JsonPatchOp]>([
    ['加宿主元素', { op: 'add', path: '/elements/h9', value: HOST }],
    [
      '改元素变量值',
      { op: 'replace', path: '/elements/h1/attributes/data-variable-values', value: '{}' },
    ],
    ['改变量值', { op: 'replace', path: '/variables/cap_1', value: '新的字' }],
    ['声明变量', { op: 'add', path: '/variableDeclarations/cap_9', value: { id: 'cap_9' } }],
    ['改脚本', { op: 'replace', path: '/script/gsap', value: '' }],
    [
      '未支持属性',
      { op: 'replace', path: '/elements/v1/attributes/data-playback-rate', value: '2' },
    ],
    ['未支持样式', { op: 'replace', path: '/elements/v1/inlineStyles/opacity', value: '0' }],
    ['改元素文本', { op: 'replace', path: '/elements/t1/text', value: '新的字' }],
  ])('包含需重载的补丁即整份重载：%s', (_name, patch) => {
    expect(previewSync(SHOWN, next(main(MOVE, patch)))).toEqual({ kind: 'reload' })
  })

  it('宿主改时长重载但挪动/换行热打；环境、语言、序号、head 或未知文件变化均重载', () => {
    const withHost = (...changes: PatchChange[]): PreviewFilm => {
      const film = next(...changes)
      return { ...film, html: film.html.replace('</div></body>', `${HOST.html}</div></body>`) }
    }
    expect(
      previewSync(
        SHOWN,
        withHost(main({ op: 'replace', path: '/elements/h9/timing/duration', value: 2 })),
      ),
    ).toEqual({ kind: 'reload' })
    expect(
      previewSync(
        SHOWN,
        withHost(
          main(
            { op: 'replace', path: '/elements/h9/timing/start', value: 1 },
            { op: 'replace', path: '/elements/h9/timing/trackIndex', value: 2 },
          ),
        ),
      ),
    ).toMatchObject({ kind: 'live' })

    const movement = main(MOVE)
    const reloads: [PreviewFilm | null, PreviewFilm][] = [
      [SHOWN, next(movement, { ...movement, file: 'compositions/captions.html' })],
      [SHOWN, next(movement, { ...movement, file: 'compositions/title.html' })],
      [
        SHOWN,
        {
          ...next(movement),
          html: next(movement).html.replace('<!-- fonts -->', '<style></style>'),
        },
      ],
      [SHOWN, { ...next(movement), html: next(movement).html.replace('token-1', 'token-2') }],
      [
        { ...SHOWN, locale: 'en' },
        { ...next(movement), locale: 'en' },
      ],
      [SHOWN, { ...next(movement), locale: 'en' }],
      [
        { ...SHOWN, locale: 'en' },
        { ...next(), locale: 'de' },
      ],
      [SHOWN, { ...next(movement), revision: SHOWN.revision + 2 }],
      [SHOWN, { ...next(movement), revision: SHOWN.revision }],
      [SHOWN, { ...next(), step: null }],
      [null, next(movement)],
      [SHOWN, { ...next(movement), filesRevision: 1 }],
      [SHOWN, { ...next(movement), runtimeSrc: 'https://p.test/runtime-2.js' }],
    ]
    for (const [prev, curr] of reloads) expect(previewSync(prev, curr)).toEqual({ kind: 'reload' })
  })

  it('字体块：仅中文字体规则变化时随补丁热更，链接变化或字体块消失时重载', () => {
    const withFonts = (film: PreviewFilm, links: string, rules: string): PreviewFilm => ({
      ...film,
      html: film.html.replace(
        '<!-- fonts -->',
        `${FONT_BLOCK_START}\n${links}<style>\n${rules}\n</style>\n${FONT_BLOCK_END}`,
      ),
    })
    const LINK = '<link rel="stylesheet" href="vendor/fonts/a.css">\n'
    const RULES = '@font-face{src:url(a.woff2);unicode-range:U+5b57}'
    const shown = withFonts(SHOWN, LINK, RULES)
    const updated = '@font-face{src:url(a.woff2);unicode-range:U+5b57,U+9f99}'

    expect(previewSync(shown, withFonts(next(main(MOVE)), LINK, updated))).toEqual({
      kind: 'live',
      patches: [MOVE],
      captions: [],
      fonts: `\n${updated}\n`,
    })
    expect(previewSync(shown, withFonts(next(main(MOVE)), LINK, RULES))).toEqual({
      kind: 'live',
      patches: [MOVE],
      captions: [],
    })
    expect(previewSync(shown, withFonts(next(main(MOVE)), '', RULES))).toEqual({ kind: 'reload' })
    expect(previewSync(shown, next(main(MOVE)))).toEqual({ kind: 'reload' })
  })
})

describe('字幕场景热更新', () => {
  const SCENE = 'compositions/captions.html'
  const captionsOf = (texts: Record<string, string>): PreviewCaptions => ({
    path: SCENE,
    scene: '<template><div id="root" data-hf-id="root"></div></template>',
    captions: new Map(
      Object.entries(texts).map(([id, text]) => [
        id,
        { variable: id.replace('cap-', 'cap_'), text },
      ]),
    ),
  })
  const SOURCE_TEXTS = { 'cap-1': '你好', 'cap-2': '再见' }
  const SUBTITLED: PreviewFilm = { ...SHOWN, captions: captionsOf(SOURCE_TEXTS) }
  const after = (
    shown: PreviewFilm,
    texts: Record<string, string>,
    ...changes: PatchChange[]
  ): PreviewFilm => ({
    ...shown,
    revision: shown.revision + 1,
    step: changes,
    captions: captionsOf(texts),
  })
  const scene = (...patches: JsonPatchOp[]): PatchChange => ({
    file: SCENE,
    patches,
    inversePatches: [],
  })
  const values = (locale: string, ...patches: JsonPatchOp[]): PatchChange => ({
    file: `locales/${locale}.json`,
    patches,
    inversePatches: [],
  })
  const CAPTION_3 = {
    html: '<div id="cap-3" data-hf-id="cap-3" class="clip caption" data-start="5" data-duration="1" data-var-text="cap_3">新的一句</div>',
    parentId: 'root',
    siblingIndex: 2,
  }
  const textOf = (id: string, value: string): JsonPatchOp => ({
    op: 'replace',
    path: `/elements/${id}/text`,
    value,
  })

  it('原文下：字幕时间/增删/归属/位置样式、改字与变量声明均可热打，改他语为空操作', () => {
    const liveOps: JsonPatchOp[][] = [
      [
        { op: 'replace', path: '/elements/cap-1/timing/start', value: 1.5 },
        { op: 'replace', path: '/elements/cap-1/timing/duration', value: 1 },
      ],
      [{ op: 'add', path: '/elements/cap-3', value: CAPTION_3 }],
      [{ op: 'remove', path: '/elements/cap-2' }],
      [{ op: 'replace', path: '/elements/cap-1/attributes/data-caption-of', value: 'clip-2' }],
      [
        { op: 'add', path: '/elements/cap-1/attributes/data-y', value: '-40' },
        { op: 'add', path: '/elements/cap-1/inlineStyles/height', value: '80px' },
        {
          op: 'add',
          path: '/elements/cap-1/inlineStyles/transform',
          value: 'translateY(-50%) rotate(5deg)',
        },
        { op: 'add', path: '/elements/cap-1/inlineStyles/color', value: '#ff3366' },
        { op: 'remove', path: '/elements/cap-1/inlineStyles/fontFamily' },
        { op: 'add', path: '/elements/cap-1/inlineStyles/fontSize', value: '80px' },
        { op: 'add', path: '/elements/cap-1/inlineStyles/WebkitTextStroke', value: '16px #000000' },
        {
          op: 'add',
          path: '/elements/cap-1/inlineStyles/textShadow',
          value: '0 2px 6px rgba(0, 0, 0, 0.45)',
        },
      ],
    ]
    for (const patches of liveOps) {
      expect(previewSync(SUBTITLED, after(SUBTITLED, SOURCE_TEXTS, scene(...patches)))).toEqual({
        kind: 'live',
        patches: [],
        captions: patches,
      })
    }

    const textMain = main(
      { op: 'replace', path: '/variables/cap_1', value: '早上好' },
      { op: 'add', path: '/elements/film/inlineStyles/--cap_1', value: '早上好' },
    )
    const textPatch = textOf('cap-1', '早上好')
    expect(
      previewSync(
        SUBTITLED,
        after(SUBTITLED, { ...SOURCE_TEXTS, 'cap-1': '早上好' }, textMain, scene(textPatch)),
      ),
    ).toEqual({ kind: 'live', patches: textMain.patches, captions: [textPatch] })

    const declare: JsonPatchOp = {
      op: 'add',
      path: '/variableDeclarations/cap_3',
      value: { id: 'cap_3', type: 'string', label: '字幕', default: '新的一句' },
    }
    expect(
      previewSync(
        SUBTITLED,
        after(
          SUBTITLED,
          { ...SOURCE_TEXTS, 'cap-3': '新的一句' },
          scene({ op: 'add', path: '/elements/cap-3', value: CAPTION_3 }),
          main(declare),
        ),
      ),
    ).toMatchObject({ kind: 'live', patches: [declare] })

    const undeclare: JsonPatchOp = { op: 'remove', path: '/variableDeclarations/cap_2' }
    expect(
      previewSync(
        SUBTITLED,
        after(
          SUBTITLED,
          { 'cap-1': '你好' },
          scene({ op: 'remove', path: '/elements/cap-2' }),
          main(undeclare),
        ),
      ),
    ).toMatchObject({ kind: 'live', patches: [undeclare] })

    expect(
      previewSync(
        SUBTITLED,
        after(SUBTITLED, SOURCE_TEXTS, values('en', { op: 'add', path: '/cap_1', value: 'Hi' })),
      ),
    ).toEqual({ kind: 'live', patches: [], captions: [] })
  })

  it('原文下：不支持的场景补丁、根上非字幕变量或场景换路径均整份重载', () => {
    const reloadOps: JsonPatchOp[] = [
      { op: 'replace', path: '/metadata/duration', value: 9 },
      { op: 'add', path: '/variableDeclarations/x', value: { id: 'x' } },
      { op: 'add', path: '/elements/cap-1/attributes/data-hidden', value: '' },
      { op: 'replace', path: '/elements/cap-1/attributes/data-var-text', value: 'x' },
      { op: 'add', path: '/elements/cap-1/inlineStyles/letterSpacing', value: '2px' },
      {
        op: 'add',
        path: '/elements/h9',
        value: { ...CAPTION_3, html: '<div id="h9" data-composition-src="x.html"></div>' },
      },
    ]
    for (const patch of reloadOps) {
      expect(previewSync(SUBTITLED, after(SUBTITLED, SOURCE_TEXTS, scene(patch)))).toEqual({
        kind: 'reload',
      })
    }
    expect(
      previewSync(
        SUBTITLED,
        after(
          SUBTITLED,
          SOURCE_TEXTS,
          main({ op: 'replace', path: '/variables/title', value: '标题' }),
        ),
      ),
    ).toEqual({ kind: 'reload' })
    expect(
      previewSync(SUBTITLED, {
        ...after(SUBTITLED, SOURCE_TEXTS, scene()),
        captions: { ...captionsOf(SOURCE_TEXTS), path: 'compositions/other.html' },
      }),
    ).toEqual({ kind: 'reload' })
  })

  it('外语下：译文增改删、重定时、撤销删除与改原文均可热打，改总长或元素文案则重载', () => {
    const english = (texts: Record<string, string>): PreviewFilm => ({
      ...SUBTITLED,
      html: SUBTITLED.html.replace(
        '<head>',
        `<head><script data-hf-preview-variables>window.__hfVariables=${JSON.stringify(texts)};</script>`,
      ),
      locale: 'en',
      captions: captionsOf(texts),
    })
    const SHOWN_EN = english({ 'cap-1': 'Hello', 'cap-2': '再见' })
    const nextEn = (texts: Record<string, string>, ...changes: PatchChange[]): PreviewFilm => ({
      ...english(texts),
      revision: SHOWN_EN.revision + 1,
      step: changes,
    })

    expect(
      previewSync(
        SHOWN_EN,
        nextEn(
          { 'cap-1': 'Hi', 'cap-2': '再见' },
          values('en', { op: 'replace', path: '/cap_1', value: 'Hi' }),
        ),
      ),
    ).toEqual({ kind: 'live', patches: [], captions: [textOf('cap-1', 'Hi')] })
    expect(
      previewSync(
        SHOWN_EN,
        nextEn(
          { 'cap-1': '你好', 'cap-2': '再见' },
          values('en', { op: 'remove', path: '/cap_1' }),
        ),
      ),
    ).toEqual({ kind: 'live', patches: [], captions: [textOf('cap-1', '你好')] })

    const edit = values('en', { op: 'replace', path: '/cap_1', value: 'Hi' })
    const kept = totalChange(8, 8)
    expect(previewSync(SHOWN_EN, nextEn({ 'cap-1': 'Hi', 'cap-2': '再见' }, edit, kept))).toEqual({
      kind: 'live',
      patches: kept.patches,
      captions: [textOf('cap-1', 'Hi')],
    })
    expect(
      previewSync(SHOWN_EN, nextEn({ 'cap-1': 'Hi', 'cap-2': '再见' }, edit, totalChange(8, 9))),
    ).toEqual({
      kind: 'reload',
    })

    const retime: JsonPatchOp = { op: 'replace', path: '/elements/cap-2/timing/start', value: 6 }
    expect(
      previewSync(SHOWN_EN, nextEn({ 'cap-1': 'Hello', 'cap-2': '再见' }, scene(retime))),
    ).toEqual({
      kind: 'live',
      patches: [],
      captions: [retime],
    })

    const shownOne = english({ 'cap-1': 'Hello' })
    const restore = { op: 'add', path: '/elements/cap-2', value: CAPTION_3 } as const
    const declare: JsonPatchOp = {
      op: 'add',
      path: '/variableDeclarations/cap_2',
      value: { id: 'cap_2' },
    }
    expect(
      previewSync(shownOne, {
        ...english({ 'cap-1': 'Hello', 'cap-2': 'Bye' }),
        revision: shownOne.revision + 1,
        step: [
          values('en', { op: 'add', path: '/cap_2', value: 'Bye' }),
          main(declare),
          scene(restore),
        ],
      }),
    ).toEqual({ kind: 'live', patches: [declare], captions: [restore, textOf('cap-2', 'Bye')] })

    const srcEdit = textOf('cap-2', '回头见')
    const srcVar = main({ op: 'replace', path: '/variables/cap_2', value: '回头见' })
    expect(
      previewSync(
        SHOWN_EN,
        nextEn({ 'cap-1': 'Hello', 'cap-2': '回头见' }, srcVar, scene(srcEdit)),
      ),
    ).toEqual({
      kind: 'live',
      patches: srcVar.patches,
      captions: [srcEdit, srcEdit],
    })

    expect(
      previewSync(
        SHOWN_EN,
        nextEn(
          { 'cap-1': 'Hello', 'cap-2': '再见' },
          values('de', { op: 'add', path: '/cap_1', value: 'Hallo' }),
        ),
      ),
    ).toEqual({ kind: 'live', patches: [], captions: [] })
    expect(
      previewSync(
        SHOWN_EN,
        nextEn(
          { 'cap-1': 'Hello', 'cap-2': '再见' },
          values('en', { op: 'add', path: '/txt_h1_title', value: 'Title' }),
        ),
      ),
    ).toEqual({ kind: 'reload' })
  })
})

describe('智能调音热更新', () => {
  const CLIPS = '<video id="v1" data-hf-id="v1"></video><audio id="a1" data-hf-id="a1"></audio>'
  const films = (patches: JsonPatchOp[], locale: PreviewFilm['locale'] = null) => {
    const shown: PreviewFilm = {
      ...SHOWN,
      html: SHOWN.html.replace('<div id="film">', `<div id="film">${CLIPS}`),
      locale,
    }
    return [shown, { ...shown, revision: shown.revision + 1, step: [main(...patches)] }] as const
  }
  const attr = (id: string, name: string, value?: string): JsonPatchOp =>
    value === undefined
      ? { op: 'remove', path: `/elements/${id}/attributes/${name}` }
      : { op: 'replace', path: `/elements/${id}/attributes/${name}`, value }

  it('原文与外语下效果链、曲线、压低与角色均可原地热打，片段不在或混入其他改动时重载', () => {
    const liveCases: JsonPatchOp[][] = [
      [attr('a1', 'data-fx-chain', '{}'), attr('a1', 'data-automation', '{}')],
      [attr('v1', 'data-automation', '{}')],
      [attr('v1', 'data-automation')],
      [
        { op: 'add', path: '/elements/a1/attributes/data-fx-chain', value: '{}' },
        { op: 'add', path: '/elements/a1/attributes/data-automation', value: '{}' },
      ],
      [
        attr('a1', 'data-fx-carve', '{}'),
        attr('a1', 'data-fx-chain', '{}'),
        attr('a1', 'data-automation', '{}'),
        attr('v1', 'data-audio-group', 'voice'),
      ],
      [attr('a1', 'data-audio-group', 'sfx')],
    ]
    for (const patches of liveCases) {
      const [shown, curr] = films(patches)
      expect(previewSync(shown, curr)).toEqual({ kind: 'live', patches, captions: [] })
    }

    const [shownSrc, absentSrc] = films([
      attr('a1', 'data-fx-carve', '{}'),
      attr('dub-en', 'data-audio-group', 'voice'),
    ])
    expect(previewSync(shownSrc, absentSrc)).toEqual({ kind: 'reload' })

    const fx = attr('a1', 'data-fx-chain', '{}')
    const [shownEn, nextEn] = films([fx], 'en')
    expect(previewSync(shownEn, nextEn)).toEqual({ kind: 'live', patches: [fx], captions: [] })

    const kept = totalChange(8, 8)
    const withKept: PatchChange = {
      file: 'index.html',
      patches: [fx, ...kept.patches],
      inversePatches: kept.inversePatches,
    }
    expect(previewSync(shownEn, { ...nextEn, step: [withKept] })).toEqual({
      kind: 'live',
      patches: withKept.patches,
      captions: [],
    })

    const longer = totalChange(8, 9)
    expect(
      previewSync(shownEn, { ...nextEn, step: [{ ...longer, patches: [fx, ...longer.patches] }] }),
    ).toEqual({
      kind: 'reload',
    })
    expect(previewSync(shownEn, films([attr('dub-de', 'data-fx-chain', '{}')], 'en')[1])).toEqual({
      kind: 'reload',
    })
    expect(
      previewSync(
        shownEn,
        films([fx, { op: 'replace', path: '/elements/a1/timing/start', value: 3 }], 'en')[1],
      ),
    ).toEqual({
      kind: 'reload',
    })
  })
})
