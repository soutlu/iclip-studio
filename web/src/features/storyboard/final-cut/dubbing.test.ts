import { describe, expect, it } from 'vitest'
import { audio, caption, video } from '@/testing/final-cut'
import type { AudioDub, FilmClip } from './composition/film'
import { SOURCE_VOICES, type LineVoices, type VoiceModes } from './composition/voices'
import {
  dubbingPlanOf,
  dubbingRequests,
  dubClips,
  dubsOf,
  dubsOverlapped,
  lineRefusals,
  narrationDubs,
  narrationRequests,
  shownIn,
  type DubbingRequest,
} from './dubbing'
import { SOURCE_LOCALE, SOURCE_SHOWN, type LocaleValues } from './locales'
import { ownedIn, voicingOf } from './voice-lines'

const A = 'https://media.test/videos/a.mp4'
const B = 'https://media.test/videos/b.mp4'

const CLIPS: FilmClip[] = [
  video({ id: 'va', src: A, duration: 4_000 }),
  video({ id: 'vb', src: B, start: 4_000, duration: 2_000 }),
  caption({ id: 'c1', variable: 'v1', start: 0, duration: 500, owner: 'va', text: '一' }),
  caption({ id: 'c2', variable: 'v2', start: 1_000, duration: 500, owner: 'va', text: '二' }),
  caption({ id: 'c3', variable: 'v3', start: 2_000, duration: 500, owner: 'va', text: '三' }),
  caption({ id: 'c4', variable: 'v4', start: 3_000, duration: 500, owner: 'va', text: '四' }),
  caption({ id: 'c5', variable: 'v5', start: 4_500, duration: 500, owner: 'vb', text: '五' }),
  caption({ id: 'c6', variable: 'v6', start: 6_500, duration: 500, text: '六' }),
]
const VALUES = { v1: 'one', v2: 'two', v3: 'three', v4: 'four', v5: 'five', v6: 'six' }
const noLength = () => undefined

const english = ({
  clips = CLIPS,
  values = VALUES,
  voice = null,
  lines = {},
}: { clips?: FilmClip[]; values?: LocaleValues; voice?: string | null; lines?: LineVoices } = {}) =>
  voicingOf(clips, { en: { mode: 'dub', voice, lines } }, { code: 'en', values })

const dubOf = (
  locale: string | null,
  captionId: string,
  voice: string | null = null,
): AudioDub => ({
  locale,
  caption: captionId,
  trimmed: false,
  text: null,
  voice,
  speed: 1,
})

const narrationOf = (of: string, voice: string | null = 'v-own') =>
  audio({ id: `n-${of}`, dub: dubOf(null, of, voice) })

const NARRATED: FilmClip[] = [
  ...CLIPS,
  caption({ id: 'n1', variable: 'vn1', start: 3_600, duration: 300 }),
  caption({ id: 'n2', variable: 'vn2', start: 8_000, duration: 500 }),
  narrationOf('n1'),
  narrationOf('n2'),
]
const NARRATED_VALUES = { ...VALUES, vn1: 'narr one', vn2: 'narr two' }

const shapeOf = (requests: readonly DubbingRequest[]) =>
  requests.map(({ src, voice, lines }) => ({
    src: src === A ? 'A' : 'B',
    voice,
    lines: lines.map(({ caption: id, startMs, slotEndMs }) => ({ id, startMs, slotEndMs })),
  }))

const plan = (voicing = english(), picked?: (id: string) => boolean) => {
  const result = dubbingRequests(CLIPS, voicing, noLength, picked)
  if ('refusal' in result) throw new Error(result.refusal)
  return shapeOf(result.requests)
}

