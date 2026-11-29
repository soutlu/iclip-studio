import { describe, expect, it } from 'vitest'
import { audio, caption as captionClip, host, video } from '@/testing/final-cut'
import {
  captionClock,
  captionsFocus,
  captionsFollowing,
  captionsInOrder,
  captionSpot,
  dubsFollowing,
  placeCaptions,
  recognizedCaptions,
  recognitionTargets,
  sentenceCaptions,
  splitOwners,
} from './caption-edit'
import { splitAt } from './clip-edit'
import type { FilmClip, VideoClip } from './composition/film'
import { spanPieces } from './materials'

const caption = (id: string, start: number, duration: number) => ({ id, start, duration })
const said = (startMs: number, endMs: number, text = '一句话') => ({ startMs, endMs, text })

describe('字幕落点、时钟与排序', () => {
  it('captionSpot 按 2 秒默认长度、贴近截短、重叠/过窄拒放，并格式化时钟与排序', () => {
    expect(captionSpot([], 1500)).toEqual({ start: 1500, duration: 2000 })
    expect(captionSpot([caption('a', 0, 1000), caption('b', 5000, 1000)], 1000)).toEqual({
      start: 1000,
      duration: 2000,
    })
    expect(captionSpot([caption('b', 2200, 1000)], 1000)).toEqual({ start: 1000, duration: 1200 })
    expect(captionSpot([caption('a', 1000, 2000)], 1000)).toEqual({ refusal: 'taken' })
    expect(captionSpot([caption('a', 1000, 2000)], 2999)).toEqual({ refusal: 'taken' })
    expect(captionSpot([caption('a', 1000, 2000)], 3000)).toEqual({ start: 3000, duration: 2000 })
    expect(captionSpot([caption('b', 1050, 1000)], 1000)).toEqual({ refusal: 'tight' })
    expect(captionSpot([caption('b', 1100, 1000)], 1000)).toEqual({ start: 1000, duration: 100 })

    expect([0, 1500, 61_005, 600_000].map(captionClock)).toEqual([
      '00:00.00',
      '00:01.50',
      '01:01.01',
      '10:00.00',
    ])
    expect(
      captionsInOrder([caption('c', 3000, 1), caption('b', 0, 1), caption('a', 0, 1)]).map(
        (each) => each.id,
      ),
    ).toEqual(['a', 'b', 'c'])
  })
})

