import {
  parseAutomation,
  sampleAutomationLane,
  serializeAutomation,
  type HfAutomationLane,
} from '@hyperframes/core/audio-automation'
import { parseAudioFxChain, serializeAudioFxChain } from '@hyperframes/core/audio-fx'
import { describe, expect, it } from 'vitest'
import { audio, video } from '@/testing/final-cut'
import {
  curvesFollowing,
  followAutomation,
  laneFollows,
  splitAutomation,
  voicesShift,
  type ClipPlacement,
} from './clip-automation'
import type { FilmClip } from './composition/film'

const text = (lanes: HfAutomationLane[]) => serializeAutomation({ version: 1, lanes })
const lanesOf = (written: string | undefined) => parseAutomation(written ?? '').lanes
const fxChain = serializeAudioFxChain({
  version: 1,
  nodes: [
    { type: 'gain', id: 'n1', enabled: true, fromCarve: true, params: { gain: 0 } },
    { type: 'gain', id: 'n2', enabled: true, fromLeveller: true, params: { gain: 0 } },
  ],
})

const DUCK: HfAutomationLane = {
  target: 'fx.n1.gain',
  points: [
    { t: 0, v: 0 },
    { t: 1, v: -6 },
    { t: 3, v: -6 },
    { t: 4, v: 0 },
  ],
}
const VOLUME: HfAutomationLane = {
  target: 'volume',
  points: [
    { t: 0, v: 1 },
    { t: 1, v: 0.25 },
    { t: 3, v: 0.25 },
    { t: 4, v: 1 },
  ],
}

describe('自动化曲线拆分与归属', () => {
  it('splitAutomation 在切点插值接续，重采弯曲曲线，处理音量曲线与无效输入', () => {
    const mid = splitAutomation(text([DUCK]), fxChain, 2.5)
    expect(lanesOf(mid?.first)[0]?.points).toEqual([
      { t: 0, v: 0 },
      { t: 1, v: -6 },
      { t: 2.5, v: -6 },
    ])
    expect(lanesOf(mid?.second)[0]?.points).toEqual([
      { t: 0, v: -6 },
      { t: 0.5, v: -6 },
      { t: 1.5, v: 0 },
    ])

    const slope = splitAutomation(text([DUCK]), fxChain, 0.5)
    const [firstSlope] = lanesOf(slope?.first)
    const [secondSlope] = lanesOf(slope?.second)
    expect(firstSlope?.points.at(-1)).toEqual({ t: 0.5, v: -3 })
    expect(secondSlope?.points[0]).toEqual({ t: 0, v: -3 })
    for (const t of [0.25, 1, 2.75, 3.5])
      expect(sampleAutomationLane(secondSlope ?? DUCK, t)).toBeCloseTo(
        sampleAutomationLane(DUCK, 0.5 + t),
        6,
      )

    const bent: HfAutomationLane = {
      target: 'volume',
      points: [
        { t: 0, v: 1, curve: 0.6 },
        { t: 2, v: 0.2 },
      ],
    }
    const curved = splitAutomation(text([DUCK, bent]), fxChain, 1.2)
    const [, firstBent] = lanesOf(curved?.first)
    const [, secondBent] = lanesOf(curved?.second)
    expect(lanesOf(curved?.first).map((lane) => lane.target)).toEqual(['fx.n1.gain', 'volume'])
    for (const t of [0.3, 0.9])
      expect(sampleAutomationLane(firstBent ?? bent, t)).toBeCloseTo(
        sampleAutomationLane(bent, t),
        2,
      )
    for (const t of [0.2, 0.6])
      expect(sampleAutomationLane(secondBent ?? bent, t)).toBeCloseTo(
        sampleAutomationLane(bent, 1.2 + t),
        2,
      )

    const volSplit = splitAutomation(text([VOLUME]), undefined, 3.5)
    expect(lanesOf(volSplit?.first)[0]?.points.at(-1)).toEqual({ t: 3.5, v: 0.625 })
    expect(lanesOf(volSplit?.second)[0]?.points).toEqual([
      { t: 0, v: 0.625 },
      { t: 0.5, v: 1 },
    ])

    expect(splitAutomation(undefined, fxChain, 1)).toBeNull()
    expect(splitAutomation('{oops', fxChain, 1)).toBeNull()
  })

  it('laneFollows：压低跟时间线、音量/平稳音量/效果跟内容、速度曲线不换算', () => {
    const fx = parseAudioFxChain(fxChain)
    expect(laneFollows('fx.n1.gain', fx)).toBe('timeline')
    expect(laneFollows('volume', fx)).toBe('content')
    expect(laneFollows('fx.n2.gain', fx)).toBe('content')
    expect(laneFollows('fx.n9.frequency', fx)).toBe('content')
    expect(laneFollows('preset.voice-clean', fx)).toBe('content')
    expect(laneFollows('rate', fx)).toBeNull()
  })
})

