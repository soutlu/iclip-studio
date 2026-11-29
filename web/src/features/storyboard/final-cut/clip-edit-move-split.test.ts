import { describe, expect, it } from 'vitest'
import { audio, caption, host, video } from '@/testing/final-cut'
import {
  editGroup,
  gapClosing,
  groupShift,
  groupTrimmed,
  linkedGroup,
  linkedPartners,
  playheadSplit,
  razorSplit,
  rippleStarts,
  sourceTrimmed,
  splitAllAt,
  splitAt,
  SPLIT_REFUSAL_TEXT,
  trimBounds,
  withLinkedStarts,
  type Links,
} from './clip-edit'
import { MIN_CLIP_MS, type FilmClip } from './composition/film'
import { zoneOf } from './placement'

const first = video({ id: 'a', start: 0, duration: 2_000 })
const middle = video({ id: 'b', start: 3_000, duration: 2_000, mediaStart: 1_500 })
const last = video({ id: 'c', start: 6_000, duration: 1_000 })
const above = video({ id: 'd', start: 2_000, duration: 5_000, track: 1 })
const film = [first, middle, last, above]

const VISUAL_0 = { zone: 'visual', track: 0 } as const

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

const NEW_ROW = 99

const shifted = (
  clips: readonly FilmClip[],
  grabbed: FilmClip,
  ids: readonly string[],
  wantedDelta: number,
  track: number | null,
) => {
  const group = new Set([grabbed.id, ...ids])
  const result = groupShift(grabbed, group, clips, wantedDelta, track)
  const after = clips.map((clip) =>
    group.has(clip.id)
      ? {
          ...clip,
          start: clip.start + result.delta,
          track: clip.id === grabbed.id ? (result.track ?? NEW_ROW) : clip.track,
        }
      : clip,
  )
  expectValidFilm(after)
  return result
}

describe('挪一个片段（只有它自己的一组）', () => {
  const offGrid = video({ id: 'e', start: 0, duration: 1_234, track: 2 })
  const nearOffGrid = video({ id: 'h', start: 2_005, duration: 1_000, track: 2 })
  const packed = video({ id: 'p', start: 0, duration: 117_500, track: 3 })
  const tail = video({ id: 'q', start: 118_000, duration: 2_000, track: 3 })
  const lone = video({ id: 't', start: 1_000, duration: 1_000, track: 4 })
  const short = video({ id: 's', start: 3_000, duration: 400, track: 4 })
  const spare = video({ id: 'k', start: 0, duration: 1_000, track: 5 })
  const table = [...film, offGrid, nearOffGrid, packed, tail, lone, short, spare]
  // 每条：片段、想要的起点、要去的行、最后的起点
  const cases: [string, FilmClip, number, number, number][] = [
    ['挪到空处', middle, 2_200, 0, 2_200],
    ['落点被占：落到最近的空位', middle, 5_200, 0, 4_000],
    ['自己原来的位置不算占用', middle, 3_500, 0, 3_500],
    ['空位不够长：接在这一行最后一个片段后面', above, 2_500, 0, 7_000],
    ['拖到很后面：final-cut 多长都行', last, 500_000, 0, 500_000],
    ['别的行不挡路', first, 0, 1, 0],
    ['换到别的行、落点被占：落到最近的空位', first, 3_000, 1, 0],
    ['两边一样近：取靠后的', spare, 1_000, 4, 2_000],
    ['长度不在 10 毫秒上', offGrid, 1_900, 0, 7_000],
    ['邻居的边不在 10 毫秒上', nearOffGrid, 1_000, 2, 1_240],
    ['两个片段中间有放得下的空位', short, 117_000, 3, 117_500],
  ]

  it.each(cases)('%s', (_, clip, wantedStart, track, start) => {
    const result = shifted(table, clip, [], wantedStart - clip.start, track)
    expect(clip.start + result.delta).toBe(start)
    expect(result.track).toBe(track)
  })

  it('要去的行中间的空放不下：接在那一行最后一个片段后面', () => {
    // 第四行从 0 排到 117.5 秒、118 到 120 秒，中间只有半秒的空：1 秒长的片段放不进去
    expect(shifted(table, last, [], 111_000, 3)).toEqual({ delta: 114_000, track: 3 })
  })

  it('新开一行：想放在哪就放在哪', () => {
    for (const wantedStart of [500, 500_000]) {
      const result = shifted(table, last, [], wantedStart - last.start, null)
      expect(last.start + result.delta).toBe(wantedStart)
      expect(result.track).toBeNull()
    }
  })
})

