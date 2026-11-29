import { describe, expect, it } from 'vitest'
import { audio, caption, fixtureCatalog, host, video } from '@/testing/final-cut'
import { audioPlayheadSpot } from './audio'
import type { CatalogItem } from './composition/catalog'
import { isDubClip, type FilmClip } from './composition/film'
import { itemDurationMs, playheadSpot } from './items'
import {
  dubRowFor,
  landingOn,
  musicRowTarget,
  namedRows,
  originalRowFor,
  rowHidden,
  rowOpening,
  rowOpeningAmong,
  rowsOf,
  targetIn,
  topTrack,
  type Aim,
  type Row,
  type Zone,
} from './placement'

const first = video({ id: 'a', start: 0, duration: 2_000 })
const later = video({ id: 'b', start: 5_000, duration: 1_000 })
const below = video({ id: 'c', start: 1_000, duration: 1_000, track: 1 })
const clips = [first, later, below]

const title = host({ id: 't', start: 500, duration: 1_000, track: 0 })
const shot = video({ id: 'p', start: 0, duration: 3_000, track: 1 })
const music = audio({ id: 'm', start: 0, duration: 4_000, track: 0 })
const voice = audio({ id: 'v', start: 1_000, duration: 1_000, track: 1 })
const mixed = [voice, shot, music, title]

const dubbed = (id: string, locale: string, track: number, start: number) =>
  audio({
    id,
    start,
    duration: 1_000,
    track,
    dub: { locale, caption: id, trimmed: false, text: null, voice: null, speed: 1 },
  })
const spoken = (id: string, track: number, start = 0) =>
  audio({ id, start, duration: 1_000, track, link: id, syncOrigin: id })

const layout = (film: readonly FilmClip[]) =>
  rowsOf(film).map((row) => [row.zone, row.track, row.clips.map((clip) => clip.id)])
const names = (rows: readonly Row[]) => namedRows(rows).map((row) => row.name)