describe('片段编辑后曲线跟随与人声压低联动', () => {
  const placed: ClipPlacement = { start: 10, inPoint: 5, rate: 1 }
  const both = text([VOLUME, DUCK])
  const followed = (after: Partial<ClipPlacement>, lanes = both) => {
    const written = followAutomation(lanes, fxChain, placed, { ...placed, ...after }, 0)
    return written === null ? null : lanesOf(written).map((lane) => lane.points)
  }

  it('挪动、左裁、改入点、变速与右裁/无效输入按各自跟随策略换算', () => {
    expect(followed({ start: 12 })).toEqual([
      VOLUME.points,
      [
        { t: 0, v: -6 },
        { t: 1, v: -6 },
        { t: 2, v: 0 },
      ],
    ])
    expect(followed({ start: 9 })?.[1]?.[0]).toEqual({ t: 1, v: 0 })
    expect(followed({ start: 11, inPoint: 6 })).toEqual([
      [
        { t: 0, v: 0.25 },
        { t: 2, v: 0.25 },
        { t: 3, v: 1 },
      ],
      [
        { t: 0, v: -6 },
        { t: 2, v: -6 },
        { t: 3, v: 0 },
      ],
    ])
    expect(followed({ inPoint: 5.5 })).toEqual([
      [
        { t: 0, v: 0.625 },
        { t: 0.5, v: 0.25 },
        { t: 2.5, v: 0.25 },
        { t: 3.5, v: 1 },
      ],
      DUCK.points,
    ])
    expect(followed({ rate: 2 })).toEqual([
      [
        { t: 0, v: 1 },
        { t: 0.5, v: 0.25 },
        { t: 1.5, v: 0.25 },
        { t: 2, v: 1 },
      ],
      DUCK.points,
    ])
    expect(followed({ rate: 0.5 })?.[0]).toEqual([
      { t: 0, v: 1 },
      { t: 2, v: 0.25 },
      { t: 6, v: 0.25 },
      { t: 8, v: 1 },
    ])
    expect(followed({})).toBeNull()
    expect(followed({ start: 12 }, text([VOLUME]))).toBeNull()
    expect(followAutomation(undefined, fxChain, placed, { ...placed, start: 12 }, 0)).toBeNull()
    expect(followAutomation('{oops', fxChain, placed, { ...placed, start: 12 }, 0)).toBeNull()
  })

  it('变速片段、弯曲曲线零点切开与速度曲线保留原样', () => {
    const fast = { ...placed, rate: 2 }
    const trimmed = followAutomation(both, fxChain, fast, { ...fast, start: 11, inPoint: 7 }, 0)
    expect(lanesOf(trimmed ?? '').map((lane) => lane.points[1])).toEqual([
      { t: 2, v: 0.25 },
      { t: 2, v: -6 },
    ])
    const slipped = followAutomation(text([VOLUME]), fxChain, fast, { ...fast, inPoint: 6 }, 0)
    expect(lanesOf(slipped ?? '')[0]?.points[0]).toEqual({ t: 0, v: 0.625 })

    const bent: HfAutomationLane = {
      target: 'volume',
      points: [
        { t: 0, v: 1, curve: 0.6 },
        { t: 2, v: 0.2 },
        { t: 4, v: 0.2 },
      ],
    }
    const [resampled] = lanesOf(
      followAutomation(
        text([bent]),
        fxChain,
        placed,
        { ...placed, start: 11.2, inPoint: 6.2 },
        0,
      ) ?? '',
    )
    expect(resampled?.points[0]?.t).toBe(0)
    for (const t of [0, 0.5, 1.5, 2.5])
      expect(sampleAutomationLane(resampled ?? bent, t)).toBeCloseTo(
        sampleAutomationLane(bent, 1.2 + t),
        2,
      )

    const rateLane: HfAutomationLane = {
      target: 'rate',
      points: [
        { t: 0, v: 1 },
        { t: 4, v: 2 },
      ],
    }
    const kept = followAutomation(
      text([rateLane, VOLUME]),
      fxChain,
      placed,
      { ...placed, start: 11, inPoint: 6 },
      0,
    )
    expect(lanesOf(kept ?? '')[0]).toEqual(rateLane)
  })

  it('curvesFollowing 与 voicesShift：单挪配乐/整体挪人声平移压低，同挪或异步挪人声不动', () => {
    const music = audio({
      duration: 4_000,
      fxCarve: JSON.stringify({ enabled: true, sources: ['voice'], strength: 0.25 }),
      fxChain,
      automation: text([DUCK]),
    })
    const shot = video({ duration: 2_000, audioGroup: 'voice' })
    const talk = audio({
      id: 'talk',
      src: 'https://media.test/audio/talk.mp3',
      start: 2_000,
      duration: 1_000,
      audioGroup: 'voice',
    })
    const before = [music, shot, talk]
    const duckAfter = (after: FilmClip[]) => {
      const written = curvesFollowing(before, after).get('music-1')
      return written === undefined ? undefined : lanesOf(written)[0]?.points
    }
    const later = <T extends FilmClip>(clip: T, ms: number): T => ({
      ...clip,
      start: clip.start + ms,
    })

    expect(duckAfter([later(music, 1_000), shot, talk])).toEqual([
      { t: 0, v: -6 },
      { t: 2, v: -6 },
      { t: 3, v: 0 },
    ])
    expect(duckAfter([later(music, 1_000), later(shot, 1_000), later(talk, 1_000)])).toBeUndefined()
    expect(duckAfter([music, later(shot, 500), later(talk, 500)])).toEqual([
      { t: 0.5, v: 0 },
      { t: 1.5, v: -6 },
      { t: 3.5, v: -6 },
      { t: 4.5, v: 0 },
    ])
    expect(duckAfter([music, later(shot, 500), later(talk, 300)])).toBeUndefined()
    expect(voicesShift([shot, talk], [later(shot, 500), later(talk, 300)])).toBe(0)
    expect(voicesShift([shot], [{ ...later(shot, 500), duration: 1_500 }])).toBe(0)
    expect(voicesShift([shot, talk], [later(shot, 500)])).toBe(0)
  })
})