describe('成组挪动', () => {
  // 第一行：选中的 f，没选中的 o；第二行：选中的 g（被抓的片段）；第三行：没选中的 y
  const follower = video({ id: 'f', start: 0, duration: 2_000 })
  const obstacle = video({ id: 'o', start: 3_000, duration: 2_000 })
  const grabbed = video({ id: 'g', start: 1_000, duration: 1_000, track: 1 })
  const blocker = video({ id: 'y', start: 2_500, duration: 1_500, track: 2 })
  const videos = [follower, obstacle, grabbed, blocker]

  it('同伴会压到没选中的片段：整组停在大家都放得下的地方', () => {
    expect(shifted(videos, grabbed, ['f'], 1_500, 1)).toEqual({ delta: 1_000, track: 1 })
  })

  it('同伴放得下就照想要的挪；同一行的同伴互相不挡路', () => {
    expect(shifted(videos, grabbed, ['f'], 600, 1)).toEqual({ delta: 600, track: 1 })
    const next = video({ id: 'n', start: 2_000, duration: 1_000 })
    const row = [follower, next, video({ id: 'z', start: 6_000, duration: 1_000 })]
    expect(shifted(row, next, ['f'], 1_500, 0)).toEqual({ delta: 1_500, track: 0 })
  })

  it('被抓的片段换到有时间重叠的同伴的那一行：不许换，留在自己那一行挪', () => {
    expect(shifted(videos, grabbed, ['f'], 500, 0)).toEqual({ delta: 500, track: 1 })
  })

  it('被抓的片段换到另一行、那里有别的片段挡路：取两边都放得下的最近处', () => {
    expect(shifted(videos, grabbed, ['f'], 1_000, 2)).toEqual({ delta: 500, track: 2 })
  })

  it('被抓的片段新开一行：新的一行上没有别的片段，同伴照样要避让', () => {
    expect(shifted(videos, grabbed, ['f'], 1_500, null)).toEqual({ delta: 1_000, track: null })
  })

  it('被抓的片段要去的行前面都占满了：整组挪到它能接在那一行最后一个片段后面的地方', () => {
    const full = video({ id: 'w', start: 0, duration: 119_500, track: 3 })
    expect(shifted([...videos, full], grabbed, ['f'], 500, 3)).toEqual({
      delta: 118_500,
      track: 3,
    })
  })

  it('整组往前顶到 0：最靠前的片段停在 0', () => {
    const late = video({ id: 'l', start: 4_000, duration: 1_000, track: 1 })
    const early = video({ id: 'e', start: 800, duration: 1_000, track: 2 })
    expect(shifted([late, early], late, ['e'], -3_000, 1)).toEqual({ delta: -800, track: 1 })
  })

  it('同伴是音频片段：它只避让声音区同号那一行上的片段，画面区同号的行不挡它', () => {
    // f 在画面区第 0 行；选中的音频片段 s 在声音区第 0 行，后面有没选中的音频片段 q
    const sound = audio({ id: 's', start: 0, duration: 1_000 })
    const queued = audio({ id: 'q', start: 2_500, duration: 1_000 })
    const film = [...videos, sound, queued]
    // 挪 1 秒：s 到 1–2 秒，不碰 q；画面区第 0 行的 o（3–5 秒）不挡 s
    expect(shifted(film, grabbed, ['s'], 1_000, 1)).toEqual({ delta: 1_000, track: 1 })
    // 想挪 2 秒：s 会压到 q，整组退到 s 刚好接在 q 前面
    expect(shifted(film, grabbed, ['s'], 2_000, 1)).toEqual({ delta: 1_500, track: 1 })
  })

  it('被抓的音频片段换到声音区的另一行：只看那一行的音频片段，画面区同号的行不挡路', () => {
    const sound = audio({ id: 's', start: 0, duration: 1_000 })
    const other = audio({ id: 'q', start: 4_000, duration: 1_000, track: 1 })
    // 声音区第 1 行只有 q（4–5 秒）；画面区第 1 行的 g（1–2 秒）不挡
    expect(shifted([...videos, sound, other], sound, [], 1_000, 1)).toEqual({
      delta: 1_000,
      track: 1,
    })
  })

  it('整组往后挪：final-cut 多长都行', () => {
    const end = video({ id: 'l', start: 110_000, duration: 5_000, track: 1 })
    const head = video({ id: 'e', start: 100_000, duration: 1_000, track: 2 })
    expect(shifted([end, head], head, ['l'], 20_000, 2)).toEqual({ delta: 20_000, track: 2 })
  })
})

