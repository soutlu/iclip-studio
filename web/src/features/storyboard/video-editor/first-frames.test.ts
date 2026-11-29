import { describe, expect, it } from 'vitest'
import { planFrames, type Size } from './first-frames'

const P34: Size = { width: 834, height: 1112 }
const sz = (width: number, height: number): Size => ({ width, height })
const plan = (
  imgs: Record<string, Size | undefined>,
  video: Size | null = P34,
  crops = new Map(),
) =>
  planFrames({ urls: Object.keys(imgs), sizeOf: (u) => imgs[u], video: video ?? undefined, crops })

describe('planFrames', () => {
  it('按图数分配角色，参考图/1% 误差内/缺尺寸不裁切', () => {
    expect([...plan({ a: P34 }).values()].map((x) => x.role)).toEqual(['首帧'])
    expect([...plan({ a: P34, b: P34 }).values()].map((x) => x.role)).toEqual(['首帧', '尾帧'])
    const refs = plan({ a: sz(2560, 1440), b: P34, c: P34 })
    expect([...refs.values()].map((x) => x.role)).toEqual(['参考图', '参考图', '参考图'])
    const noCrop = (r: ReturnType<typeof plan>, k = 'a') => [r.get(k)?.crop, r.get(k)?.details]
    expect(noCrop(refs)).toEqual([undefined, '参考图 · 2560 × 1440'])
    expect(noCrop(plan({ a: sz(840, 1112) }))).toEqual([undefined, '首帧 · 840 × 1112'])
    expect(noCrop(plan({ a: undefined }))).toEqual([undefined, '首帧'])
    expect(noCrop(plan({ a: sz(2560, 1440) }, null))).toEqual([undefined, '首帧 · 2560 × 1440'])
  })

  it('横竖画幅居中裁切、自定义框与偏小/非常规比例提示', () => {
    const p = plan({ a: sz(2560, 1440) }).get('a')
    expect(p?.details).toBe('首帧 · 已裁成 3:4')
    expect(p?.crop?.rect).toEqual({ x: 740, y: 0, width: 1080, height: 1440 })
    expect(p?.crop?.value).toMatchObject({ x: 28.90625, width: 42.1875, height: 100 })

    const land = plan({ a: sz(1000, 2000) }, sz(1920, 1080)).get('a')?.crop
    expect(land?.value).toMatchObject({ x: 0, width: 100, height: 28.125, y: 35.9375 })
    expect(land?.rect).toEqual({ x: 0, y: 719, width: 1000, height: 563 })

    const moved = { unit: '%' as const, x: 0, y: 0, width: 37.5, height: 100 }
    const b = plan({ a: P34, b: sz(1000, 500) }, P34, new Map([['b', moved]])).get('b')
    expect(b?.details).toBe('尾帧 · 已裁成 3:4 · 图片偏小')
    expect(b?.crop).toEqual({ value: moved, rect: { x: 0, y: 0, width: 375, height: 500 } })
    expect(plan({ a: sz(4000, 2000) }, sz(1000, 1300)).get('a')?.details).toBe(
      '首帧 · 已裁成 1000 × 1300',
    )
  })
})
