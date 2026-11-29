import { describe, expect, it } from 'vitest'
import { makeGenerationJob } from '@/testing/generation-job'
import type { GenerationJob } from '../storyboard.api'
import * as C from './edit-chain'

const at = (t: string) => `2026-09-15T${t}Z`
const u = (id: string) => `https://oss.example/${id}.mp4`
const job = (id: string, spec: Partial<GenerationJob> = {}) =>
  makeGenerationJob({ id, createdAt: at('10:00:00'), ...spec })
const edit = (
  id: string,
  sourceJobId: string,
  s: number,
  e: number,
  spec: Partial<GenerationJob> = {},
) =>
  job(id, { rootJobId: 'root', sourceJobId, rangeStartMs: s * 1000, rangeEndMs: e * 1000, ...spec })
const comp = (id: string, sourceJobId: string, spec: Partial<GenerationJob> = {}) =>
  job(id, {
    operation: 'compose',
    rootJobId: 'root',
    sourceJobId,
    shotIndex: 2,
    outputUrl: u(id),
    ...spec,
  })
const root = job('root', { outputUrl: u('root'), shotIndex: 2 })
const vers = (chain: readonly GenerationJob[]) =>
  C.projectVersions(root, C.rootVersionGroup(root, chain, [root]))

describe('edit-chain', () => {
  it('projectVersions 排序、过滤与同组多原作共享编号', () => {
    const list = vers([
      comp('late', 'root', { createdAt: at('10:01:00'), finishedAt: at('10:09:00') }),
      comp('early', 'root', { createdAt: at('10:02:00'), finishedAt: at('10:03:00') }),
      comp('branch', 'early', { createdAt: at('10:04:00'), finishedAt: at('10:05:00') }),
      edit('e1', 'root', 1, 2, { outputUrl: u('e1') }),
    ])
    expect(list.map((v) => `${v.jobId}:${v.label}`).join(',')).toBe(
      'root:V1 原片,early:V2,branch:V3,late:V4',
    )
    const filtered = vers([
      comp('run', 'root', { status: 'submitting', outputUrl: null }),
      comp('fail', 'root', { status: 'failed', outputUrl: null }),
      comp('no-fin', 'root', { createdAt: at('10:01:00') }),
      comp('fin', 'root', { createdAt: at('09:00:00'), finishedAt: at('10:02:00') }),
    ])
    expect(filtered.map((v) => v.jobId)).toEqual(['root', 'no-fin', 'fin'])
    const silent = { ...root, outputUrl: null }
    expect(C.projectVersions(silent, C.rootVersionGroup(silent, [], []))).toEqual([])

    const a = job('a', { outputUrl: u('a'), shotIndex: 2 })
    const b = job('b', { outputUrl: u('b'), shotIndex: 2, finishedAt: at('10:01:00') })
    const a2 = comp('a2', 'a', { rootJobId: 'a', finishedAt: at('10:02:00') })
    const b2 = comp('b2', 'b', { rootJobId: 'b', finishedAt: at('10:03:00') })
    const conv = [b2, a2, b, a, job('other', { outputUrl: 'x', shotIndex: 3 })]
    const stale = conv.map((x) =>
      x.id === 'b2' ? { ...x, status: 'submitted' as const, outputUrl: null } : x,
    )
    const labels = (xs: GenerationJob[]) =>
      C.projectVersions(b, C.rootVersionGroup(b, [b2], xs)).map((v) => v.label)
    expect(labels(conv)).toEqual(['V2 原片', 'V4'])
    expect(labels(stale)).toEqual(['V2 原片', 'V4'])
  })

  it('composingOf、latestCompositeOf 与 editCountsByRoot', () => {
    const m1 = comp('m1', 'root', { createdAt: at('10:03:00'), finishedAt: at('10:04:00') })
    const m2 = comp('m2', 'root', {
      createdAt: at('10:06:00'),
      status: 'submitting',
      outputUrl: null,
    })
    const jobs = [
      edit('e1', 'root', 1, 2, { outputUrl: 'x' }),
      edit('e2', 'm1', 0, 1, { outputUrl: 'y' }),
      edit('e3', 'root', 1, 2, { status: 'failed' }),
      m1,
      m2,
    ]
    expect([C.composingOf(jobs, 'root')?.id, C.composingOf(jobs, 'm1')]).toEqual(['m2', undefined])
    const chain = [
      ...jobs,
      comp('m0', 'root', { createdAt: at('10:07:00'), finishedAt: at('10:02:00') }),
      comp('on-m1', 'm1', { createdAt: at('10:08:00'), finishedAt: at('10:09:00') }),
      comp('m3', 'root', { status: 'failed', outputUrl: null, finishedAt: at('10:10:00') }),
    ]
    expect(C.latestCompositeOf(chain, 'root')?.id).toBe('m1')
    expect([...C.editCountsByRoot(jobs)]).toEqual([['root', 2]])
  })
})
