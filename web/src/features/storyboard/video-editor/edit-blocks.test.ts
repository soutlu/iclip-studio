import { describe, expect, it } from 'vitest'
import { makeGenerationJob } from '@/testing/generation-job'
import type { GenerationJob } from '../storyboard.api'
import * as B from './edit-blocks'

const shots = B.shotsOf({ keyframes: [0, 1, 2, 3, 4, 5], duration: 6 })
let seq = 0
const edit = (s: number, e: number, spec: Partial<GenerationJob> = {}): GenerationJob => {
  seq += 1
  return makeGenerationJob({
    id: `e${seq}`,
    rootJobId: 'root',
    sourceJobId: 'root',
    rangeStartMs: Math.round(s * 1000),
    rangeEndMs: Math.round(e * 1000),
    outputUrl: `https://oss.example/e${seq}.mp4`,
    createdAt: `2026-10-28T10:${String(seq).padStart(2, '0')}:00Z`,
    ...spec,
  })
}
const fail = { status: 'failed', outputUrl: null } as const
const run = { status: 'submitted', outputUrl: null } as const

describe('edit-blocks', () => {
  it('shotsOf、spanName 与 laneEditsOf 映射/过滤/排行/编号', () => {
    const s3 = B.shotsOf({ keyframes: [0, 1.00049, 2.5], duration: 3 })
    expect(s3.map((x) => `${x.no}:${x.start}-${x.end}`)).toEqual(['1:0-1', '2:1-2.5', '3:2.5-3'])
    expect([B.spanName({ from: 3, to: 3 }), B.spanName({ from: 3, to: 6 })]).toEqual([
      '镜头 3',
      '镜头 3–6',
    ])
    const mapped = [edit(1, 3), edit(1.5, 3.2), edit(1.5, 1.8)].map(
      (j) => B.laneEditsOf('root', [j], shots)[0],
    )
    expect(mapped.map((h) => `${h?.from}-${h?.to}`)).toEqual(['2-3', '2-4', '2-2'])
    const skip = [
      edit(1, 2, { sourceJobId: 'c1' }),
      edit(1, 2, { sourceJobId: 'o', rootJobId: 'o' }),
      makeGenerationJob({ id: 'm', operation: 'compose', sourceJobId: 'root', rootJobId: 'root' }),
    ]
    expect(B.laneEditsOf('root', skip, shots)).toEqual([])

    const [a, b, c, d] = [edit(1, 3), edit(2, 4), edit(3, 5), edit(0, 1)]
    const rows = B.laneEditsOf('root', [d, c, b, a], shots).map((x) => `${x.id}:${x.row}`)
    expect(rows).toEqual([`${a.id}:0`, `${b.id}:1`, `${c.id}:0`, `${d.id}:0`])
    const items = [
      edit(1, 3, fail),
      edit(1, 3),
      edit(1, 3, run),
      edit(1, 3, { outputUrl: null }),
      edit(4, 5, fail),
      edit(4, 5),
    ]
    const named = B.laneEditsOf('root', items, shots).map((x) => `${x.name}#${x.row}`)
    expect(named).toEqual(['镜头 2–3 · 第 1 次#0', '镜头 2–3 · 第 2 次#1', '镜头 5#0'])
  })

  it('failedEditsOf、editStateOf 与 lanePartsOf', () => {
    const [f1, r1, f2, f3, f4, mid] = [
      edit(1, 3, fail),
      edit(1, 3, run),
      edit(0, 1, fail),
      edit(0, 1, fail),
      edit(4, 5, fail),
      edit(1.5, 2.6, fail),
    ]
    const failedIds = (list: GenerationJob[]) =>
      B.failedEditsOf('root', list, shots).map((x) => x.job.id)
    expect(failedIds([f1, r1, f2, f3, f4, edit(3, 4)])).toEqual([f3.id, f4.id])
    expect(failedIds([mid, r1])).toEqual([mid.id])

    const st = (j: GenerationJob, r?: B.KeyframeRead) => B.editStateOf(j, r)
    expect(st(edit(1, 2, run)).kind).toBe('running')
    expect(st(edit(1, 2), { data: undefined, isError: false }).kind).toBe('measuring')
    expect(st(edit(1, 2), { data: undefined, isError: true }).kind).toBe('unreadable')
    const r3 = st(edit(1, 2), { data: { keyframes: [0, 1, 2], duration: 3 }, isError: false })
    if (r3.kind !== 'ready') throw new Error('expected ready')
    expect(r3.parts.map((p) => `${p.seg}:${p.b0}-${p.b1}`)).toEqual(['1:0-1', '2:1-2', '3:2-3'])
    const r0 = st(edit(1, 2), { data: { keyframes: [], duration: 2 }, isError: false })
    expect(r0).toEqual({ kind: 'ready', duration: 2, parts: [{ seg: 1, b0: 0, b1: 2 }] })

    const [done, busy] = [edit(1, 3), edit(4, 6, run)]
    const blocks = B.editBlocksOf(B.laneEditsOf('root', [done, busy], shots), () => ({
      data: { keyframes: [0, 1], duration: 4 },
      isError: false,
    }))
    const partFmt = B.lanePartsOf(blocks).map((p) => `${p.id}@${p.at}+${p.len}`)
    expect(partFmt).toEqual([`${done.id}#1@1+0.5`, `${done.id}#2@1.5+1.5`, `${busy.id}@4+2`])
  })
})
