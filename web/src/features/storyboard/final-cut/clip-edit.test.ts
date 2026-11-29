import { describe, expect, it } from 'vitest'
import { audio, caption, host, video } from '@/testing/final-cut'
import {
  SPLIT_REFUSAL_TEXT,
  editGroup,
  gapClosing,
  groupShift,
  groupTrimRange,
  groupTrimmed,
  linkedGroup,
  linkedPartners,
  playheadSplit,
  razorSplit,
  rippleStarts,
  slipped,
  sourceTrimmed,
  splitAllAt,
  splitAt,
  trimBounds,
  trimmed,
  withLinkedStarts,
  type Links,
  type Timing,
} from './clip-edit'
import { MIN_CLIP_MS, type FilmClip } from './composition/film'
import { zoneOf } from './placement'

const first = video({ id: 'a', start: 0, duration: 2_000 })
const middle = video({ id: 'b', start: 3_000, duration: 2_000, mediaStart: 1_500 })
const last = video({ id: 'c', start: 6_000, duration: 1_000 })
const above = video({ id: 'd', start: 2_000, duration: 5_000, track: 1 })
const film = [first, middle, last, above]
const VISUAL_0 = { zone: 'visual', track: 0 } as const
const srcOf = (clip: FilmClip) => (clip.kind === 'other' || clip.kind === 'caption' ? '' : clip.src)

const expectValidFilm = (clips: readonly FilmClip[]) => {
  for (const clip of clips) {
    expect(clip.start).toBeGreaterThanOrEqual(0)
    for (const other of clips) {
      if (other === clip || other.track !== clip.track || zoneOf(other) !== zoneOf(clip)) continue
      expect(
        clip.start < other.start + other.duration && other.start < clip.start + clip.duration,
      ).toBe(false)
    }
  }
}

const shifted = (
  clips: readonly FilmClip[],
  grabbed: FilmClip,
  ids: readonly string[],
  wantedDelta: number,
  track: number | null,
) => {
  const group = new Set([grabbed.id, ...ids])
  const result = groupShift(grabbed, group, clips, wantedDelta, track)
  expectValidFilm(
    clips.map((clip) =>
      group.has(clip.id)
        ? {
            ...clip,
            start: clip.start + result.delta,
            track: clip.id === grabbed.id ? (result.track ?? 99) : clip.track,
          }
        : clip,
    ),
  )
  return result
}

