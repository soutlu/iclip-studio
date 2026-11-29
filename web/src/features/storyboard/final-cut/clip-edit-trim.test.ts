import { describe, expect, it } from 'vitest'
import { audio, caption, host, video } from '@/testing/final-cut'
import {
  groupTrimmed,
  groupTrimRange,
  slipped,
  trimBounds,
  trimmed,
  type Timing,
} from './clip-edit'
import { MIN_CLIP_MS, type FilmClip } from './composition/film'
import { zoneOf } from './placement'

const first = video({ id: 'a', start: 0, duration: 2_000 })
const middle = video({ id: 'b', start: 3_000, duration: 2_000, mediaStart: 1_500 })
const last = video({ id: 'c', start: 6_000, duration: 1_000 })
const above = video({ id: 'd', start: 2_000, duration: 5_000, track: 1 })
const film = [first, middle, last, above]

/** 片段写着的地址：素材地址或条目文件；「其他」片段和字幕没有。 */
const srcOf = (clip: FilmClip) => (clip.kind === 'other' || clip.kind === 'caption' ? '' : clip.src)

/** 每次改完都要满足的两条：同一行（同一个区、同一个行号）的片段不重叠，起点不为负。 */
const expectValidFilm = (clips: readonly FilmClip[]) => {
  for (const clip of clips) {
    expect(clip.start, `${clip.id} 的起点`).toBeGreaterThanOrEqual(0)
    for (const other of clips) {
      if (other === clip || other.track !== clip.track || zoneOf(other) !== zoneOf(clip)) continue
      const overlapping =
        clip.start < other.start + other.duration && other.start < clip.start + clip.duration
      expect(overlapping, `${clip.id} 和 ${other.id} 重叠`).toBe(false)
    }
  }
}

describe('裁剪一个片段', () => {
  it('开头：往前不压到前一个片段，也不早于素材的开头；往后至少留最短的长度', () => {
    expect(trimBounds(middle, 'start', film, 6_000)).toEqual({ min: 2_000, max: 4_900 })
    const tight = { ...middle, mediaStart: 400 }
    expect(trimBounds(tight, 'start', film, 6_000).min).toBe(2_600)
  })

  it('结尾：往后不压到后一个片段，也不超出素材的结尾；别的行不挡路', () => {
    expect(trimBounds(middle, 'end', film, 10_000)).toEqual({ min: 3_100, max: 6_000 })
    expect(trimBounds(middle, 'end', film, 4_000).max).toBe(5_500)
    // 后面没有片段：只受素材长度限制，final-cut 多长都行
    expect(trimBounds(last, 'end', film, 200_000).max).toBe(206_000)
  })

  it('素材总长还不知道：结尾只能往里收', () => {
    expect(trimBounds(middle, 'end', film, undefined).max).toBe(5_000)
  })

  it('裁开头：起点和入点一起往后，结尾不动', () => {
    const bounds = trimBounds(middle, 'start', film, 6_000)
    expect(trimmed(middle, 'start', 3_400, bounds)).toEqual({
      start: 3_400,
      duration: 1_600,
      mediaStart: 1_900,
    })
    expect(trimmed(middle, 'start', 0, bounds)).toEqual({
      start: 2_000,
      duration: 3_000,
      mediaStart: 500,
    })
  })

  it('裁结尾：只改长度', () => {
    const bounds = trimBounds(middle, 'end', film, 10_000)
    expect(trimmed(middle, 'end', 9_000, bounds)).toEqual({
      start: 3_000,
      duration: 3_000,
      mediaStart: 1_500,
    })
  })

  it('2 倍速：结尾最多到（素材长 − 入点）÷ 2；开头往前最多拉回入点 ÷ 2，往后裁时入点动两倍', () => {
    // 第 3 秒起、素材从 1.5 秒放起；素材 6 秒，剩下 4.5 秒，2 倍速在 final-cut 里能放 2.25 秒
    const fast = { ...middle, playbackRate: 2 }
    const lone = [fast]
    expect(trimBounds(fast, 'end', lone, 6_000).max).toBe(5_250)
    expect(trimBounds({ ...middle, playbackRate: 0.5 }, 'end', lone, 6_000).max).toBe(12_000)
    const head = trimBounds(fast, 'start', lone, 6_000)
    expect(head.min).toBe(2_250)
    expect(trimmed(fast, 'start', 3_400, head)).toEqual({
      start: 3_400,
      duration: 1_600,
      mediaStart: 2_300,
    })
    expect(trimmed(fast, 'start', 0, head)).toEqual({
      start: 2_250,
      duration: 2_750,
      mediaStart: 0,
    })
  })

  it('音频片段按它的速度算：0.5 倍速时剩下的音频在 final-cut 里放两倍长', () => {
    const slow = audio({ start: 1_000, duration: 1_000, mediaStart: 500, playbackRate: 0.5 })
    expect(trimBounds(slow, 'end', [slow], 2_000).max).toBe(4_000)
  })
})