describe('挪字幕、字幕和别的片段一起挪', () => {
  // 字幕那一行：0–1 秒、3–4 秒两句；画面区第 0 行同一时间有视频片段
  const early = caption({ id: 'cap-a', start: 0, duration: 1_000 })
  const late = caption({ id: 'cap-b', start: 3_000, duration: 1_000 })
  const shot = video({ id: 'v', start: 0, duration: 4_000 })
  const clips = [early, late, shot]

  it('字幕碰到同一行的别的字幕就停：落在最近的空处；视频片段不挡它', () => {
    expect(shifted(clips, early, [], 2_500, 0)).toEqual({ delta: 2_000, track: 0 })
    expect(shifted(clips, early, [], 1_200, 0)).toEqual({ delta: 1_200, track: 0 })
  })

  it('和视频片段一起挪：各自只避让自己那一行，挪同一个时间差', () => {
    const lone = video({ id: 'w', start: 0, duration: 1_000, track: 1 })
    expect(shifted([...clips, lone], lone, ['cap-a'], 2_500, 1)).toEqual({
      delta: 2_000,
      track: 1,
    })
  })
})

describe('拖一个片段时一起动的片段', () => {
  const line = caption({ id: 'cap-a', start: 0, duration: 1_000 })
  const other = caption({ id: 'cap-b', start: 2_000, duration: 1_000 })
  const shot = video({ id: 'v', start: 0, duration: 2_000, link: 'lk-1' })
  const voice = audio({ id: 'a', start: 0, duration: 2_000, link: 'lk-1' })
  const clips = [line, other, shot, voice]
  const selected = new Set(['cap-a', 'cap-b', 'v'])

  it('不在多选里：只有它自己（和联动的伙伴）', () => {
    expect(editGroup(line, new Set(['v']), clips, 'move')).toEqual(new Set(['cap-a']))
    expect(editGroup(shot, new Set(), clips, 'end')).toEqual(new Set(['v', 'a']))
  })

  it('挪动：整个选中一起挪，联动的伙伴跟着', () => {
    expect(editGroup(line, selected, clips, 'move')).toEqual(new Set(['cap-a', 'cap-b', 'v', 'a']))
  })

  it('裁剪只裁同类的：拖字幕时只有选中的字幕，拖别的片段时选中的字幕不跟着', () => {
    expect(editGroup(line, selected, clips, 'start')).toEqual(new Set(['cap-a', 'cap-b']))
    expect(editGroup(shot, selected, clips, 'end')).toEqual(new Set(['v', 'a']))
  })
})