describe('挪动与成组编辑（groupShift / editGroup / gapClosing / rippleStarts）', () => {
  const offGrid = video({ id: 'e', start: 0, duration: 1_234, track: 2 })
  const nearOffGrid = video({ id: 'h', start: 2_005, duration: 1_000, track: 2 })
  const packed = video({ id: 'p', start: 0, duration: 117_500, track: 3 })
  const tail = video({ id: 'q', start: 118_000, duration: 2_000, track: 3 })
  const lone = video({ id: 't', start: 1_000, duration: 1_000, track: 4 })
  const short = video({ id: 's', start: 3_000, duration: 400, track: 4 })
  const spare = video({ id: 'k', start: 0, duration: 1_000, track: 5 })
  const table = [...film, offGrid, nearOffGrid, packed, tail, lone, short, spare]

  it.each<[string, FilmClip, number, number | null, number]>([
    ['挪到空处', middle, 2_200, 0, 2_200],
    ['落点被占落到最近空位', middle, 5_200, 0, 4_000],
    ['原位置不算占用', middle, 3_500, 0, 3_500],
    ['空位不够接行尾', above, 2_500, 0, 7_000],
    ['无总长上限', last, 500_000, 0, 500_000],
    ['换轨被占取最近空位', first, 3_000, 1, 0],
    ['等距取靠后', spare, 1_000, 4, 2_000],
    ['非 10ms 邻居边对齐', nearOffGrid, 1_000, 2, 1_240],
    ['窄缝放得下短片', short, 117_000, 3, 117_500],
    ['窄缝放不下长片接行尾', last, 117_000, 3, 120_000],
    ['新开一行任意落点', last, 500, null, 500],
  ])('单片段移动：%s', (_, clip, wantedStart, track, expectedStart) => {
    const result = shifted(table, clip, [], wantedStart - clip.start, track)
    expect(clip.start + result.delta).toBe(expectedStart)
    expect(result.track).toBe(track)
  })

  it('成组移动：避让同伴障碍、跨区隔离（音频/字幕各避各区）、禁换至重叠同伴行并夹紧 0', () => {
    const follower = video({ id: 'f', start: 0, duration: 2_000 })
    const obstacle = video({ id: 'o', start: 3_000, duration: 2_000 })
    const grabbed = video({ id: 'g', start: 1_000, duration: 1_000, track: 1 })
    const blocker = video({ id: 'y', start: 2_500, duration: 1_500, track: 2 })
    const videos = [follower, obstacle, grabbed, blocker]

    expect(shifted(videos, grabbed, ['f'], 1_500, 1)).toEqual({ delta: 1_000, track: 1 })
    expect(shifted(videos, grabbed, ['f'], 500, 0)).toEqual({ delta: 500, track: 1 })
    expect(shifted(videos, grabbed, ['f'], 1_000, 2)).toEqual({ delta: 500, track: 2 })
    expect(shifted(videos, grabbed, ['f'], 1_500, null)).toEqual({ delta: 1_000, track: null })
    expect(
      shifted(
        [
          video({ id: 'l', start: 4_000, duration: 1_000, track: 1 }),
          video({ id: 'e', start: 800, duration: 1_000, track: 2 }),
        ],
        video({ id: 'l', start: 4_000, duration: 1_000, track: 1 }),
        ['e'],
        -3_000,
        1,
      ),
    ).toEqual({ delta: -800, track: 1 })

    // 音频与字幕只避各自区同号行
    const sound = audio({ id: 's', start: 0, duration: 1_000 })
    const queued = audio({ id: 'q', start: 2_500, duration: 1_000 })
    expect(shifted([...videos, sound, queued], grabbed, ['s'], 2_000, 1)).toEqual({
      delta: 1_500,
      track: 1,
    })
    const capA = caption({ id: 'cap-a', start: 0, duration: 1_000 })
    const capB = caption({ id: 'cap-b', start: 3_000, duration: 1_000 })
    expect(
      shifted([capA, capB, video({ id: 'v', start: 0, duration: 4_000 })], capA, [], 2_500, 0),
    ).toEqual({
      delta: 2_000,
      track: 0,
    })
  })

  it('editGroup 区分移动与裁剪（裁剪仅同类型）、合拢空档隔离区且忽略字幕、波纹只作用于画面主轨', () => {
    const capA = caption({ id: 'cap-a', start: 0, duration: 1_000 })
    const capB = caption({ id: 'cap-b', start: 2_000, duration: 1_000 })
    const shot = video({ id: 'v', start: 0, duration: 2_000, link: 'lk-1' })
    const voice = audio({ id: 'a', start: 0, duration: 2_000, link: 'lk-1' })
    const sel = new Set(['cap-a', 'cap-b', 'v'])
    expect(editGroup(capA, sel, [capA, capB, shot, voice], 'move')).toEqual(
      new Set(['cap-a', 'cap-b', 'v', 'a']),
    )
    expect(editGroup(capA, sel, [capA, capB, shot, voice], 'start')).toEqual(
      new Set(['cap-a', 'cap-b']),
    )
    expect(editGroup(shot, sel, [capA, capB, shot, voice], 'end')).toEqual(new Set(['v', 'a']))

    // 合拢空档
    const closing = gapClosing(film, VISUAL_0, 2_500)
    expect([...closing.one]).toEqual([
      ['b', 2_000],
      ['c', 5_000],
    ])
    expect([...closing.all]).toEqual([
      ['b', 2_000],
      ['c', 4_000],
    ])
    expect(gapClosing(film, VISUAL_0, 1_000).one.size).toBe(0)
    expect(gapClosing([capA, capB], { zone: 'caption', track: 0 }, 1_500)).toEqual({
      one: new Map(),
      all: new Map(),
    })

    // 波纹补位只认画面最上行（无论起始 track 号），忽略音频行
    const raised = film.map((clip) => ({ ...clip, track: clip.track + 2 }))
    const music = audio({ id: 'm', start: 3_000, duration: 1_000, track: 0 })
    expect([...rippleStarts([...raised, music], new Set(['a', 'b']))]).toEqual([['c', 2_000]])
    expect(rippleStarts([...raised, music], new Set(['d'])).size).toBe(0)
    expect(rippleStarts([...raised, music], new Set(['m'])).size).toBe(0)
  })
})