describe('裁组件或块的片段和音频片段', () => {
  // 画面区第 0 行：视频片段 a（0–2 秒）、组件或块的片段 k（3–5 秒）；声音区第 0 行：音频片段 m（2.5–4 秒）
  const title = host({ id: 'k', start: 3_000, duration: 2_000 })
  const music = audio({ id: 'm', start: 2_500, duration: 1_500, mediaStart: 1_000 })
  const mixed = [first, title, music]

  it('组件或块的片段裁开头：往后裁多少，从第几秒开始播就加多少', () => {
    const bounds = trimBounds(title, 'start', mixed, undefined)
    expect(trimmed(title, 'start', 3_400, bounds)).toEqual({
      start: 3_400,
      duration: 1_600,
      mediaStart: 400,
    })
  })

  it('组件或块的片段开头往前拉：从第几秒开始播跟着减，减到 0 为止；也不压到前一个片段', () => {
    // 从头播的组件或块的片段开头不能往前拉
    expect(trimBounds(title, 'start', mixed, undefined)).toEqual({ min: 3_000, max: 4_900 })
    const late = { ...title, playbackStart: 600 }
    const bounds = trimBounds(late, 'start', mixed, undefined)
    expect(bounds).toEqual({ min: 2_400, max: 4_900 })
    expect(trimmed(late, 'start', 2_000, bounds)).toEqual({
      start: 2_400,
      duration: 2_600,
      mediaStart: 0,
    })
    const later = { ...title, playbackStart: 1_500 }
    expect(trimBounds(later, 'start', mixed, undefined).min).toBe(2_000)
  })

  it('「其他」片段没有入点：开头往前只被前一个片段挡住，结尾没有上限', () => {
    const other: FilmClip = {
      kind: 'other',
      id: 'o',
      label: '手写文字',
      start: 3_000,
      duration: 2_000,
      track: 0,
      hidden: false,
      link: null,
      z: 0,
    }
    const row = [first, other]
    expect(trimBounds(other, 'start', row, undefined)).toEqual({ min: 2_000, max: 4_900 })
    expect(trimmed(other, 'start', 2_500, trimBounds(other, 'start', row, undefined))).toEqual({
      start: 2_500,
      duration: 2_500,
      mediaStart: 0,
    })
    expect(trimBounds(other, 'end', row, undefined).max).toBe(Infinity)
  })

  it('字幕没有入点：开头往前只被前一句挡住，结尾只被后一句挡住，同一时间的视频片段不挡', () => {
    const before = caption({ id: 'cap-0', start: 0, duration: 1_000 })
    const one = caption({ start: 3_000, duration: 2_000 })
    const after = caption({ id: 'cap-2', start: 6_000, duration: 1_000 })
    const row = [first, middle, before, one, after]
    expect(trimBounds(one, 'start', row, undefined)).toEqual({ min: 1_000, max: 4_900 })
    expect(trimBounds(one, 'end', row, undefined)).toEqual({ min: 3_100, max: 6_000 })
    expect(trimmed(one, 'start', 1_500, trimBounds(one, 'start', row, undefined))).toEqual({
      start: 1_500,
      duration: 3_500,
      mediaStart: 0,
    })
  })

  it('组件或块的片段结尾没有上限：给了长度、长度没读到都不看，只被同一行后面的片段挡住', () => {
    expect(trimBounds(title, 'end', mixed, 1_000).max).toBe(Infinity)
    expect(trimBounds(title, 'end', mixed, undefined).max).toBe(Infinity)
    const next = host({ id: 'n', start: 8_000 })
    expect(trimBounds(title, 'end', [...mixed, next], undefined).max).toBe(8_000)
  })

  it('音频片段结尾最多拉到音频剩下的长度：从入点算起；开着循环也一样', () => {
    // 3 秒的音频从第 1 秒放起，还剩 2 秒：结尾最多到 2.5 + 2 = 4.5 秒
    expect(trimBounds(music, 'end', mixed, 3_000)).toEqual({ min: 2_600, max: 4_500 })
    expect(trimBounds({ ...music, loop: true }, 'end', mixed, 3_000).max).toBe(4_500)
    expect(trimBounds({ ...music, mediaStart: 0 }, 'end', mixed, 3_000).max).toBe(5_500)
  })

  it('音频的时长还没读到：结尾只能往里收', () => {
    expect(trimBounds(music, 'end', mixed, undefined)).toEqual({ min: 2_600, max: 4_000 })
  })

  it('音频片段裁开头：不早于音频的开头，入点跟着动；别的区同号的行上的片段不挡路', () => {
    const bounds = trimBounds(music, 'start', mixed, 3_000)
    expect(bounds).toEqual({ min: 1_500, max: 3_900 })
    expect(trimmed(music, 'start', 1_500, bounds)).toEqual({
      start: 1_500,
      duration: 2_500,
      mediaStart: 0,
    })
  })
})