describe('语音识别换算、避让与目标筛选', () => {
  it('sentenceCaptions 换算入点/倍速并过滤短句空句；跨接缝归前段、裁掉开头归首播段', () => {
    const clip = video({ id: 'v1', start: 1_000, mediaStart: 2_000, duration: 3_000 })
    expect(
      sentenceCaptions(
        clip,
        [
          said(1_000, 1_500, '入点之前'),
          said(1_800, 2_600, '跨着入点'),
          said(3_000, 4_000, ' 中间 '),
          said(4_500, 6_000, '跨着出点'),
          said(5_000, 5_500, '出点之后'),
          said(3_000, 3_050, '不到 0.1 秒'),
          said(3_000, 3_500, '  '),
        ],
        [clip],
      ),
    ).toEqual([
      { start: 1_000, duration: 600, text: '跨着入点', owner: 'v1' },
      { start: 2_000, duration: 1_000, text: '中间', owner: 'v1' },
      { start: 3_500, duration: 1_500, text: '跨着出点', owner: 'v1' },
    ])

    const fast = video({ id: 'v1', start: 0, mediaStart: 1_000, duration: 2_000, playbackRate: 2 })
    expect(sentenceCaptions(fast, [said(2_000, 3_000), said(4_000, 6_000)], [fast])).toEqual([
      { start: 500, duration: 500, text: '一句话', owner: 'v1' },
      { start: 1_500, duration: 1_000, text: '一句话', owner: 'v1' },
    ])

    const [first, second] = spanPieces({ startMs: 500, endMs: 3_800 }, [
      { startMs: 0, endMs: 2_300 },
      { startMs: 2_300, endMs: 6_000 },
    ])
    if (first === undefined || second === undefined) throw new Error('应该拆成两段')
    const seam = [
      video({ id: 'v1', start: 0, ...first }),
      video({ id: 'v2', start: first.duration, ...second }),
    ]
    const seamLines = [said(1_000, 2_000, '前'), said(2_000, 3_000, '跨'), said(3_000, 3_600, '后')]
    expect(recognizedCaptions(seam, new Map(seam.map((c) => [c.id, seamLines])))).toEqual({
      captions: [
        { start: 500, duration: 1_000, text: '前', owner: 'v1' },
        { start: 1_500, duration: 1_000, text: '跨', owner: 'v1' },
        { start: 2_500, duration: 600, text: '后', owner: 'v2' },
      ],
      skipped: 0,
      silent: [],
      elsewhere: [],
    })

    const elsewhereClips = [
      video({ id: 'v1', start: 0, mediaStart: 0, duration: 2_000 }),
      video({ id: 'v2', start: 2_000, mediaStart: 2_000, duration: 2_000 }),
      video({ id: 'v3', start: 4_000, mediaStart: 6_000, duration: 2_000 }),
    ]
    expect(
      recognizedCaptions(
        elsewhereClips,
        new Map(elsewhereClips.map((c) => [c.id, [said(1_500, 2_500, '跨')]])),
      ),
    ).toEqual({
      captions: [{ start: 1_500, duration: 1_000, text: '跨', owner: 'v1' }],
      skipped: 0,
      silent: ['v3'],
      elsewhere: ['v2'],
    })

    const cropped = [
      video({ id: 'v1', start: 0, mediaStart: 500, duration: 1_000 }),
      video({ id: 'v3', start: 1_000, mediaStart: 2_500, duration: 1_300 }),
      video({ id: 'v4', start: 5_000, mediaStart: 2_500, duration: 1_300 }),
    ]
    expect(
      recognizedCaptions(cropped, new Map(cropped.map((c) => [c.id, [said(2_000, 3_000, '裁头')]])))
        .captions,
    ).toEqual([{ start: 1_000, duration: 500, text: '裁头', owner: 'v3' }])
  })

  it('placeCaptions 避让已有与新增字幕并计数；recognitionTargets 筛选有声/分离原声片段并返回拒因', () => {
    const wanted = (start: number, duration: number, text = '新') => ({
      start,
      duration,
      text,
      owner: 'v1',
    })
    expect(
      placeCaptions(
        [{ start: 1_000, duration: 1_000 }],
        [
          wanted(500, 1_000, '压头'),
          wanted(1_500, 1_000, '压尾'),
          wanted(1_200, 600, '全盖'),
          wanted(800, 2_200, '两头空'),
        ],
      ),
    ).toEqual({
      placed: [wanted(500, 500, '压头'), wanted(2_000, 1_000, '两头空')],
      skipped: 2,
    })
    expect(placeCaptions([], [wanted(0, 1_000, '一'), wanted(500, 1_000, '二')])).toEqual({
      placed: [wanted(0, 1_000, '一'), wanted(1_000, 500, '二')],
      skipped: 0,
    })

    const takes = new Map([
      ['a.mp4', 'job-a'],
      ['b.mp4', 'job-b'],
    ])
    const jobOf = (src: string) => takes.get(src)
    const clips = [
      video({ id: 'v1', src: 'a.mp4' }),
      video({ id: 'v2', src: 'a.mp4', start: 2_000 }),
      video({ id: 'captioned', src: 'b.mp4', start: 4_000 }),
      video({ id: 'muted', src: 'b.mp4', start: 6_000, muted: true }),
      video({ id: 'unknown', src: 'other.mp4', start: 8_000 }),
      video({ id: 'detached', src: 'b.mp4', start: 10_000, muted: true, syncOrigin: 'o1' }),
      audio({ id: 'voice', src: 'b.mp4', start: 10_000, syncOrigin: 'o1' }),
      captionClip({ id: 'cap-1', start: 4_000, owner: 'captioned' }),
      captionClip({ id: 'cap-2', start: 0, owner: null }),
    ]
    expect(recognitionTargets(clips, jobOf)).toEqual({
      targets: [
        { clipId: 'v1', sourceJobId: 'job-a' },
        { clipId: 'v2', sourceJobId: 'job-a' },
        { clipId: 'detached', sourceJobId: 'job-b' },
      ],
    })
    expect(recognitionTargets([audio()], jobOf)).toEqual({ refusal: 'empty' })
    expect(
      recognitionTargets([video({ id: 'v1', src: 'a.mp4' }), captionClip({ owner: 'v1' })], jobOf),
    ).toEqual({ refusal: 'captioned' })
    expect(
      recognitionTargets(
        [video({ id: 'v1', src: 'a.mp4', muted: true }), video({ id: 'v2', src: 'x.mp4' })],
        jobOf,
      ),
    ).toEqual({ refusal: 'unusable' })
  })
})

