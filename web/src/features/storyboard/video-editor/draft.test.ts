import { describe, expect, it } from 'vitest'
import { makeGenerationJob } from '@/testing/generation-job'
import * as D from './draft'
import { shotsOf } from './edit-blocks'

const edit = (id: string, from: number, to: number, cuts: number[], d: number): D.ReadyEdit => ({
  id,
  from,
  to,
  mediaUrl: `https://oss.example/${id}.mp4`,
  duration: d,
  parts: cuts.map((b0, i) => ({ seg: i + 1, b0, b1: cuts[i + 1] ?? d })),
})
const [A, B, C] = [
  edit('a', 4, 5, [0, 1.2], 2.5),
  edit('b', 4, 5, [0, 1], 2),
  edit('c', 2, 2, [0], 1.5),
]
const src: D.DraftSource = {
  rootId: 'root',
  rootUrl: 'https://oss.example/root.mp4',
  duration: 6,
  shots: shotsOf({ keyframes: [0, 1, 2, 3, 4, 5], duration: 6 }),
  edits: [A, B, C],
}
const START = D.defaultDraft(src)
const fmt = (xs: ReturnType<typeof D.draftItemsOf>) =>
  xs.map((x) => (x.kind === 'shot' ? `${x.no}` : `${x.edit.id.toUpperCase()}${x.seg}`)).join(',')
const names = (d: D.Draft) => fmt(D.draftItemsOf(src, d))
const seg = (sourceJobId: string, start: number, end: number | null) => ({
  sourceJobId,
  start,
  end,
})
const segs = (d: D.Draft) => D.composeSegmentsOf(D.outputOf(D.draftItemsOf(src, d)))
const segStr = (xs: readonly { sourceJobId: string; start: number; end: number }[]) =>
  xs.map((s) => `${s.sourceJobId}:${s.start}-${s.end}`).join(',')
const pick = (d: D.Draft, e: D.ReadyEdit, s: number) => D.pickPart(src, d, e.id, s)
const unpick = (d: D.Draft, e: D.ReadyEdit, s: number) => D.unpickPart(src, d, e.id, s)
const pickAll = (d: D.Draft, e: D.ReadyEdit) => e.parts.reduce((acc, p) => pick(acc, e, p.seg), d)
const put = (d: D.Draft, no: number, on: boolean) => D.putShot(src, d, no, on)
const item = (d: D.Draft, id: string) => {
  const hit = D.draftItemsOf(src, d).find((x) => x.id === id)
  if (!hit) throw new Error(`missing ${id}`)
  return hit
}
const order = (d: D.Draft, list: string): D.Draft => {
  const ls = names(d).split(',')
  return { ...d, entries: list.split(',').flatMap((l) => d.entries.filter((_, i) => ls[i] === l)) }
}

