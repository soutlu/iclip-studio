import { describe, expect, it } from 'vitest'
import { makeGenerationJob } from '@/testing/generation-job'
import type { GenerationJob } from './storyboard.api'
import { takesOfShot } from './takes'

const ts = (hm: string) => `2026-09-01T${hm}:00Z`
const job = (id: string, hm: string, over: Partial<GenerationJob> = {}): GenerationJob =>
  makeGenerationJob({ createdAt: ts(hm), id, outputUrl: `${id}.mp4`, shotIndex: 2, ...over })

describe('takesOfShot', () => {
  it('过滤非本组/图片/子任务、按时间倒序，仅成功且非空地址暴露 outputUrl', () => {
    const takes = takesOfShot(
      [
        job('a', '10:04'),
        job('c', '12:20', { status: 'submitted' }),
        job('other', '09:00', { shotIndex: 3 }),
        job('b', '11:40', { status: 'failed' }),
        job('blank', '10:02', { outputUrl: '  ' }),
        job('img', '13:00', { kind: 'image', shotIndex: null }),
        job('edited', '10:05', { rootJobId: 'a', sourceJobId: 'a' }),
        job('comp', '10:06', { operation: 'compose', rootJobId: 'other', sourceJobId: 'other' }),
      ],
      2,
      '9:16',
    )
    expect(takes.map((t) => [t.job.id, t.outputUrl])).toEqual([
      ['c', undefined],
      ['b', undefined],
      ['a', 'a.mp4'],
      ['blank', undefined],
    ])
  })

  it('展示最新完成合成的地址与时长，忽略未完成/失败/空地址合成且不改卡序', () => {
    const comp = (id: string, hm: string, fin: string, over: Partial<GenerationJob> = {}) =>
      job(id, hm, {
        finishedAt: ts(fin),
        operation: 'compose',
        rootJobId: 'a',
        sourceJobId: 'a',
        ...over,
      })
    const takes = takesOfShot(
      [
        comp('a-slow', '10:30', '10:35', { durationMs: 9000 }),
        job('a', '09:00', {
          durationMs: 12_000,
          request: { model: 'vendor-a-seedance-2-5', resolution: '1080p' },
        }),
        comp('a-v3', '10:20', '10:40', { durationMs: 7000, sourceJobId: 'a-v2' }),
        comp('a-run', '11:00', '11:01', { status: 'submitted' }),
        comp('a-fail', '11:10', '11:15', { status: 'failed' }),
        comp('a-empty', '11:15', '11:20', { outputUrl: '  ' }),
        job('b', '09:30'),
        comp('b-v2', '10:00', '12:00', { durationMs: 5000, rootJobId: 'b', sourceJobId: 'b' }),
        job('c', '09:45', { durationMs: 6000 }),
      ],
      2,
      '9:16',
    )
    expect(takes.map((t) => [t.job.id, t.shown.id, t.outputUrl, t.durationSeconds])).toEqual([
      ['c', 'c', 'c.mp4', 6],
      ['b', 'b-v2', 'b-v2.mp4', 5],
      ['a', 'a-v3', 'a-v3.mp4', 7],
    ])
    expect(takes[2]).toMatchObject({
      model: 'vendor-a-seedance-2-5',
      resolution: '1080p',
      state: 'completed',
    })
  })
})
