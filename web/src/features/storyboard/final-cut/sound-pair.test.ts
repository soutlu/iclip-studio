import { describe, expect, it } from 'vitest'
import { audio, video } from '@/testing/final-cut'
import {
  detachBlocked,
  detachedVideoChanges,
  mergeBlocked,
  mergedVideoChanges,
  offsetText,
  resyncPlan,
  soundActionFor,
  soundBadgeOf,
  soundPairOf,
  type SoundPair,
} from './sound-pair'

const shot = video({
  id: 'v',
  start: 2_000,
  duration: 2_000,
  mediaStart: 1_000,
  muted: true,
  link: 'lk-1',
  syncOrigin: 'lk-1',
})
const voice = audio({
  id: 'a',
  label: 'A · 镜头 1 · 原声',
  src: shot.src,
  start: 2_000,
  duration: 2_000,
  mediaStart: 1_000,
  link: 'lk-1',
  syncOrigin: 'lk-1',
})
const music = audio({ id: 'm', start: 0, duration: 8_000, track: 1 })

const pairOf = (clips: Parameters<typeof soundPairOf>[1], id = 'a'): SoundPair => {
  const clip = clips.find((each) => each.id === id)
  const pair = clip === undefined ? undefined : soundPairOf(clip, clips)
  if (pair === undefined) throw new Error('不成对')
  return pair
}

describe('音画配对、偏移与时间线徽标', () => {
  it('识别同步/错开/倍速/切分重叠最多的原声对，并格式化偏移与徽标', () => {
    const film = [shot, voice, music]
    expect(soundPairOf(shot, film)).toEqual({
      video: shot,
      audio: voice,
      linked: true,
      offsetMs: 0,
    })
    expect(soundPairOf(voice, film)).toEqual(soundPairOf(shot, film))
    expect(
      pairOf([shot, { ...voice, start: 2_500, duration: 1_500, mediaStart: 1_500 }]).offsetMs,
    ).toBe(0)

    const late = { ...voice, start: 2_400, link: null }
    expect(pairOf([shot, late])).toMatchObject({ linked: false, offsetMs: 400 })
    expect(pairOf([shot, { ...voice, start: 1_750 }]).offsetMs).toBe(-250)
    expect(pairOf([shot, { ...voice, playbackRate: 2 }]).offsetMs).toBeNull()
    expect(
      pairOf([
        { ...shot, playbackRate: 2 },
        { ...voice, playbackRate: 2, mediaStart: 2_000 },
      ]).offsetMs,
    ).toBe(-500)

    expect(soundPairOf(music, film)).toBeUndefined()
    expect(soundPairOf(video(), [video(), music])).toBeUndefined()
    expect(soundPairOf(voice, [voice, music])).toBeUndefined()

    const head = { ...voice, id: 'a1', duration: 500 }
    const tail = { ...voice, id: 'a2', start: 2_500, duration: 1_500, mediaStart: 1_500 }
    expect(soundPairOf(shot, [shot, head, tail])?.audio.id).toBe('a2')

    expect(offsetText(400)).toBe('+0.40s')
    expect(offsetText(-1_250, ' 秒')).toBe('-1.25 秒')
    expect(offsetText(3)).toBe('+0.003s')

    expect(soundBadgeOf(voice, [shot, voice])?.tone).toBe('linked')
    expect(soundBadgeOf({ ...voice, start: 2_400 }, [shot, { ...voice, start: 2_400 }])).toEqual({
      text: expect.stringContaining('+0.40s'),
      tone: 'offset',
    })
    expect(
      soundBadgeOf({ ...voice, start: 2_400, hidden: true }, [shot, { ...voice, hidden: true }])
        ?.tone,
    ).toBe('muted')
    expect(
      soundBadgeOf({ ...voice, link: null }, [
        { ...shot, link: null },
        { ...voice, link: null },
      ]),
    ).toBeUndefined()
    expect(soundBadgeOf(music, film)).toBeUndefined()
    expect(soundBadgeOf(shot, film)).toBeUndefined()
  })
})