describe('原片截取', () => {
  // 素材 6 秒；片段在 final-cut 的 1–3 秒，用素材的 2–4 秒；同一行 4 秒处有下一个片段，别的行不挡路
  const SOURCE = 6_000
  const clip = video({ id: 's', start: 1_000, duration: 2_000, mediaStart: 2_000 })
  const next = video({ id: 'n', start: 4_000, duration: 1_000 })
  const elsewhere = video({ id: 'o', start: 3_000, duration: 1_000, track: 1 })
  const row = [clip, next, elsewhere]
  const alone = [clip, elsewhere]

  it('拖入点：出点不动，片段的开始不动、时长跟着变；往前拉碰到后面的片段就停，不早于素材开头', () => {
    expect(slipped(clip, 'start', 2_500, row, SOURCE)).toEqual({
      start: 1_000,
      duration: 1_500,
      mediaStart: 2_500,
    })
    // 后面的片段在 4 秒：时长最多 3 秒，入点最早到 1 秒
    expect(slipped(clip, 'start', 0, row, SOURCE)).toEqual({
      start: 1_000,
      duration: 3_000,
      mediaStart: 1_000,
    })
    expect(slipped(clip, 'start', -500, alone, SOURCE)).toEqual({
      start: 1_000,
      duration: 4_000,
      mediaStart: 0,
    })
  })

  it('拖入点：出点在素材最后时也能往前拉，只被后面的片段挡住', () => {
    const atEnd = video({ id: 'e', start: 0, duration: 2_000, mediaStart: 4_000 })
    expect(slipped(atEnd, 'start', 0, [atEnd], SOURCE)).toEqual({
      start: 0,
      duration: 6_000,
      mediaStart: 0,
    })
    const blocker = video({ id: 'b', start: 3_000, duration: 1_000 })
    expect(slipped(atEnd, 'start', 0, [atEnd, blocker], SOURCE)).toEqual({
      start: 0,
      duration: 3_000,
      mediaStart: 3_000,
    })
  })

  it('拖入点：往后推最多到出点前留够最短时长', () => {
    expect(slipped(clip, 'start', 3_990, row, SOURCE)).toEqual({
      start: 1_000,
      duration: MIN_CLIP_MS,
      mediaStart: 4_000 - MIN_CLIP_MS,
    })
  })

  it('拖出点：入点不动；往外碰到后面的片段、素材结尾就停，往里留够最短时长', () => {
    expect(slipped(clip, 'end', 3_500, row, SOURCE)).toEqual({
      start: 1_000,
      duration: 1_500,
      mediaStart: 2_000,
    })
    expect(slipped(clip, 'end', 6_000, row, SOURCE).duration).toBe(3_000)
    expect(slipped(clip, 'end', 9_000, alone, SOURCE).duration).toBe(4_000)
    expect(slipped(clip, 'end', 0, row, SOURCE).duration).toBe(MIN_CLIP_MS)
  })

  it('拖整段：时长不变，框的正中对到指针处，收在素材里', () => {
    expect(slipped(clip, 'body', 3_000, row, SOURCE)).toEqual({
      start: 1_000,
      duration: 2_000,
      mediaStart: 2_000,
    })
    expect(slipped(clip, 'body', 1_200, row, SOURCE).mediaStart).toBe(200)
    expect(slipped(clip, 'body', 500, row, SOURCE).mediaStart).toBe(0)
    expect(slipped(clip, 'body', 5_900, row, SOURCE).mediaStart).toBe(4_000)
    // 后面的片段不挡：时长没变，不会压过去
    expect(slipped(clip, 'body', 5_900, row, SOURCE).duration).toBe(2_000)
  })

  it('2 倍速：用掉的素材是时长的两倍；入点、出点按素材时间换成 final-cut 的时长', () => {
    // final-cut 的 0–1 秒，用素材的 1–3 秒
    const fast = video({ id: 'f', start: 0, duration: 1_000, mediaStart: 1_000, playbackRate: 2 })
    expect(slipped(fast, 'end', 5_000, [fast], SOURCE)).toEqual({
      start: 0,
      duration: 2_000,
      mediaStart: 1_000,
    })
    // 素材剩下 5 秒，2 倍速只够放 2.5 秒
    expect(slipped(fast, 'end', 9_000, [fast], SOURCE).duration).toBe(2_500)
    expect(slipped(fast, 'start', 0, [fast], SOURCE)).toEqual({
      start: 0,
      duration: 1_500,
      mediaStart: 0,
    })
    expect(slipped(fast, 'start', 3_000, [fast], SOURCE)).toEqual({
      start: 0,
      duration: MIN_CLIP_MS,
      mediaStart: 3_000 - MIN_CLIP_MS * 2,
    })
    expect(slipped(fast, 'body', 6_000, [fast], SOURCE).mediaStart).toBe(4_000)
  })

  it('开着循环的音频用掉的比素材还长：整段只能从 0 开始', () => {
    const looped = audio({ duration: 8_000, loop: true })
    expect(slipped(looped, 'body', 3_000, [looped], SOURCE)).toEqual({
      start: 0,
      duration: 8_000,
      mediaStart: 0,
    })
  })
})