describe('合拢空档', () => {
  it('点在两个片段之间的空档上：它后面这一行的片段都往前挪这个空档的宽度', () => {
    const closing = gapClosing(film, VISUAL_0, 2_500)
    expect([...closing.one]).toEqual([
      ['b', 2_000],
      ['c', 5_000],
    ])
    expect([...closing.all]).toEqual([
      ['b', 2_000],
      ['c', 4_000],
    ])
  })

  it('点在片段上，或者点在最后一个片段后面：没有这一个空档可合拢', () => {
    expect(gapClosing(film, VISUAL_0, 1_000).one.size).toBe(0)
    expect(gapClosing(film, VISUAL_0, 9_000).one.size).toBe(0)
  })

  it('这一行没有空档：两种都没有可挪的；开头的空也算空档', () => {
    const tight = [first, video({ id: 'e', start: 2_000, duration: 1_000 })]
    expect(gapClosing(tight, VISUAL_0, 5_000).all.size).toBe(0)
    expect([...gapClosing(film, { zone: 'visual', track: 1 }, 500).one]).toEqual([['d', 0]])
  })

  it('只合拢这个区这一行的片段：声音区第 0 行和画面区第 0 行各算各的', () => {
    const music = audio({ id: 'm', start: 4_000, duration: 1_000 })
    expect([...gapClosing([...film, music], { zone: 'audio', track: 0 }, 1_000).one]).toEqual([
      ['m', 0],
    ])
    expect([...gapClosing([...film, music], VISUAL_0, 2_500).all]).toEqual([
      ['b', 2_000],
      ['c', 4_000],
    ])
  })

  it('字幕那一行不合拢：两种都没有可挪的', () => {
    const lines = [caption({ start: 1_000 }), caption({ id: 'cap-b2', start: 5_000 })]
    expect(gapClosing(lines, { zone: 'caption', track: 0 }, 4_000)).toEqual({
      one: new Map(),
      all: new Map(),
    })
  })
})

describe('波纹编辑', () => {
  it('删掉第一行的片段：它后面第一行的片段往前补上它的长度，别的行不动', () => {
    expect([...rippleStarts(film, new Set(['a']))]).toEqual([
      ['b', 1_000],
      ['c', 4_000],
    ])
  })

  it('一次删几个：每个片段挪的是它前面被删掉的总长', () => {
    expect([...rippleStarts(film, new Set(['a', 'b']))]).toEqual([['c', 2_000]])
  })

  it('删的不是第一行的片段：谁都不动', () => {
    expect(rippleStarts(film, new Set(['d'])).size).toBe(0)
  })

  it('第一行是最上面那一行，行号不一定是 0', () => {
    const lowered = film.map((clip) => ({ ...clip, track: clip.track + 3 }))
    expect([...rippleStarts(lowered, new Set(['a']))]).toEqual([
      ['b', 1_000],
      ['c', 4_000],
    ])
    expect(rippleStarts(lowered, new Set(['d'])).size).toBe(0)
  })

  it('主轨是画面区最上面那一行：组件或块的片段在那一行就跟着补；音频片段行号再小也不算', () => {
    const title = host({ id: 'k', start: 7_000, duration: 1_000, track: 2 })
    const raised = [...film.map((clip) => ({ ...clip, track: clip.track + 2 })), title]
    const music = audio({ id: 'm', start: 3_000, duration: 1_000, track: 0 })
    expect([...rippleStarts([...raised, music], new Set(['a']))]).toEqual([
      ['b', 1_000],
      ['c', 4_000],
      ['k', 5_000],
    ])
    expect(rippleStarts([...raised, music], new Set(['m'])).size).toBe(0)
  })
})

