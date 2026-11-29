import { describe, expect, it } from 'vitest'
import { makeGenerationJob } from '@/testing/generation-job'
import type { GenerationJob } from '../storyboard.api'
import { entryBaseUrl, frameImageEntries } from './edit-history'

const CUR = 'https://cdn.test/current.png'
const u = (n: string) => `https://cdn.test/${n}.png`
const job = (id: string, h: string, over: Partial<GenerationJob> = {}): GenerationJob =>
  makeGenerationJob({
    id,
    kind: 'image',
    metadata: { shot: 1, frame: 1 },
    createdAt: `2026-09-13T0${h}:00:00Z`,
    ...over,
  })
const keys = (items: GenerationJob[]) => frameImageEntries(items, CUR).map((e) => e.key)

describe('edit-history', () => {
  it('frameImageEntries 排序、折叠当前帧、孤立底图、产出优先与状态映射', () => {
    expect(frameImageEntries([], CUR)).toEqual([
      { kind: 'current', key: 'current', url: CUR, job: null },
    ])
    expect(
      keys([job('old', '1', { outputUrl: u('a') }), job('new', '3', { outputUrl: u('b') })]),
    ).toEqual(['current', 'new', 'old'])

    const applied = job('applied', '2', { outputUrl: CUR })
    expect(frameImageEntries([applied], CUR)).toEqual([
      { kind: 'current', key: 'current', url: CUR, job: applied },
    ])

    const withSrc = frameImageEntries(
      [job('j1', '2', { outputUrl: u('b'), sourceUrl: u('gone') })],
      CUR,
    )
    expect(withSrc.map((e) => e.key)).toEqual(['current', 'j1', u('gone')])
    expect(withSrc[2]).toMatchObject({ kind: 'image', job: null })

    const chain = [
      job('s', '3', { outputUrl: u('c'), sourceJobId: 'f', sourceUrl: u('b') }),
      job('f', '2', { outputUrl: u('b') }),
    ]
    expect(keys(chain)).toEqual(['current', 's', 'f'])
    expect(
      keys([job('r', '3', { outputUrl: u('s') }), job('f', '2', { outputUrl: u('s') })]),
    ).toEqual(['current', 'r'])

    for (const [status, kind] of [
      ['pending', 'pending'],
      ['submitted', 'pending'],
      ['failed', 'failed'],
    ] as const) {
      expect(frameImageEntries([job('live', '4', { status })], CUR).map((e) => e.kind)).toEqual([
        'current',
        kind,
      ])
    }
  })

  it('entryBaseUrl 读 sourceUrl，缺省或残留于 metadata 时回退当前帧', () => {
    const baseOf = (j: GenerationJob) => {
      const entry = frameImageEntries([j], CUR)[1]
      if (!entry) throw new Error('missing entry')
      return entryBaseUrl(entry, CUR)
    }
    expect(baseOf(job('a', '4', { status: 'submitted', sourceUrl: u('base') }))).toBe(u('base'))
    expect(baseOf(job('b', '4', { status: 'failed' }))).toBe(CUR)
    const stale = job('c', '4', {
      status: 'failed',
      metadata: { shot: 1, frame: 1, sourceUrl: u('stale') },
    })
    expect(baseOf(stale)).toBe(CUR)
  })
})