describe('切开与联动（split / linked）', () => {
  const NO_LINKS: Links = new Map()
  const handwritten: FilmClip = {
    kind: 'other',
    id: 'o',
    label: '手写文字',
    start: 0,
    duration: 2_000,
    track: 2,
    hidden: false,
    link: null,
    z: 0,
  }

  it('splitAt / playheadSplit / razorSplit / splitAllAt 按倍速与入点切分、夹紧最短时长并处理拒绝与联动', () => {
    const fast = video({ id: 'v', start: 1_000, duration: 6_000, playbackRate: 2 })
    expect(splitAt(fast, 3_000, [fast], NO_LINKS)).toEqual({
      cuts: [
        {
          id: 'v',
          first: { start: 1_000, duration: 2_000, mediaStart: 0 },
          second: { start: 3_000, duration: 4_000, mediaStart: 4_000 },
        },
      ],
    })
    const title = host({ id: 't', start: 1_000, duration: 3_000, playbackStart: 500 })
    expect(splitAt(title, 2_500.4, [title], NO_LINKS)).toMatchObject({
      cuts: [{ second: { start: 2_500, duration: 1_500, mediaStart: 2_000 } }],
    })

    // 边界与拒绝原因
    const clip = video({ id: 'v', start: 1_000, duration: 2_000 })
    expect(splitAt(clip, 1_099, [clip], NO_LINKS)).toEqual({ refusal: 'edge' })
    expect(splitAt(clip, 3_500, [clip], NO_LINKS)).toEqual({ refusal: 'outside' })
    expect(SPLIT_REFUSAL_TEXT.edge).toContain('0.1')
    expect(splitAt(handwritten, 1_000, [handwritten], NO_LINKS)).toEqual({ refusal: 'kind' })
    expect(playheadSplit([], 1_000, [clip], NO_LINKS)).toEqual({ refusal: 'none' })
    expect(playheadSplit([clip, title], 1_000, [clip, title], NO_LINKS)).toEqual({
      refusal: 'many',
    })

    // 剃刀靠边夹紧至 MIN_CLIP_MS 且后续 trimBounds 合法；过短不切
    const [cut] = razorSplit(clip, 1_005, [clip], NO_LINKS)
    expect(cut).toMatchObject({ first: { duration: MIN_CLIP_MS }, second: { start: 1_100 } })
    expect(razorSplit(video({ id: 'tiny', start: 0, duration: 150 }), 75, [], NO_LINKS)).toEqual([])

    // 联动对一起切（伙伴靠边整体拒绝），splitAllAt 跳过字幕且联动对只切一次
    const pic = video({ id: 'v', start: 0, duration: 4_000, mediaStart: 1_000 })
    const snd = audio({ id: 'a', start: 500, duration: 3_500, mediaStart: 1_500 })
    const cap = caption({ start: 0, duration: 4_000 })
    const links: Links = new Map([
      ['v', 'lk-1'],
      ['a', 'lk-1'],
    ])
    expect(splitAt(pic, 2_000, [pic, snd], links)).toMatchObject({
      cuts: [
        { id: 'v', second: { start: 2_000, mediaStart: 3_000 } },
        { id: 'a', second: { start: 2_000, mediaStart: 3_000 } },
      ],
    })
    expect(splitAt(pic, 510, [pic, snd], links)).toEqual({ refusal: 'partner' })
    expect(splitAllAt(2_000, [pic, snd, cap, handwritten], links).map((c) => c.id)).toEqual([
      'v',
      'a',
    ])
  })

  it('联动组移动、对齐端裁剪、波纹/空档同步与原片截取同步规则', () => {
    const shot = video({ id: 'v', start: 2_000, duration: 2_000, mediaStart: 1_000, link: 'lk-1' })
    const voice = audio({ id: 'a', start: 2_000, duration: 2_000, mediaStart: 1_000, link: 'lk-1' })
    const music = audio({ id: 'm', start: 5_000, duration: 2_000 })
    const pair = [shot, voice, music]
    const ONE = new Set(['v'])
    const plenty = () => 10_000

    expect(linkedGroup(ONE, pair, 'move')).toEqual(new Set(['v', 'a']))
    expect(linkedPartners(['a'], pair)).toEqual(['v'])
    expect(shifted(pair, shot, [...linkedGroup(ONE, pair, 'move')], 2_000, 0).delta).toBe(1_000)

    // 仅对齐的端一起裁
    expect(linkedGroup(ONE, [shot, { ...voice, duration: 2_500 }], 'end')).toEqual(ONE)
    expect(linkedGroup(ONE, [shot, { ...voice, duration: 2_500 }], 'start')).toEqual(
      new Set(['v', 'a']),
    )
    expect(withLinkedStarts(new Map([['v', 1_000]]), pair)).toEqual(
      new Map([
        ['v', 1_000],
        ['a', 1_000],
      ]),
    )

    // sourceTrimmed：完全一致的联动伙伴一起改并按最紧轨道夹紧；有差异则只改自己
    const inPoint = { start: 2_000, duration: 1_800, mediaStart: 1_200 }
    expect(sourceTrimmed(shot, inPoint, pair, plenty)).toEqual(
      new Map([
        ['v', inPoint],
        ['a', inPoint],
      ]),
    )
    expect(
      sourceTrimmed(shot, inPoint, [shot, { ...voice, playbackRate: 1.5 }, music], plenty),
    ).toEqual(new Map([['v', inPoint]]))
    expect(
      sourceTrimmed(
        shot,
        { start: 2_000, duration: 3_000, mediaStart: 0 },
        [shot, voice, { ...music, start: 4_500 }],
        plenty,
      ),
    ).toEqual(
      new Map([
        ['v', { start: 2_000, duration: 2_500, mediaStart: 500 }],
        ['a', { start: 2_000, duration: 2_500, mediaStart: 500 }],
      ]),
    )
  })
})