describe('切开', () => {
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

  it('2 倍速的视频片段（1–7 秒）在 3 秒处切：前半段时长 2、入点不变，后半段从 3 秒起、时长 4、入点 4 秒', () => {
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
  })

  it('元素、模板片段的入点是从组件自己的第几毫秒开始播；音频片段按入点接着算；切点取整到毫秒', () => {
    const title = host({ id: 't', start: 1_000, duration: 3_000, playbackStart: 500 })
    expect(splitAt(title, 2_500.4, [title], NO_LINKS)).toEqual({
      cuts: [
        {
          id: 't',
          first: { start: 1_000, duration: 1_500, mediaStart: 500 },
          second: { start: 2_500, duration: 1_500, mediaStart: 2_000 },
        },
      ],
    })
    const music = audio({ id: 'm', start: 0, duration: 4_000, mediaStart: 10_000 })
    expect(splitAt(music, 1_000, [music], NO_LINKS)).toMatchObject({
      cuts: [{ second: { start: 1_000, duration: 3_000, mediaStart: 11_000 } }],
    })
  })

  it('切点离两端不到最短片段长度（0.1 秒）、或者不在片段里：不切，说明是哪种', () => {
    const clip = video({ id: 'v', start: 1_000, duration: 2_000 })
    expect(splitAt(clip, 1_099, [clip], NO_LINKS)).toEqual({ refusal: 'edge' })
    expect(splitAt(clip, 2_901, [clip], NO_LINKS)).toEqual({ refusal: 'edge' })
    expect(splitAt(clip, 1_000, [clip], NO_LINKS)).toEqual({ refusal: 'outside' })
    expect(splitAt(clip, 3_500, [clip], NO_LINKS)).toEqual({ refusal: 'outside' })
    expect(splitAt(clip, 1_100, [clip], NO_LINKS)).toHaveProperty('cuts')
    expect(splitAt(clip, 2_900, [clip], NO_LINKS)).toHaveProperty('cuts')
    expect(SPLIT_REFUSAL_TEXT.edge).toContain('0.1')
  })

  it('切出来的两半都不短于最短片段长度：之后裁开头时能到的范围不颠倒', () => {
    const before = video({ id: 'a', start: 0, duration: 2_000 })
    const clip = video({ id: 'b', start: 2_000, duration: 2_000 })
    const [cut] = razorSplit(clip, 2_001, [before, clip], NO_LINKS)
    if (cut === undefined) throw new Error('没有切开')
    const head = { ...clip, ...cut.first }
    const tail = video({ id: 'c', ...cut.second })
    const clips = [before, head, tail]
    for (const half of [head, tail]) {
      expect(half.duration).toBeGreaterThanOrEqual(MIN_CLIP_MS)
      const bounds = trimBounds(half, 'start', clips, 6_000)
      expect(bounds.min).toBeLessThanOrEqual(bounds.max)
    }
  })

  it('「其他」片段和字幕不切；按着 Shift 用剃刀点时也跳过字幕', () => {
    const line = caption({ start: 0, duration: 2_000 })
    const shot = video({ id: 'v', start: 0, duration: 2_000 })
    for (const clip of [handwritten, line]) {
      expect(splitAt(clip, 1_000, [clip], NO_LINKS)).toEqual({ refusal: 'kind' })
      expect(razorSplit(clip, 1_000, [clip], NO_LINKS)).toEqual([])
    }
    expect(splitAllAt(1_000, [shot, line], NO_LINKS).map((cut) => cut.id)).toEqual(['v'])
  })

  it('链接的一对在同一处一起切；链接的片段离端点太近时整个不切', () => {
    const picture = video({ id: 'v', start: 0, duration: 4_000, mediaStart: 1_000 })
    const sound = audio({ id: 'a', start: 500, duration: 3_500, mediaStart: 1_500 })
    const clips = [picture, sound]
    const links: Links = new Map([
      ['v', 'lk-1'],
      ['a', 'lk-1'],
    ])
    expect(splitAt(picture, 2_000, clips, links)).toEqual({
      cuts: [
        {
          id: 'v',
          first: { start: 0, duration: 2_000, mediaStart: 1_000 },
          second: { start: 2_000, duration: 2_000, mediaStart: 3_000 },
        },
        {
          id: 'a',
          first: { start: 500, duration: 1_500, mediaStart: 1_500 },
          second: { start: 2_000, duration: 2_000, mediaStart: 3_000 },
        },
      ],
    })
    expect(splitAt(picture, 510, clips, links)).toEqual({ refusal: 'partner' })
    expect(razorSplit(picture, 510, clips, links)).toEqual([])
  })

  it('在播放头处切：没选中、选中了多个都不切；只有一个时照 splitAt', () => {
    const one = video({ id: 'a', start: 0, duration: 2_000 })
    const two = video({ id: 'b', start: 2_000, duration: 2_000 })
    expect(playheadSplit([], 1_000, [one, two], NO_LINKS)).toEqual({ refusal: 'none' })
    expect(playheadSplit([one, two], 1_000, [one, two], NO_LINKS)).toEqual({ refusal: 'many' })
    expect(playheadSplit([two], 1_000, [one, two], NO_LINKS)).toEqual({ refusal: 'outside' })
    expect(playheadSplit([one], 1_000, [one, two], NO_LINKS)).toEqual(
      splitAt(one, 1_000, [one, two], NO_LINKS),
    )
  })

  it('剃刀点得太靠边：夹进离两端 0.1 秒处切；片段短得夹不进时不切', () => {
    const clip = video({ id: 'v', start: 1_000, duration: 2_000 })
    expect(razorSplit(clip, 1_005, [clip], NO_LINKS)).toMatchObject([
      { first: { duration: 100 }, second: { start: 1_100 } },
    ])
    expect(razorSplit(clip, 2_999, [clip], NO_LINKS)).toMatchObject([
      { first: { duration: 1_900 }, second: { start: 2_900, duration: 100 } },
    ])
    const tiny = video({ id: 't', start: 0, duration: 150 })
    expect(razorSplit(tiny, 75, [tiny], NO_LINKS)).toEqual([])
  })

  it('按着 Shift 点：在那个时间切开所有能切的片段，链接的片段只切一次，切不了的跳过', () => {
    const picture = video({ id: 'v', start: 0, duration: 4_000 })
    const sound = audio({ id: 'a', start: 0, duration: 4_000 })
    const title = host({ id: 't', start: 1_990, duration: 1_000, track: 1 })
    const later = video({ id: 'l', start: 4_000, duration: 1_000 })
    const clips = [picture, sound, title, later, handwritten]
    const links: Links = new Map([
      ['v', 'lk-1'],
      ['a', 'lk-1'],
    ])
    expect(splitAllAt(2_000, clips, links).map((cut) => cut.id)).toEqual(['v', 'a'])
    expect(splitAllAt(2_100, clips, links).map((cut) => cut.id)).toEqual(['v', 'a', 't'])
  })
})