describe('配音请求分组、说话时段与拒因', () => {
  it('按素材片和音色分组，slotEndMs 截到下一句配音，跳过不配音，单挑时仍按全量算上限', () => {
    expect(plan(english({ lines: { c2: { voice: 'emma' } } }))).toEqual([
      {
        src: 'A',
        voice: null,
        lines: [
          { id: 'c1', startMs: 0, slotEndMs: 1_000 },
          { id: 'c3', startMs: 2_000, slotEndMs: 3_000 },
          { id: 'c4', startMs: 3_000, slotEndMs: undefined },
        ],
      },
      { src: 'A', voice: 'emma', lines: [{ id: 'c2', startMs: 1_000, slotEndMs: 2_000 }] },
      { src: 'B', voice: null, lines: [{ id: 'c5', startMs: 500, slotEndMs: undefined }] },
    ])
    expect(plan(english({ lines: { c2: { dub: false } } }))[0]?.lines).toEqual([
      { id: 'c1', startMs: 0, slotEndMs: 2_000 },
      { id: 'c3', startMs: 2_000, slotEndMs: 3_000 },
      { id: 'c4', startMs: 3_000, slotEndMs: undefined },
    ])
    expect(plan(english(), (id) => id === 'c2')).toEqual([
      { src: 'A', voice: null, lines: [{ id: 'c2', startMs: 1_000, slotEndMs: 2_000 }] },
    ])
  })

  it('每组带完整说话时段并合并复用素材的重叠时段；支持空挑、未翻译拒因与原文模式', () => {
    const voicing = english({
      values: { ...VALUES, v3: '' },
      lines: { c2: { voice: 'emma' }, c4: { dub: false } },
    })
    const picked = dubbingRequests(CLIPS, voicing, noLength, (id) => ['c2', 'c5'].includes(id))
    if ('refusal' in picked) throw new Error(picked.refusal)
    const ofA = [
      { startMs: 0, endMs: 500 },
      { startMs: 1_000, endMs: 1_500 },
      { startMs: 2_000, endMs: 2_500 },
      { startMs: 3_000, endMs: 3_500 },
    ]
    expect(picked.requests.map(({ src, voice, spans }) => ({ src, voice, spans }))).toEqual([
      { src: A, voice: 'emma', spans: ofA },
      { src: B, voice: null, spans: [{ startMs: 500, endMs: 1_000 }] },
    ])

    const reused = [
      ...CLIPS,
      video({ id: 'vc', src: A, start: 7_000, duration: 1_000, mediaStart: 200 }),
      caption({ id: 'c7', variable: 'v1', start: 7_000, duration: 500, owner: 'vc' }),
    ]
    const merged = dubbingRequests(
      reused,
      english({ clips: reused }),
      noLength,
      (id) => id === 'c1',
    )
    if ('refusal' in merged) throw new Error(merged.refusal)
    expect(merged.requests[0]?.spans.slice(0, 2)).toEqual([
      { startMs: 0, endMs: 700 },
      { startMs: 1_000, endMs: 1_500 },
    ])

    expect(plan(english(), () => false)).toEqual([])
    expect(dubbingRequests(CLIPS, english({ values: {} }), noLength)).toEqual({
      refusal: 'untranslated',
    })

    const srcDub = dubbingRequests(
      CLIPS,
      voicingOf(CLIPS, { [SOURCE_VOICES]: { mode: 'dub', voice: null, lines: {} } }, SOURCE_SHOWN),
      noLength,
    )
    if ('refusal' in srcDub) throw new Error(srcDub.refusal)
    expect(srcDub.requests.flatMap(({ lines }) => lines.map((line) => line.text))).toEqual([
      '一',
      '二',
      '三',
      '四',
      '五',
    ])
    expect(plan(voicingOf(CLIPS, {}, SOURCE_SHOWN))).toEqual([])
  })
})