describe('时间线上的行与行名', () => {
  it('按分区与行号分组排序，主轨与隐藏只看所在分区', () => {
    expect(layout([later, below, first])).toEqual([
      ['visual', 0, ['a', 'b']],
      ['visual', 1, ['c']],
    ])
    expect(layout(mixed)).toEqual([
      ['visual', 0, ['t']],
      ['visual', 1, ['p']],
      ['audio', 0, ['m']],
      ['audio', 1, ['v']],
    ])
    expect(topTrack([shot, audio({ id: 'm', track: 0 })])).toBe(1)
    expect(topTrack(mixed)).toBe(0)
    expect(topTrack([music])).toBe(0)

    const muted = [{ ...music, hidden: true }, video({ id: 'q', track: 0 })]
    expect(rowHidden(muted, { zone: 'audio', track: 0 })).toBe(true)
    expect(rowHidden(muted, { zone: 'visual', track: 0 })).toBe(false)
    expect(rowHidden(muted, { zone: 'audio', track: 1 })).toBe(false)
  })

  it('行名、种类与编号：同种单行不编号，纯配音/纯原声独立命名，混排归配乐', () => {
    expect(names(rowsOf([first, music]))).toEqual(['画面 1', '配乐'])
    expect(names(rowsOf(mixed))).toEqual(['画面 1', '画面 2', '配乐 1', '配乐 2'])
    expect(names(rowsOf([music]))).toEqual(['配乐'])
    expect(names([{ zone: 'visual', track: 0, clips: [] }])).toEqual(['画面 1'])
    expect(names([])).toEqual([])

    const heads = (rows: readonly Row[]) =>
      namedRows(rows).map(({ kind, ordinal }) => ({ kind, ordinal }))
    expect(heads(rowsOf([first, music]))).toEqual([
      { kind: 'visual', ordinal: null },
      { kind: 'music', ordinal: null },
    ])
    expect(heads(rowsOf(mixed))).toEqual([
      { kind: 'visual', ordinal: 1 },
      { kind: 'visual', ordinal: 2 },
      { kind: 'music', ordinal: 1 },
      { kind: 'music', ordinal: 2 },
    ])

    expect(
      names(rowsOf([first, dubbed('en-1', 'en', 0, 0), spoken('v1', 1), { ...music, track: 2 }])),
    ).toEqual(['画面 1', '配音', '原声', '配乐'])
    expect(
      names(
        rowsOf([
          first,
          spoken('v1', 0),
          spoken('v2', 1),
          { ...music, track: 2 },
          { ...voice, track: 3 },
        ]),
      ),
    ).toEqual(['画面 1', '原声 1', '原声 2', '配乐 1', '配乐 2'])
    expect(names(rowsOf([first, spoken('v1', 0), { ...voice, track: 0, start: 3_000 }]))).toEqual([
      '画面 1',
      '配乐',
    ])
    expect(names(rowsOf([first, spoken('v1', 0), dubbed('en-1', 'en', 0, 3_000)]))).toEqual([
      '画面 1',
      '配乐',
    ])
    expect(namedRows(rowsOf([first]))[0]).toEqual({
      zone: 'visual',
      track: 0,
      clips: [first],
      name: '画面 1',
      kind: 'visual',
      ordinal: null,
    })
  })

  it('原声行、配音行与配乐拖放目标：各有专用行，隐藏配音行同步顺延不撞号', () => {
    const span = (start: number, duration: number) => ({ start, duration })
    const withSpoken = [
      first,
      spoken('v1', 0, 0),
      spoken('v2', 1, 2_000),
      { ...music, track: 2, start: 3_000 },
    ]
    expect(originalRowFor(withSpoken, span(500, 1_000))).toEqual({ track: 1, renumber: new Map() })
    expect(originalRowFor(withSpoken, span(2_000, 1_000))).toEqual({
      track: 0,
      renumber: new Map(),
    })
    expect(originalRowFor(withSpoken, span(500, 2_000))).toEqual({
      track: 0,
      renumber: new Map([
        ['v1', 1],
        ['v2', 2],
        ['m', 3],
      ]),
    })
    expect(originalRowFor([first, music], span(5_000, 1_000))).toEqual({
      track: 0,
      renumber: new Map([['m', 1]]),
    })
    expect(originalRowFor([first], span(0, 1_000))).toEqual({ track: 0, renumber: new Map() })
    expect(
      originalRowFor(
        [first, dubbed('de-1', 'de', 0, 5_000), { ...music, track: 1 }],
        span(0, 1_000),
      ),
    ).toEqual({ track: 1, renumber: new Map([['m', 2]]) })

    const english = (clip: FilmClip) => !isDubClip(clip) || clip.dub.locale === 'en'
    const source = (clip: FilmClip) => !isDubClip(clip)
    const withDubs = [
      first,
      dubbed('en-1', 'en', 0, 0),
      dubbed('de-1', 'de', 0, 2_000),
      { ...music, track: 1 },
    ]
    expect(dubRowFor(withDubs, [{ start: 2_000, duration: 1_000 }], english)).toEqual({
      track: 0,
      renumber: new Map(),
    })
    expect(dubRowFor(withDubs, [{ start: 500, duration: 1_000 }], english)).toEqual({
      track: 0,
      renumber: new Map([
        ['en-1', 1],
        ['de-1', 1],
        ['m', 2],
      ]),
    })
    expect(
      dubRowFor([first, spoken('v1', 0, 5_000)], [{ start: 0, duration: 1_000 }], english),
    ).toEqual({ track: 0, renumber: new Map([['v1', 1]]) })

    const hiddenDubFilm = [first, dubbed('en-1', 'en', 0, 0), { ...music, track: 1 }]
    expect(rowOpeningAmong([first, dubbed('en-1', 'en', 0, 0)], source, 'audio', 1)).toEqual({
      track: 1,
      renumber: new Map(),
    })
    expect(rowOpeningAmong(hiddenDubFilm, source, 'audio', 1)).toEqual({
      track: 1,
      renumber: new Map([['m', 2]]),
    })
    expect(rowOpeningAmong(hiddenDubFilm, english, 'audio', 1)).toEqual({
      track: 0,
      renumber: new Map([
        ['en-1', 1],
        ['m', 2],
      ]),
    })

    const rows = rowsOf([
      first,
      dubbed('en-1', 'en', 0, 0),
      spoken('v2', 1),
      { ...music, track: 2 },
    ])
    const belowVoice = { zone: 'audio', insertAt: 3 } as const
    for (const aim of [
      { zone: 'audio', track: 0 },
      { zone: 'audio', track: 1 },
      { zone: 'audio', insertAt: 1 },
      { zone: 'audio', insertAt: 2 },
    ] as const) {
      expect(musicRowTarget(rows, aim)).toEqual(belowVoice)
    }
    expect(musicRowTarget(rows, { zone: 'audio', track: 2 })).toEqual({ zone: 'audio', track: 2 })
    expect(musicRowTarget(rows, { zone: 'audio', insertAt: 4 })).toEqual({
      zone: 'audio',
      insertAt: 4,
    })
    expect(musicRowTarget(rows, { zone: 'visual', track: 0 })).toEqual({
      zone: 'visual',
      track: 0,
    })
    expect(musicRowTarget(rowsOf([first, music]), { zone: 'audio', insertAt: 1 })).toEqual({
      zone: 'audio',
      insertAt: 1,
    })
  })
})