describe('联动', () => {
  // 视频 2–4 秒、入点 1 秒；分离出来的原声同样的起止、入点，和它联动着；原声那一行 5 秒处有一条配乐
  const shot = video({ id: 'v', start: 2_000, duration: 2_000, mediaStart: 1_000, link: 'lk-1' })
  const voice = audio({ id: 'a', start: 2_000, duration: 2_000, mediaStart: 1_000, link: 'lk-1' })
  const music = audio({ id: 'm', start: 5_000, duration: 2_000 })
  const pair = [shot, voice, music]
  const ONE = new Set(['v'])
  const plenty = () => 10_000

  it('挪动时联动的伙伴一起挪；联动关着时只有自己', () => {
    expect(linkedGroup(ONE, pair, 'move')).toEqual(new Set(['v', 'a']))
    const unlinked = [shot, { ...voice, link: null }, music]
    expect(linkedGroup(ONE, unlinked, 'move')).toEqual(ONE)
    expect(linkedPartners(['a'], pair)).toEqual(['v'])
    expect(linkedPartners(['a', 'v'], pair)).toEqual([])
    expect(linkedPartners(['m'], pair)).toEqual([])
  })

  it('一起挪：伙伴在自己那一行放不下时整对停住（和多选一起挪一样）', () => {
    const group = linkedGroup(ONE, pair, 'move')
    // 想往后挪 2 秒：原声会压到 5 秒处的配乐，整对停在原声贴着配乐的地方
    expect(shifted(pair, shot, [...group], 2_000, 0).delta).toBe(1_000)
    // 往前挪到 0 秒以前：整对停在 0
    expect(shifted(pair, shot, [...group], -5_000, 0).delta).toBe(-2_000)
  })

  it('裁一端：这一端原来对齐的伙伴跟着裁，没对齐的不跟', () => {
    const longer = { ...voice, duration: 2_500 }
    expect(linkedGroup(ONE, [shot, longer], 'end')).toEqual(ONE)
    expect(linkedGroup(ONE, [shot, longer], 'start')).toEqual(new Set(['v', 'a']))
    const later = { ...voice, start: 2_300, duration: 1_700, mediaStart: 1_300 }
    expect(linkedGroup(ONE, [shot, later], 'start')).toEqual(ONE)
    expect(linkedGroup(ONE, [shot, later], 'end')).toEqual(new Set(['v', 'a']))
  })

  it('一起裁开头：伙伴的入点跟着变，裁完口型不乱', () => {
    const members = pair.filter((clip) => linkedGroup(ONE, pair, 'start').has(clip.id))
    const timings = groupTrimmed(members, 'start', 500, pair, plenty)
    expect(timings).toEqual(
      new Map([
        ['v', { start: 2_500, duration: 1_500, mediaStart: 1_500 }],
        ['a', { start: 2_500, duration: 1_500, mediaStart: 1_500 }],
      ]),
    )
  })

  it('合拢空档、波纹补位：伙伴挪同样的时间差，自己也在表里时按自己的，不早于 0', () => {
    expect(withLinkedStarts(new Map([['v', 1_000]]), pair)).toEqual(
      new Map([
        ['v', 1_000],
        ['a', 1_000],
      ]),
    )
    expect(
      withLinkedStarts(
        new Map([
          ['v', 1_000],
          ['a', 1_500],
        ]),
        pair,
      ),
    ).toEqual(
      new Map([
        ['v', 1_000],
        ['a', 1_500],
      ]),
    )
    const earlier = [shot, { ...voice, start: 500, mediaStart: 0 }]
    expect(withLinkedStarts(new Map([['v', 0]]), earlier).get('a')).toBe(0)
  })

  it('「原片截取」上只拖出点：结尾对齐的伙伴一起裁', () => {
    const end = { start: 2_000, duration: 1_500, mediaStart: 1_000 }
    expect(sourceTrimmed(shot, end, pair, plenty)).toEqual(
      new Map([
        ['v', end],
        ['a', end],
      ]),
    )
  })

  it('「原片截取」上改入点、换一截素材：计时完全一样的伙伴做同样的改动，不一样的只改自己', () => {
    const inPoint = { start: 2_000, duration: 1_800, mediaStart: 1_200 }
    const both = new Map([
      ['v', inPoint],
      ['a', inPoint],
    ])
    expect(sourceTrimmed(shot, inPoint, pair, plenty)).toEqual(both)
    const body = { start: 2_000, duration: 2_000, mediaStart: 3_000 }
    expect(sourceTrimmed(voice, body, pair, plenty)).toEqual(
      new Map([
        ['a', body],
        ['v', body],
      ]),
    )
    // 开始、时长、入点、速度有一样不同：只改自己
    for (const differs of [
      { start: 2_100, mediaStart: 1_100, duration: 1_900 },
      { duration: 1_500 },
      { mediaStart: 900 },
      { playbackRate: 1.5 },
    ]) {
      const film = [shot, { ...voice, ...differs }, music]
      expect(sourceTrimmed(shot, inPoint, film, plenty)).toEqual(new Map([['v', inPoint]]))
    }
    // 联动关着：只改自己
    const unlinked = [shot, { ...voice, link: null }, music]
    expect(sourceTrimmed(shot, inPoint, unlinked, plenty)).toEqual(new Map([['v', inPoint]]))
  })

  it('改入点让两段都往后延时，按挡得最紧的那一行收住，出点不动', () => {
    // 原声那一行 4.5 秒处有片段；视频想从入点 0 起放到 5 秒
    const blocked = [shot, voice, { ...music, start: 4_500 }]
    const longer = { start: 2_000, duration: 3_000, mediaStart: 0 }
    const capped = { start: 2_000, duration: 2_500, mediaStart: 500 }
    expect(sourceTrimmed(shot, longer, blocked, plenty)).toEqual(
      new Map([
        ['v', capped],
        ['a', capped],
      ]),
    )
  })
})