describe('生成配音片段、可见性与重叠截断', () => {
  it('dubClips 遵守上限、跨接缝放宽并记录元数据；dubsOf 仅选对应语言和句号', () => {
    const req: DubbingRequest = {
      src: A,
      voice: 'emma',
      lines: [{ caption: 'c2', startMs: 1_000, endMs: 1_500, text: 'two', slotEndMs: 2_000 }],
      spans: [{ startMs: 1_000, endMs: 1_500 }],
    }
    expect(
      dubClips(CLIPS, req, {
        url: 'dub.m4a',
        durationMs: 4_000,
        lines: [{ index: 0, speed: 1.183, trimmed: true }],
      }).map(({ caption: id, start, duration, text, voice, speed, trimmed }) => ({
        id,
        start,
        duration,
        text,
        voice,
        speed,
        trimmed,
      })),
    ).toEqual([
      {
        id: 'c2',
        start: 1_000,
        duration: 1_000,
        text: 'two',
        voice: 'emma',
        speed: 1.183,
        trimmed: true,
      },
    ])

    const seamClips = [
      video({ id: 'va', src: A, duration: 4_000 }),
      caption({ id: 'c9', variable: 'v9', start: 3_500, duration: 1_000, owner: 'va' }),
      caption({ id: 'c8', variable: 'v8', start: 3_000, duration: 300, owner: 'va' }),
    ]
    const durOf = (id: string, startMs: number, endMs: number) =>
      dubClips(
        seamClips,
        { src: A, voice: null, lines: [{ caption: id, startMs, endMs, text: 'x' }], spans: [] },
        { url: 'dub.m4a', durationMs: 8_000, lines: [] },
      )[0]?.duration
    expect(durOf('c9', 3_500, 4_500)).toBe(1_000)
    expect(durOf('c8', 3_000, 3_300)).toBe(1_000)

    const dub = (id: string, of: string, locale: string | null = 'en') =>
      audio({ id, dub: dubOf(locale, of) })
    const all = [
      ...CLIPS,
      dub('d1', 'c1'),
      dub('d2', 'c2'),
      dub('d2-de', 'c2', 'de'),
      dub('d2-src', 'c2', null),
    ]
    expect(dubsOf(all, 'en', ['c2'])).toEqual(['d2'])
    expect(dubsOf(all, null, ['c2'])).toEqual(['d2-src'])
  })

  it('shownIn 按语言与模式过滤可见配音，dubsOverlapped 收短重叠旧配音并处理 1ms 取整和最短时长', () => {
    const narration = narrationOf('n1')
    const sourceTake = audio({ id: 's', dub: dubOf(null, 'c1') })
    const englishDub = audio({ id: 'd', dub: dubOf('en', 'c1') })
    const all = [narration, sourceTake, englishDub]
    const owned = ownedIn(NARRATED)

    expect(all.filter(shownIn(SOURCE_LOCALE, 'original', owned))).toEqual([narration])
    expect(all.filter(shownIn(SOURCE_LOCALE, 'dub', owned))).toEqual([narration, sourceTake])
    expect(all.filter(shownIn('en', 'original', owned))).toEqual([narration])
    expect(all.filter(shownIn('en', 'dub', owned))).toEqual([englishDub])

    const dub = (id: string, of: string, start: number, duration: number, locale = 'en') =>
      audio({ id, start, duration, dub: dubOf(locale, of) })
    expect(
      dubsOverlapped([dub('d1', 'c1', 0, 2_000), dub('d3', 'c3', 2_500, 1_000)], 'en', [
        { caption: 'c2', start: 1_200 },
      ]),
    ).toEqual(new Map([['d1', { duration: 1_200, trimmed: true }]]))
    expect(
      dubsOverlapped([dub('d1', 'c1', 400, 602)], 'en', [{ caption: 'n1', start: 1_001 }]),
    ).toEqual(new Map([['d1', { duration: 601, trimmed: false }]]))
    expect(
      dubsOverlapped([dub('d1', 'c1', 0, 2_000), dub('d1-de', 'c2', 0, 2_000, 'de')], 'en', [
        { caption: 'c1', start: 1_200 },
      ]),
    ).toEqual(new Map())
    expect(
      dubsOverlapped([narration, dub('d1', 'c1', 0, 2_000)], null, [{ caption: 'n2', start: 500 }]),
    ).toEqual(new Map([['n-n1', { duration: 500, trimmed: true }]]))
    expect(
      dubsOverlapped([dub('d1', 'c1', 1_000, 2_000)], 'en', [{ caption: 'c2', start: 1_050 }]),
    ).toEqual(new Map())
  })
})