describe('成组裁剪', () => {
  // 第一行：相邻的 l、r，后面隔开的 n；第二行：u
  const left = video({ id: 'l', start: 0, duration: 2_000, mediaStart: 500, src: 'l.mp4' })
  const right = video({ id: 'r', start: 2_000, duration: 2_000, src: 'r.mp4' })
  const next = video({ id: 'n', start: 6_000, duration: 1_000, src: 'n.mp4' })
  const upper = video({
    id: 'u',
    start: 1_000,
    duration: 2_000,
    mediaStart: 1_000,
    src: 'u.mp4',
    track: 1,
  })
  const videos = [left, right, next, upper]
  const sources = new Map([
    ['l.mp4', 10_000],
    ['r.mp4', 3_000],
    ['n.mp4', 10_000],
    ['u.mp4', 5_000],
  ])
  const known = (clip: FilmClip) => sources.get(srcOf(clip))

  /** 一起裁完以后的 final-cut；先检查三条，再按片段给出各自的起止和入点。 */
  const trimmedGroup = (
    members: readonly FilmClip[],
    edge: 'start' | 'end',
    delta: number,
    sourceMs = known,
  ) => {
    const timings = groupTrimmed(members, edge, delta, videos, sourceMs)
    expectValidFilm(videos.map((clip) => ({ ...clip, ...timings.get(clip.id) })))
    return Object.fromEntries(timings) as Record<string, Timing>
  }

  it('同一行相邻的两个一起裁结尾：往外拉被后一个片段挡住，往里收两个一起收', () => {
    expect(groupTrimRange([left, right], 'end', videos, known)).toEqual({ min: -1_900, max: 0 })
    expect(trimmedGroup([left, right], 'end', 500)).toEqual({
      l: { start: 0, duration: 2_000, mediaStart: 500 },
      r: { start: 2_000, duration: 2_000, mediaStart: 0 },
    })
    expect(trimmedGroup([left, right], 'end', -500)).toEqual({
      l: { start: 0, duration: 1_500, mediaStart: 500 },
      r: { start: 2_000, duration: 1_500, mediaStart: 0 },
    })
  })

  it('同一行相邻的两个一起裁开头：往前拉被前一个片段挡住，往后收起点和入点一起动', () => {
    expect(trimmedGroup([left, right], 'start', -300)).toEqual({
      l: { start: 0, duration: 2_000, mediaStart: 500 },
      r: { start: 2_000, duration: 2_000, mediaStart: 0 },
    })
    expect(trimmedGroup([left, right], 'start', 400)).toEqual({
      l: { start: 400, duration: 1_600, mediaStart: 900 },
      r: { start: 2_400, duration: 1_600, mediaStart: 400 },
    })
  })

  it('不同行的两个一起往外拉：按素材剩得最少的那个收住', () => {
    expect(trimmedGroup([right, upper], 'end', 2_000)).toEqual({
      r: { start: 2_000, duration: 3_000, mediaStart: 0 },
      u: { start: 1_000, duration: 3_000, mediaStart: 1_000 },
    })
  })

  it('一起往里收：按最短的长度收住', () => {
    expect(trimmedGroup([left, upper], 'end', -5_000)).toEqual({
      l: { start: 0, duration: 100, mediaStart: 500 },
      u: { start: 1_000, duration: 100, mediaStart: 1_000 },
    })
  })

  it('有一个片段的素材总长还没读到：结尾不能往外拉，往里收照样可以', () => {
    const unread = (clip: FilmClip) => (srcOf(clip) === 'u.mp4' ? undefined : known(clip))
    expect(trimmedGroup([right, upper], 'end', 1_000, unread)).toEqual({
      r: { start: 2_000, duration: 2_000, mediaStart: 0 },
      u: { start: 1_000, duration: 2_000, mediaStart: 1_000 },
    })
    expect(trimmedGroup([right, upper], 'end', -500, unread)).toEqual({
      r: { start: 2_000, duration: 1_500, mediaStart: 0 },
      u: { start: 1_000, duration: 1_500, mediaStart: 1_000 },
    })
  })

  it('三种片段一起裁：同一个量，按最受限的那个收住；组件或块的片段从第几秒开始播跟着动，结尾不受长度限制', () => {
    // 画面区第 0 行：视频片段 p（1–3 秒，入点 0.5 秒，素材 4 秒）；第 1 行：组件或块的片段 k（1–3 秒，从第 0.3 秒播）；
    // 声音区第 0 行：音频片段 a（2–3 秒，入点 1 秒，音频 2.5 秒）
    const shot = video({ id: 'p', start: 1_000, duration: 2_000, mediaStart: 500, src: 'p.mp4' })
    const title = host({
      id: 'k',
      start: 1_000,
      duration: 2_000,
      playbackStart: 300,
      track: 1,
    })
    const music = audio({ id: 'a', start: 2_000, duration: 1_000, mediaStart: 1_000, src: 'a.mp3' })
    const clips = [shot, title, music]
    const lengths = new Map([
      ['p.mp4', 4_000],
      ['a.mp3', 2_500],
    ])
    const lengthOf = (clip: FilmClip) => lengths.get(srcOf(clip))
    const together = (edge: 'start' | 'end', delta: number) => {
      const timings = groupTrimmed(clips, edge, delta, clips, lengthOf)
      expectValidFilm(clips.map((clip) => ({ ...clip, ...timings.get(clip.id) })))
      return Object.fromEntries(timings) as Record<string, Timing>
    }
    // 开头往前拉 1 秒：组件或块的片段只能往前 0.3 秒（视频片段 0.5 秒、音频片段 1 秒）
    expect(together('start', -1_000)).toEqual({
      p: { start: 700, duration: 2_300, mediaStart: 200 },
      k: { start: 700, duration: 2_300, mediaStart: 0 },
      a: { start: 1_700, duration: 1_300, mediaStart: 700 },
    })
    // 开头往后裁 0.5 秒：三个的入点都加 0.5 秒
    expect(together('start', 500)).toEqual({
      p: { start: 1_500, duration: 1_500, mediaStart: 1_000 },
      k: { start: 1_500, duration: 1_500, mediaStart: 800 },
      a: { start: 2_500, duration: 500, mediaStart: 1_500 },
    })
    // 结尾往后拉 5 秒：音频只剩 0.5 秒（视频片段还能拉 1.5 秒，组件或块的片段不限）
    expect(together('end', 5_000)).toEqual({
      p: { start: 1_000, duration: 2_500, mediaStart: 500 },
      k: { start: 1_000, duration: 2_500, mediaStart: 300 },
      a: { start: 2_000, duration: 1_500, mediaStart: 1_000 },
    })
  })

  it('只有一个片段：和单独裁它一样', () => {
    for (const [edge, timeMs] of [
      ['start', 1_200],
      ['start', -1_000],
      ['end', 9_000],
      ['end', 2_050],
    ] as const) {
      const edgeMs = edge === 'start' ? upper.start : upper.start + upper.duration
      expect(trimmedGroup([upper], edge, timeMs - edgeMs)['u']).toEqual(
        trimmed(upper, edge, timeMs, trimBounds(upper, edge, videos, known(upper))),
      )
    }
  })
})