describe('落点与分区限制', () => {
  it('同轨落点：空处直放、重叠挪到最近空位、空位不够接末尾，别轨别区不挡路', () => {
    expect(landingOn(clips, { zone: 'visual', track: 0 }, 2_500, 1_000)).toEqual({
      track: 0,
      start: 2_500,
    })
    expect(landingOn(clips, { zone: 'visual', track: 0 }, 1_800, 1_000).start).toBe(2_000)
    expect(landingOn(clips, { zone: 'visual', track: 0 }, 4_600, 1_000).start).toBe(4_000)
    expect(landingOn(clips, { zone: 'visual', track: 0 }, 2_500, 4_000).start).toBe(6_000)
    expect(landingOn(clips, { zone: 'visual', track: 1 }, 0, 1_000).start).toBe(0)
    expect(landingOn(mixed, { zone: 'visual', track: 0 }, 0, 400).start).toBe(0)
    expect(landingOn(mixed, { zone: 'audio', track: 0 }, 0, 400).start).toBe(4_000)
  })

  it('画面与声音互不越区，空区按边界新开第一行', () => {
    const rows = rowsOf(mixed)
    const cases: [Aim, Zone, ReturnType<typeof targetIn>][] = [
      [{ at: 1 }, 'visual', { zone: 'visual', track: 1 }],
      [{ at: 3 }, 'audio', { zone: 'audio', track: 1 }],
      [{ at: 2 }, 'visual', { zone: 'visual', track: 1 }],
      [{ at: 1 }, 'audio', { zone: 'audio', track: 0 }],
      [{ insertAt: 2 }, 'visual', { zone: 'visual', insertAt: 2 }],
      [{ insertAt: 2 }, 'audio', { zone: 'audio', insertAt: 2 }],
      [{ insertAt: 3 }, 'visual', { zone: 'visual', track: 1 }],
      [{ insertAt: 1 }, 'audio', { zone: 'audio', track: 0 }],
      [{ insertAt: 1 }, 'visual', { zone: 'visual', insertAt: 1 }],
      [{ insertAt: 3 }, 'audio', { zone: 'audio', insertAt: 3 }],
      [{ insertAt: 4 }, 'audio', { zone: 'audio', insertAt: 4 }],
      [{ insertAt: 4 }, 'visual', { zone: 'visual', insertAt: 2 }],
      [{ insertAt: 0 }, 'visual', { zone: 'visual', insertAt: 0 }],
      [{ insertAt: 0 }, 'audio', { zone: 'audio', insertAt: 2 }],
    ]
    for (const [aim, zone, expected] of cases) expect(targetIn(rows, aim, zone)).toEqual(expected)

    const audioOnly = rowsOf([music, voice])
    expect(targetIn(audioOnly, { at: 1 }, 'visual')).toEqual({ zone: 'visual', insertAt: 0 })
    expect(targetIn(audioOnly, { insertAt: 2 }, 'visual')).toEqual({ zone: 'visual', insertAt: 0 })

    const visualOnly = rowsOf([title, shot])
    expect(targetIn(visualOnly, { insertAt: 2 }, 'visual')).toEqual({
      zone: 'visual',
      insertAt: 2,
    })
    expect(targetIn(visualOnly, { at: 0 }, 'audio')).toEqual({ zone: 'audio', insertAt: 2 })
    expect(targetIn(visualOnly, { insertAt: 1 }, 'audio')).toEqual({ zone: 'audio', insertAt: 2 })
  })

  it('有字幕行时：字幕独立位于画音之间、不新开行，其他片段进不了字幕行', () => {
    const withCaps = [...mixed, caption({ id: 'cap-b2', start: 3_000 }), caption()]
    expect(layout(withCaps)).toEqual([
      ['visual', 0, ['t']],
      ['visual', 1, ['p']],
      ['caption', 0, ['cap-a1', 'cap-b2']],
      ['audio', 0, ['m']],
      ['audio', 1, ['v']],
    ])
    const rows = rowsOf(withCaps)
    expect(names(rows)).toEqual(['画面 1', '画面 2', '字幕', '配乐 1', '配乐 2'])

    for (const aim of [{ at: 0 }, { at: 2 }, { at: 4 }, { insertAt: 0 }, { insertAt: 5 }])
      expect(targetIn(rows, aim, 'caption')).toEqual({ zone: 'caption', track: 0 })

    expect(targetIn(rows, { at: 2 }, 'visual')).toEqual({ zone: 'visual', track: 1 })
    expect(targetIn(rows, { at: 2 }, 'audio')).toEqual({ zone: 'audio', track: 0 })
    expect(targetIn(rows, { insertAt: 2 }, 'visual')).toEqual({ zone: 'visual', insertAt: 2 })
    expect(targetIn(rows, { insertAt: 2 }, 'audio')).toEqual({ zone: 'audio', track: 0 })
    expect(targetIn(rows, { insertAt: 3 }, 'audio')).toEqual({ zone: 'audio', insertAt: 3 })
    expect(targetIn(rows, { insertAt: 3 }, 'visual')).toEqual({ zone: 'visual', track: 1 })

    expect(rowOpening([...mixed, caption()], 'visual', 2).track).toBe(2)
    expect(rowOpening([...mixed, caption()], 'audio', 3)).toEqual({
      track: 0,
      renumber: new Map([
        ['m', 1],
        ['v', 2],
      ]),
    })
  })
})