describe('裁剪与原片截取（trimBounds / trimmed / slipped / groupTrimmed）', () => {
  it('视频、元素、音频、字幕与其他片段单端裁剪边界（含倍速与未知时长）', () => {
    expect(trimBounds(middle, 'start', film, 6_000)).toEqual({ min: 2_000, max: 4_900 })
    expect(trimBounds(middle, 'end', film, 10_000)).toEqual({ min: 3_100, max: 6_000 })
    expect(trimBounds(middle, 'end', film, undefined).max).toBe(5_000)
    expect(trimmed(middle, 'start', 3_400, trimBounds(middle, 'start', film, 6_000))).toEqual({
      start: 3_400,
      duration: 1_600,
      mediaStart: 1_900,
    })

    // 2 倍速裁剪按倍速折算素材长度与入点
    const fast = { ...middle, playbackRate: 2 }
    expect(trimBounds(fast, 'end', [fast], 6_000).max).toBe(5_250)
    const fastStart = trimBounds(fast, 'start', [fast], 6_000)
    expect(fastStart.min).toBe(2_250)
    expect(trimmed(fast, 'start', 3_400, fastStart)).toEqual({
      start: 3_400,
      duration: 1_600,
      mediaStart: 2_300,
    })

    // 元素片段：结尾无时长上限，开头受 playbackStart 限制
    const title = host({ id: 'k', start: 3_000, duration: 2_000, playbackStart: 600 })
    expect(trimBounds(title, 'start', [first, title], undefined)).toEqual({
      min: 2_400,
      max: 4_900,
    })
    expect(trimBounds(title, 'end', [first, title], 1_000).max).toBe(Infinity)

    // 音频片段与字幕跨区互不阻挡
    const music = audio({ id: 'm', start: 2_500, duration: 1_500, mediaStart: 1_000 })
    expect(trimBounds(music, 'end', [first, music], 3_000)).toEqual({ min: 2_600, max: 4_500 })
    const cap = caption({ start: 3_000, duration: 2_000 })
    expect(trimBounds(cap, 'start', [first, middle, cap], undefined)).toEqual({
      min: 0,
      max: 4_900,
    })
  })

  it('slipped 原片截取入点/出点/整段拖动（含倍速与循环音频）', () => {
    const SOURCE = 6_000
    const clip = video({ id: 's', start: 1_000, duration: 2_000, mediaStart: 2_000 })
    const next = video({ id: 'n', start: 4_000, duration: 1_000 })
    const row = [clip, next]

    expect(slipped(clip, 'start', 0, row, SOURCE)).toEqual({
      start: 1_000,
      duration: 3_000,
      mediaStart: 1_000,
    })
    expect(slipped(clip, 'start', 3_990, row, SOURCE).duration).toBe(MIN_CLIP_MS)
    expect(slipped(clip, 'end', 6_000, row, SOURCE).duration).toBe(3_000)
    expect(slipped(clip, 'body', 5_900, row, SOURCE)).toEqual({
      start: 1_000,
      duration: 2_000,
      mediaStart: 4_000,
    })

    const fast = video({ id: 'f', start: 0, duration: 1_000, mediaStart: 1_000, playbackRate: 2 })
    expect(slipped(fast, 'end', 9_000, [fast], SOURCE).duration).toBe(2_500)
    expect(
      slipped(audio({ duration: 8_000, loop: true }), 'body', 3_000, [], SOURCE).mediaStart,
    ).toBe(0)
  })

  it('成组裁剪按最受限成员统一夹紧，支持同轨相邻、跨轨与混合类型', () => {
    const left = video({ id: 'l', start: 0, duration: 2_000, mediaStart: 500, src: 'l.mp4' })
    const right = video({ id: 'r', start: 2_000, duration: 2_000, src: 'r.mp4' })
    const upper = video({
      id: 'u',
      start: 1_000,
      duration: 2_000,
      mediaStart: 1_000,
      src: 'u.mp4',
      track: 1,
    })
    const videos = [left, right, upper]
    const lengths = new Map([
      ['l.mp4', 10_000],
      ['r.mp4', 3_000],
      ['u.mp4', 5_000],
      ['p.mp4', 4_000],
      ['a.mp3', 2_500],
    ])
    const known = (clip: FilmClip) => lengths.get(srcOf(clip))

    expect(groupTrimRange([left, right], 'end', videos, known)).toEqual({ min: -1_900, max: 0 })
    const out = Object.fromEntries(
      groupTrimmed([right, upper], 'end', 2_000, videos, known),
    ) as Record<string, Timing>
    expect(out).toEqual({
      r: { start: 2_000, duration: 3_000, mediaStart: 0 },
      u: { start: 1_000, duration: 3_000, mediaStart: 1_000 },
    })

    // 混合类型一起裁按最受限成员收住
    const shot = video({ id: 'p', start: 1_000, duration: 2_000, mediaStart: 500, src: 'p.mp4' })
    const title = host({ id: 'k', start: 1_000, duration: 2_000, playbackStart: 300, track: 1 })
    const music = audio({ id: 'a', start: 2_000, duration: 1_000, mediaStart: 1_000, src: 'a.mp3' })
    const mixed = [shot, title, music]
    const startMixed = groupTrimmed(mixed, 'start', -1_000, mixed, known)
    expectValidFilm(mixed.map((clip) => ({ ...clip, ...startMixed.get(clip.id) })))
    expect(Object.fromEntries(startMixed)).toEqual({
      p: { start: 700, duration: 2_300, mediaStart: 200 },
      k: { start: 700, duration: 2_300, mediaStart: 0 },
      a: { start: 1_700, duration: 1_300, mediaStart: 700 },
    })
    const endMixed = groupTrimmed(mixed, 'end', 5_000, mixed, known)
    expect(Object.fromEntries(endMixed)).toEqual({
      p: { start: 1_000, duration: 2_500, mediaStart: 500 },
      k: { start: 1_000, duration: 2_500, mediaStart: 300 },
      a: { start: 2_000, duration: 1_500, mediaStart: 1_000 },
    })
  })
})