describe('旁白配音、时间线互卡、完整计划与拒因', () => {
  it('narrationRequests 选音色、算 maxMs、跳过未翻/不配/无音色句，并支持原文原声', () => {
    const base = english({ clips: NARRATED, values: NARRATED_VALUES })
    expect(narrationRequests(NARRATED, base)).toEqual([
      { caption: 'n1', text: 'narr one', voice: 'v-own', maxMs: 900 },
      { caption: 'n2', text: 'narr two', voice: 'v-own' },
    ])
    expect(narrationRequests(NARRATED, base, (id) => id === 'n1')).toEqual([
      { caption: 'n1', text: 'narr one', voice: 'v-own', maxMs: 900 },
    ])

    const customVoice = english({
      clips: NARRATED,
      values: NARRATED_VALUES,
      voice: 'emma',
      lines: { n2: { voice: null } },
    })
    expect(
      narrationRequests(NARRATED, customVoice).map(({ caption: id, voice }) => ({ id, voice })),
    ).toEqual([
      { id: 'n1', voice: 'emma' },
      { id: 'c6', voice: 'emma' },
      { id: 'n2', voice: 'v-own' },
    ])

    expect(
      narrationRequests(
        NARRATED,
        english({
          clips: NARRATED,
          values: NARRATED_VALUES,
          lines: { c5: { dub: false }, n2: { dub: false } },
        }),
      ),
    ).toEqual([{ caption: 'n1', text: 'narr one', voice: 'v-own' }])
    expect(
      narrationRequests(
        NARRATED,
        english({ clips: NARRATED, values: { ...NARRATED_VALUES, v5: '', vn2: '' } }),
      ),
    ).toEqual([{ caption: 'n1', text: 'narr one', voice: 'v-own' }])

    const fresh = [...CLIPS, caption({ id: 'n3', variable: 'vn3', start: 9_000, text: '新旁白' })]
    expect(narrationRequests(fresh, english({ clips: fresh, values: { vn3: 'x' } }))).toEqual([])
    const modes: VoiceModes = {
      [SOURCE_VOICES]: { mode: 'original', voice: 'v-default', lines: { n3: { voice: 'emma' } } },
    }
    expect(narrationRequests(fresh, voicingOf(fresh, modes, SOURCE_SHOWN))).toEqual([
      { caption: 'n3', text: '新旁白', voice: 'emma' },
    ])
  })

  it('视频句 slotEndMs 受后方旁白截断（含变速换算），忽略未翻/不配/越界旁白', () => {
    const slotEnds = (
      clips: readonly FilmClip[],
      voicing = english({ clips: [...clips], values: NARRATED_VALUES }),
    ) => {
      const result = dubbingRequests(clips, voicing, noLength)
      if ('refusal' in result) throw new Error(result.refusal)
      return Object.fromEntries(
        result.requests.flatMap(({ lines }) => lines.map((line) => [line.caption, line.slotEndMs])),
      )
    }

    expect(slotEnds(NARRATED)).toMatchObject({ c3: 3_000, c4: 3_600, c5: undefined })
    expect(
      slotEnds(NARRATED, english({ clips: NARRATED, values: { ...NARRATED_VALUES, vn1: '' } })),
    ).toMatchObject({ c4: undefined })
    expect(
      slotEnds(
        NARRATED,
        english({ clips: NARRATED, values: NARRATED_VALUES, lines: { n1: { dub: false } } }),
      ),
    ).toMatchObject({ c4: undefined })

    const sped = [
      video({ id: 'vx', src: A, duration: 3_000, mediaStart: 500, playbackRate: 2 }),
      caption({ id: 'x1', variable: 'v1', start: 0, duration: 500, owner: 'vx' }),
      caption({ id: 'n1', variable: 'vn1', start: 1_000, duration: 500 }),
      narrationOf('n1'),
    ]
    expect(slotEnds(sped)).toEqual({ x1: 2_500 })
  })

  it('dubbingPlanOf、narrationDubs 与 lineRefusals 完整覆盖正常/仅旁白/空片/各拒因', () => {
    const full = dubbingPlanOf(
      NARRATED,
      english({ clips: NARRATED, values: NARRATED_VALUES }),
      noLength,
    )
    if ('refusal' in full) throw new Error(full.refusal)
    expect(full.requests).toHaveLength(2)
    expect(full.narrations.map((line) => line.caption)).toEqual(['n1', 'n2'])

    const onlyNarr = [
      caption({ id: 'n1', variable: 'vn1', start: 0, duration: 500 }),
      narrationOf('n1'),
    ]
    expect(
      dubbingPlanOf(onlyNarr, english({ clips: onlyNarr, values: { vn1: 'hi' } }), noLength),
    ).toEqual({ requests: [], narrations: [{ caption: 'n1', text: 'hi', voice: 'v-own' }] })
    expect(dubbingPlanOf(onlyNarr, english({ clips: onlyNarr, values: {} }), noLength)).toEqual({
      refusal: 'empty',
    })
    expect(dubbingPlanOf([], english({ clips: [] }), noLength)).toEqual({ refusal: 'empty' })

    const audioOf = (durationMs: number | null) => ({
      url: 'n.m4a',
      durationMs,
      speed: 1.1,
      trimmed: false,
    })
    expect(
      narrationDubs(NARRATED, [
        { line: { caption: 'n1', text: 'a', voice: 'v', maxMs: 900 }, audio: audioOf(950) },
        { line: { caption: 'n2', text: 'b', voice: 'v' }, audio: audioOf(1_800) },
      ]).map(({ caption: id, start, duration, mediaStart, src, text, voice, speed }) => ({
        id,
        start,
        duration,
        mediaStart,
        src,
        text,
        voice,
        speed,
      })),
    ).toEqual([
      {
        id: 'n1',
        start: 3_600,
        duration: 900,
        mediaStart: 0,
        src: 'n.m4a',
        text: 'a',
        voice: 'v',
        speed: 1.1,
      },
      {
        id: 'n2',
        start: 8_000,
        duration: 1_800,
        mediaStart: 0,
        src: 'n.m4a',
        text: 'b',
        voice: 'v',
        speed: 1.1,
      },
    ])
    expect(
      narrationDubs(CLIPS, [
        { line: { caption: 'n1', text: 'a', voice: 'v' }, audio: audioOf(1_000) },
      ]),
    ).toEqual([])

    const narrRefusals = lineRefusals(
      NARRATED,
      english({ clips: NARRATED, values: { ...NARRATED_VALUES, vn2: '' } }),
      new Set(),
      () => true,
    )
    expect(narrRefusals.has('n1')).toBe(false)
    expect(narrRefusals.get('n2')).toBe('untranslated')

    const missingV5 = { v1: 'one', v2: 'two', v3: 'three', v4: 'four', v6: 'six' }
    expect(
      lineRefusals(
        CLIPS,
        english({ values: missingV5 }),
        new Set(['c1', 'c2', 'c3', 'c4']),
        (src) => src === A,
      ),
    ).toEqual(new Map([['c5', 'untranslated']]))
    expect(lineRefusals(CLIPS, english(), new Set(['c1']), (src) => src === B)).toEqual(
      new Map([
        ['c2', 'untaken'],
        ['c3', 'untaken'],
        ['c4', 'untaken'],
        ['c5', 'crowded'],
      ]),
    )
  })
})