describe('draft', () => {
  it('排序、挪动、重排插入与镜头开关规则', () => {
    const withA = pickAll(START, A)
    const both = pickAll(withA, B)
    expect(names(both)).toBe('1,2,3,A1,B1,A2,B2,6')
    expect(names(put(both, 5, true))).toBe('1,2,3,A1,B1,A2,B2,5,6')
    expect(names(put(withA, 4, true))).toBe('1,2,3,A1,4,A2,6')
    expect(
      D.draftItemsOf(src, withA)
        .map((x) => `${x.at}+${x.d}`)
        .join(','),
    ).toBe('0+1,1+1,2+1,3+1.2,4.2+1.3,5.5+1')

    const moved = D.moveBefore(START, 'shot-5', 'shot-2')
    expect(names(moved)).toBe('1,5,2,3,4,6')
    expect(names(D.moveBefore(START, 'shot-2', undefined))).toBe('1,3,4,5,6,2')
    expect(names(D.moveBefore(withA, 'a#2', 'shot-1'))).toBe('A2,1,2,3,A1,6')
    expect(D.moveBefore(START, 'shot-2', 'shot-3')).toBe(START)
    expect(D.moveBefore(START, 'shot-6', undefined)).toBe(START)
    expect(D.moveBefore(START, 'shot-9', 'shot-1')).toBe(START)
    expect(D.moveBefore(START, 'shot-2', 'shot-2')).toBe(START)
    const out = segs(moved)
    expect(segStr(out)).toBe('root:0-1,root:4-5,root:1-4,root:5-6')
    expect(names(D.restoreDraft(src, out) ?? START)).toBe(names(moved))

    const pickedC = pick(moved, C, 1)
    expect([names(pickedC), names(unpick(pickedC, C, 1))]).toEqual(['1,5,C1,3,4,6', '1,5,2,3,4,6'])
    const reopen = (d: D.Draft, no: number) => put(put(d, no, false), no, true)
    expect(names(reopen(moved, 4))).toBe('1,5,2,3,4,6')
    expect(names(reopen(put(moved, 3, false), 4))).toBe('1,5,2,4,6')
    expect(names(reopen(order(START, '6,5,2'), 2))).toBe('2,6,5')
    expect(names(put(order(withA, 'A1,1,2,3,A2,6'), 4, true))).toBe('A1,4,1,2,3,A2,6')
    expect(names(unpick(pick(order(START, '5,1,2,3,4,6'), A, 1), A, 1))).toBe('1,2,3,4,5,6')

    const p1 = pick(put(put(START, 5, true), 3, false), A, 1)
    expect([D.shotOn(p1, 3), D.shotOn(p1, 4), D.shotOn(p1, 5)]).toEqual([false, false, false])
    expect(D.shotOn(pick(put(p1, 5, true), A, 2), 5)).toBe(true)
    const ab = pick(pick(START, A, 1), B, 1)
    expect(D.shotOn(unpick(ab, A, 1), 4)).toBe(false)
    expect(D.shotOn(unpick(unpick(ab, A, 1), B, 1), 4)).toBe(true)
    expect(D.shotOn(unpick(put(pick(START, A, 1), 5, false), A, 1), 5)).toBe(false)
  })

  it('预演选用、修剪边界、重开复位与吸附', () => {
    const id = (t: number) => t
    const tr = (sp: D.TrimSpec, edge: 'start' | 'end', v: number, snap = id) => {
      const r = D.trimTo(sp, edge, v, snap)
      return `${r.t0}-${r.t1}`
    }
    const cut4 = D.trimItem(START, item(START, 'shot-4'), { t0: 3.2, t1: 4 })
    const pv = D.previewPick(src, cut4, A.id, 1) ?? []
    expect(fmt(pv)).toBe('1,2,3,4,A1,5,6')
    expect(pv.find((x) => x.id === 'a#1')).toMatchObject({ at: 3.8, d: 1.2 })
    expect(names(pick(cut4, A, 1))).toBe('1,2,3,A1,6')
    expect(fmt(D.previewPick(src, put(pick(START, A, 1), 4, true), B.id, 1) ?? [])).toBe(
      '1,2,3,A1,4,B1,6',
    )
    expect(D.previewPick(src, pick(START, C, 1), C.id, 1)).toBeUndefined()

    const withA2 = pick(START, A, 2)
    const aSpec = D.trimSpecOf(item(withA2, 'a#2'))
    expect([tr(aSpec, 'start', 0.2), tr(aSpec, 'start', 2.4)]).toEqual(['1.2-2.5', '2-2.5'])
    const trimmed = D.trimItem(withA2, item(withA2, 'a#2'), D.trimTo(aSpec, 'end', 2, id))
    expect([item(trimmed, 'a#2').d, item(trimmed, 'shot-6').at]).toEqual([0.8, 3.8])

    const sSpec = D.trimSpecOf(item(START, 'shot-2'))
    expect([tr(sSpec, 'start', 0.5), tr(sSpec, 'start', 1.9)]).toEqual(['1-2', '1.5-2'])
    const cut2 = D.trimItem(START, item(START, 'shot-2'), { t0: 1.3, t1: 2 })
    expect(D.trimItem(cut2, item(cut2, 'shot-2'), { t0: 1, t1: 2 })).toEqual(START)
    expect(item(put(put(cut2, 2, false), 2, true), 'shot-2')).toMatchObject({ t0: 1, t1: 2 })
    const pA1 = pick(START, A, 1)
    const sA1 = D.trimItem(pA1, item(pA1, 'a#1'), { t0: 0.3, t1: 1.2 })
    expect(item(pick(unpick(sA1, A, 1), A, 1), 'a#1')).toMatchObject({ t0: 0, t1: 1.2 })

    expect([D.snapNear([1, 2], 100)(1.95), D.snapNear([1, 2], 100)(1.9)]).toEqual([2, 1.9])
    expect([D.snapAhead([1, 2], 1.95, 1, 100)(2.05), D.snapAhead([1, 2], 1, 1, 100)(1.1)]).toEqual([
      2, 1.1,
    ])

    const rSpec = D.runTrimSpecOf({ start: 1, end: 3 }, src.shots, src.duration)
    expect([
      tr(rSpec, 'end', 1.3),
      tr(rSpec, 'end', 9),
      tr(rSpec, 'start', -1),
      tr(rSpec, 'end', 3.96, D.snapNear(rSpec.snaps, 100)),
    ]).toEqual(['1-2', '1-6', '0-3', '1-4'])
    const tiny = D.runTrimSpecOf({ start: 0, end: 0.5 }, src.shots, src.duration)
    expect([tr(tiny, 'end', 0.2), tr(tiny, 'end', 1.4)]).toEqual(['0-0.5', '0-1.4'])
  })

  it('合成、还原、校验、可合成门禁与播放头留位', () => {
    const withA = pickAll(START, A)
    expect(segStr(segs(START))).toBe('root:0-6')
    expect(segStr(segs(withA))).toBe('root:0-3,a:0-2.5,root:5-6')
    expect(segs(put(withA, 4, true))).toHaveLength(5)

    const lenOf = (id: string) => (id === 'root' ? 6 : src.edits.find((x) => x.id === id)?.duration)
    const restore = (list: ReturnType<typeof seg>[]) => {
      const p = D.compositeSegmentsOf(
        makeGenerationJob({ operation: 'compose', request: { segments: list } }),
        lenOf,
      )
      return p ? D.restoreDraft(src, p) : undefined
    }
    const endNull = restore([seg('root', 0, 3), seg('a', 0, null), seg('root', 5, 6)])
    expect(names(endNull ?? START)).toBe('1,2,3,A1,A2,6')
    const cutSegs = [seg('root', 0.5, 3), seg('a', 0, 1.2), seg('root', 3, 4), seg('a', 1.2, 2)]
    const cutDraft = restore(cutSegs) ?? START
    expect([segs(cutDraft), D.shotOn(cutDraft, 6)]).toEqual([cutSegs, false])
    const reordered = restore([seg('root', 4, 5), seg('a', 0, 2.5), seg('root', 0, 4)])
    expect(names(reordered ?? START)).toBe('5,A1,A2,1,2,3,4')
    expect(restore([seg('root', 0, 2), seg('root', 1, 3)])).toBeUndefined()
    expect(restore([seg('gone', 0, 1)])).toBeUndefined()

    const sh = (no: number, t0: number, t1: number): D.DraftEntry => ({ kind: 'shot', no, t0, t1 })
    const pt = (editId: string, s: number, t0: number, t1: number): D.DraftEntry => ({
      kind: 'edit',
      editId,
      seg: s,
      t0,
      t1,
    })
    const bad: [D.DraftEntry[], number[]][] = [
      [[pt('a', 3, 0, 1)], []],
      [[pt('gone', 1, 0, 1)], []],
      [[pt('a', 1, 0, 2)], []],
      [[sh(9, 0, 1)], []],
      [[sh(2, 0.5, 2)], []],
      [[sh(2, 1, 2), sh(2, 1, 2)], []],
      [[], [9]],
      [[sh(2, 1, 2)], [2]],
    ]
    for (const [entries, closed] of bad)
      expect(D.isUsableDraft(src, { entries, closed })).toBe(false)
    expect(D.isUsableDraft(src, put(withA, 4, true))).toBe(true)

    const empty = src.shots.reduce((d, s) => put(d, s.no, false), START)
    const can = (d: D.Draft, over?: Partial<Parameters<typeof D.canCompose>[0]>) =>
      D.canCompose({
        source: src,
        pieces: D.outputOf(D.draftItemsOf(src, d)),
        latest: undefined,
        composing: false,
        busy: false,
        ...over,
      })
    const sameLatest = [
      { sourceJobId: 'root', start: 0, end: 1 },
      { sourceJobId: 'root', start: 1, end: 3 },
      { sourceJobId: 'a', start: 0, end: 2.5 },
      { sourceJobId: 'root', start: 5, end: 6 },
    ]
    expect([can(empty), can(START), can(withA)]).toEqual([false, false, true])
    expect([
      can(withA, { latest: sameLatest }),
      can(withA, { composing: true }),
      can(withA, { busy: true }),
    ]).toEqual([false, false, false])

    const b0 = D.draftItemsOf(src, START)
    expect(D.keepPlace(b0, D.draftItemsOf(src, put(START, 2, false)), 3.4)).toBe(2.4)
    expect(D.keepPlace(b0, D.draftItemsOf(src, withA), 3.5)).toBe(3)
    expect(D.keepPlace(b0, D.draftItemsOf(src, withA), 6)).toBe(6.5)
  })
})