describe('分离音频、合并回视频与对齐口型', () => {
  it('分离与合并的前置校验、属性变更与操作分发', () => {
    expect(detachBlocked(video(), false)).toBeUndefined()
    expect(detachBlocked(video(), true)).toBeTruthy()
    expect(detachBlocked(video({ muted: true }), false)).toBeTruthy()

    expect(detachedVideoChanges('lk-3')).toEqual({
      muted: 'true',
      'data-has-audio': null,
      'data-volume': null,
      'data-fade-in': null,
      'data-fade-out': null,
      'data-link': 'lk-3',
      'data-sync-origin': 'lk-3',
    })

    const film = [shot, voice, music, video({ id: 'w' })]
    const silent = () => false
    expect(soundActionFor([video({ id: 'w' })], film, silent)).toMatchObject({
      kind: 'detach',
      blocked: undefined,
    })
    expect(soundActionFor([shot], film, silent)).toMatchObject({ kind: 'merge' })
    expect(soundActionFor([voice], film, silent)).toMatchObject({ kind: 'merge' })
    expect(soundActionFor([music], film, silent)).toMatchObject({
      kind: 'none',
      blocked: expect.any(String),
    })
    expect(soundActionFor([], film, silent).blocked).toBeTruthy()
    expect(soundActionFor([shot, voice], film, silent).blocked).toBeTruthy()
    expect(soundActionFor([video({ id: 'w' })], film, () => true).blocked).toBeTruthy()

    expect(mergeBlocked(pairOf([shot, voice]))).toBeUndefined()
    for (const blocked of [
      pairOf([shot, { ...voice, start: 2_400 }]),
      pairOf([shot, { ...voice, playbackRate: 1.5 }]),
      pairOf([shot, { ...voice, hidden: true }]),
      pairOf([{ ...shot, hidden: true }, voice]),
      pairOf([{ ...shot, muted: false }, voice]),
    ]) {
      expect(mergeBlocked(blocked)).toBeTruthy()
    }

    expect(
      mergedVideoChanges({ 'data-volume': '0.5', 'data-fade-in': '0.3', src: 'x', loop: '' }),
    ).toEqual({
      'data-volume': '0.5',
      'data-fade-in': '0.3',
      'data-fade-out': null,
      muted: null,
      'data-has-audio': 'true',
      'data-link': null,
      'data-sync-origin': null,
    })
  })

  it('对齐口型：直接对齐、考虑入点差、遇阻挪空位，早于 0 秒或倍速不同则拒绝', () => {
    const late = { ...voice, start: 2_400, link: null }
    expect(resyncPlan(pairOf([shot, late, music]), [shot, late, music])).toEqual({
      start: 2_000,
      displaced: false,
    })
    const trimmedLate = { ...voice, start: 3_100, duration: 1_000, mediaStart: 1_500 }
    expect(resyncPlan(pairOf([shot, trimmedLate]), [shot, trimmedLate])).toEqual({
      start: 2_500,
      displaced: false,
    })

    const blockedFilm = [
      shot,
      { ...voice, start: 5_000 },
      audio({ id: 'b', start: 1_000, duration: 2_000 }),
    ]
    expect(resyncPlan(pairOf(blockedFilm), blockedFilm)).toEqual({ start: 3_000, displaced: true })

    const early = { ...shot, start: 500 }
    const fromZero = { ...voice, start: 3_000, mediaStart: 0 }
    expect(resyncPlan(pairOf([early, fromZero]), [early, fromZero])).toEqual({
      refusal: expect.any(String),
    })
    const faster = { ...voice, playbackRate: 2 }
    expect(resyncPlan(pairOf([shot, faster]), [shot, faster])).toEqual({
      refusal: expect.any(String),
    })
  })
})