describe('新开一行与播放头落点', () => {
  const opened = (film: FilmClip[], zone: Zone, insertAt: number, movedId?: string) => {
    const { track, renumber } = rowOpening(film, zone, insertAt, movedId)
    return { track, renumber: [...renumber] }
  }

  it('新开一行：区内顺延、压缩空号，独占行搬入新行不留空轨', () => {
    expect(opened(clips, 'visual', 0)).toEqual({
      track: 0,
      renumber: [
        ['a', 1],
        ['b', 1],
        ['c', 2],
      ],
    })
    expect(opened(clips, 'visual', 1)).toEqual({ track: 1, renumber: [['c', 2]] })
    expect(opened(clips, 'visual', 2)).toEqual({ track: 2, renumber: [] })

    const gapped = [
      video({ id: 'a', track: 2 }),
      video({ id: 'b', track: 5 }),
      video({ id: 'c', track: 9 }),
    ]
    expect(opened(gapped, 'visual', 2)).toEqual({
      track: 2,
      renumber: [
        ['a', 0],
        ['b', 1],
        ['c', 3],
      ],
    })

    expect(opened(mixed, 'audio', 3)).toEqual({ track: 1, renumber: [['v', 2]] })
    expect(opened(mixed, 'audio', 2)).toEqual({
      track: 0,
      renumber: [
        ['m', 1],
        ['v', 2],
      ],
    })
    expect(opened(mixed, 'visual', 2)).toEqual({ track: 2, renumber: [] })

    expect(opened(clips, 'visual', 0, 'c')).toEqual({
      track: 0,
      renumber: [
        ['a', 1],
        ['b', 1],
      ],
    })
    expect(opened(clips, 'visual', 1, 'c')).toEqual({ track: 1, renumber: [] })
    expect(opened(mixed, 'audio', 3, 'v')).toEqual({ track: 1, renumber: [] })
    expect(opened(clips, 'visual', 1, 'b')).toEqual({ track: 1, renumber: [['c', 2]] })
  })

  it('音频与组件条目加到播放头：空轨新开、有空位复用、占着下开，配乐避开原声行', () => {
    const catalogItem = (name: string): CatalogItem => {
      const found = fixtureCatalog.items.find((candidate) => candidate.name === name)
      if (found === undefined) throw new Error(`测试组件库里没有 ${name}`)
      return found
    }
    const scene = catalogItem('fixture-scene')
    const overlay = catalogItem('fixture-overlay')

    expect(audioPlayheadSpot([], 1500, 30_000)).toEqual({
      row: { zone: 'audio', insertAt: 0 },
      start: 1500,
    })
    const visualOnly = [video(), host({ track: 1 })]
    expect(audioPlayheadSpot(visualOnly, 1500, 30_000)).toEqual({
      row: { zone: 'audio', insertAt: 2 },
      start: 1500,
    })
    expect(rowOpening(visualOnly, 'audio', 2).track).toBe(0)

    const gapped = [
      video({ duration: 9000 }),
      audio({ id: 'a', track: 2, start: 0, duration: 1000 }),
      audio({ id: 'b', track: 2, start: 9000, duration: 1000 }),
      audio({ id: 'c', track: 3, start: 1000, duration: 6000 }),
    ]
    expect(audioPlayheadSpot(gapped, 1000, 8000)).toEqual({
      row: { zone: 'audio', track: 2 },
      start: 1000,
    })

    const busy = [
      video({ duration: 9000 }),
      host({ track: 1 }),
      audio({ id: 'a', track: 0, start: 0, duration: 1000 }),
      audio({ id: 'b', track: 1, start: 0, duration: 9000 }),
    ]
    expect(audioPlayheadSpot(busy, 999, 5000)).toEqual({
      row: { zone: 'audio', insertAt: 3 },
      start: 999,
    })
    expect(audioPlayheadSpot(busy, 1000, 5000).row).toEqual({ zone: 'audio', track: 0 })

    const orig = audio({ id: 'v', track: 0, start: 0, duration: 1000, syncOrigin: 'lk-1' })
    const bgm = audio({ id: 'm', track: 1, start: 5000, duration: 1000 })
    expect(audioPlayheadSpot([video(), orig, bgm], 2000, 1000).row).toEqual({
      zone: 'audio',
      track: 1,
    })
    expect(audioPlayheadSpot([video(), orig], 2000, 1000).row).toEqual({
      zone: 'audio',
      insertAt: 2,
    })

    expect(itemDurationMs(scene, [])).toBe(6000)
    const timeless = { ...scene, duration: null }
    expect(itemDurationMs(timeless, [video({ duration: 4000 })])).toBe(10_000)
    expect(itemDurationMs(timeless, [audio({ start: 9000, duration: 3500 })])).toBe(12_500)

    expect(playheadSpot([], scene, 1500, 6000)).toEqual({
      row: { zone: 'visual', insertAt: 0 },
      start: 1500,
    })
    expect(playheadSpot([audio({ duration: 8000 })], overlay, 0, 4000)).toEqual({
      row: { zone: 'visual', insertAt: 0 },
      start: 0,
    })
    expect(
      playheadSpot(
        [
          video({ track: 2, start: 0, duration: 1000 }),
          video({ id: 'c2', track: 2, start: 8000, duration: 1000 }),
        ],
        scene,
        1000,
        6000,
      ),
    ).toEqual({ row: { zone: 'visual', track: 2 }, start: 1000 })
    expect(
      playheadSpot(
        [video({ start: 0, duration: 1000 }), video({ id: 'c2', start: 6500, duration: 1000 })],
        scene,
        1000,
        6000,
      ),
    ).toEqual({ row: { zone: 'visual', insertAt: 1 }, start: 1000 })
    expect(
      playheadSpot(
        [
          video({ start: 0, duration: 1000 }),
          host({ track: 1, start: 0, duration: 1000 }),
          audio(),
        ],
        overlay,
        5000,
        4000,
      ),
    ).toEqual({ row: { zone: 'visual', insertAt: 2 }, start: 5000 })
  })
})