describe('字幕与配音联动跟随、拆分归属与面板聚焦', () => {
  it('视频挪动/删除/拆分带动归属字幕；左裁与变速不带动；重叠整步拒绝', () => {
    const before: FilmClip[] = [
      video({ id: 'v1', start: 0, duration: 3_000 }),
      video({ id: 'v2', start: 3_000, duration: 3_000, track: 0 }),
      captionClip({ id: 'own-1', start: 500, duration: 1_000, owner: 'v1' }),
      captionClip({ id: 'own-2', start: 1_500, duration: 1_000, owner: 'v1' }),
      captionClip({ id: 'other', start: 3_500, duration: 1_000, owner: 'v2' }),
      captionClip({ id: 'manual', start: 8_000, duration: 1_000, owner: null }),
    ]
    const after = (changes: Record<string, Partial<VideoClip>>): FilmClip[] =>
      before.map((clip) => (clip.kind === 'video' ? { ...clip, ...changes[clip.id] } : clip))

    expect(captionsFollowing(before, after({ v1: { start: 10_000 } }))).toEqual({
      starts: new Map([
        ['own-1', 10_500],
        ['own-2', 11_500],
      ]),
      removed: [],
    })
    const own = captionClip({ id: 'own', start: 800, duration: 500, owner: 'v1' })
    expect(
      captionsFollowing(
        [video({ id: 'v1', start: 1_000, duration: 2_000 }), own],
        [video({ id: 'v1', start: 0, duration: 2_000 }), own],
      ),
    ).toEqual({ starts: new Map([['own', 0]]), removed: [] })

    expect(
      captionsFollowing(before, after({ v1: { start: 500, mediaStart: 500, duration: 2_500 } })),
    ).toEqual({ starts: new Map(), removed: [] })
    expect(captionsFollowing(before, after({ v1: { playbackRate: 2 } }))).toEqual({
      starts: new Map(),
      removed: [],
    })
    const movedBoth = after({ v1: { start: 1_000 } }).map((c) =>
      c.id === 'own-1' ? { ...c, start: 1_400 } : c,
    )
    expect(captionsFollowing(before, movedBoth)).toEqual({
      starts: new Map([['own-2', 2_500]]),
      removed: [],
    })
    expect(
      captionsFollowing(
        before,
        before.filter((c) => c.id !== 'v1'),
      ),
    ).toEqual({
      starts: new Map(),
      removed: ['own-1', 'own-2'],
    })
    expect(captionsFollowing(before, after({ v1: { start: 7_000 } }))).toEqual({
      refusal: 'overlap',
    })

    const clip = video({ id: 'v1', start: 0, duration: 4_000 })
    const splitClips = [
      clip,
      captionClip({ id: 'early', start: 500, duration: 500, owner: 'v1' }),
      captionClip({ id: 'across', start: 1_800, duration: 700, owner: 'v1' }),
      captionClip({ id: 'late', start: 2_500, duration: 500, owner: 'v1' }),
      captionClip({ id: 'manual', start: 3_000, duration: 500, owner: null }),
    ]
    const plan = splitAt(clip, 2_000, splitClips, new Map())
    if (!('cuts' in plan)) throw new Error('应该能切开')
    expect(splitOwners(splitClips, plan.cuts, new Map([['v1', 'v1-half']]))).toEqual(
      new Map([['late', 'v1-half']]),
    )
  })

  it('字幕与多语配音双向跟随、删除联动、裁切不联动，以及越界/重叠拒因与面板聚焦', () => {
    const dub = (id: string, locale: string | null, of: string, start: number) =>
      audio({
        id,
        start,
        duration: 1_000,
        dub: { locale, caption: of, trimmed: false, text: null, voice: null, speed: 1 },
      })
    const before: FilmClip[] = [
      captionClip({ id: 'a1', start: 500, duration: 1_000, owner: 'v1' }),
      captionClip({ id: 'b2', start: 2_000, duration: 1_000, owner: 'v1' }),
      dub('en-a1', 'en', 'a1', 500),
      dub('de-a1', 'de', 'a1', 500),
      dub('en-b2', 'en', 'b2', 2_000),
      dub('en-gone', 'en', 'missing', 5_000),
    ]
    const after = (changes: Record<string, Partial<FilmClip>>, dropped: string[] = []) =>
      before
        .filter((c) => !dropped.includes(c.id))
        .map((c) => ({ ...c, ...changes[c.id] }) as FilmClip)

    expect(dubsFollowing(before, after({ a1: { start: 0 }, b2: { start: 3_000 } }))).toEqual({
      starts: new Map([
        ['en-a1', 0],
        ['de-a1', 0],
        ['en-b2', 3_000],
      ]),
      removed: [],
    })
    expect(
      dubsFollowing(before, after({ a1: { start: 1_500 }, 'en-a1': { start: 200 } })).starts,
    ).toEqual(new Map([['de-a1', 1_500]]))

    const movedDub = after({ 'en-a1': { start: 800 } })
    const capPlan = captionsFollowing(before, movedDub)
    expect(capPlan).toEqual({ starts: new Map([['a1', 800]]), removed: [] })
    if ('refusal' in capPlan) throw new Error('应该能挪')
    const synced = movedDub.map((c) => ({ ...c, start: capPlan.starts.get(c.id) ?? c.start }))
    expect(dubsFollowing(before, synced)).toEqual({
      starts: new Map([['de-a1', 800]]),
      removed: [],
    })

    expect(
      captionsFollowing(before, after({ 'en-a1': { start: 800, mediaStart: 300, duration: 700 } })),
    ).toEqual({ starts: new Map(), removed: [] })
    expect(captionsFollowing(before, after({ 'en-a1': { duration: 400 } }))).toEqual({
      starts: new Map(),
      removed: [],
    })
    expect(captionsFollowing(before, after({ 'en-a1': { start: 1_800 } }))).toEqual({
      refusal: 'overlap',
    })
    const late = before.map((c) => (c.id === 'en-a1' ? { ...c, start: 800 } : c))
    expect(
      captionsFollowing(
        late,
        late.map((c) => (c.id === 'en-a1' ? { ...c, start: 200 } : c)),
      ),
    ).toEqual({ refusal: 'early' })
    expect(dubsFollowing(before, after({ b2: { duration: 300 } }, ['a1']))).toEqual({
      starts: new Map(),
      removed: ['en-a1', 'de-a1'],
    })

    const texted = new Set(['title-1'])
    expect(captionsFocus([captionClip({ id: 'a1' })], texted)).toEqual({
      lines: new Set(['a1']),
      view: 'captions',
    })
    expect(
      captionsFocus([dub('en-a1', 'en', 'a1', 0), dub('n-b2', null, 'b2', 0)], texted),
    ).toEqual({ lines: new Set(['a1', 'b2']), view: 'captions' })
    expect(captionsFocus([host({ id: 'title-1' })], texted)).toEqual({
      lines: new Set(),
      view: 'texts',
    })
    expect(captionsFocus([host({ id: 'title-1' }), captionClip({ id: 'a1' })], texted).view).toBe(
      'captions',
    )
    expect(captionsFocus([host({ id: 'plain' }), video(), audio()], texted).view).toBeUndefined()
    expect(captionsFocus([], texted)).toEqual({ lines: new Set(), view: undefined })
  })
})
