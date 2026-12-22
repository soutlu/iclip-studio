import { describe, expect, it } from 'vitest'
import { balanceMaterials, fitMaterials, type MaterialGroup } from './material-layout'

const group = (ratios: number[], joined = false): MaterialGroup => ({
  joined,
  labelWidth: 80,
  ratios,
})

describe('balanceMaterials', () => {
  it('一两张图用最大的格子，比旁边矮也不放大过头', () => {
    const layout = balanceMaterials([group([1, 0.75])], 640, { beside: 200, max: 160, min: 84 })
    expect(layout.tile).toBe(160)
    expect(layout.width).toBe(160 + 8 + 120)
    expect(layout.height).toBe(160 + 40)
  })

  it('一款很多张图时折行并缩小，高度贴近旁边那一栏，不超出宽度', () => {
    const layout = balanceMaterials([group(Array.from({ length: 16 }, () => 1))], 640, {
      beside: 240,
      max: 160,
      min: 84,
    })
    expect(layout.tile).toBeLessThan(160)
    expect(layout.width).toBeLessThanOrEqual(640)
    expect(Math.abs(layout.height - 240)).toBeLessThan(80)
  })

  it('同款的另一个颜色紧挨着前一组，换到新一行后不算', () => {
    const sameLine = balanceMaterials([group([1]), group([1], true)], 640, {
      beside: 200,
      max: 160,
      min: 84,
    })
    expect(sameLine.groups.map(({ beside }) => beside)).toEqual([false, true])

    const wrapped = balanceMaterials([group([1, 1]), group([1, 1], true)], 330, {
      beside: 420,
      max: 160,
      min: 150,
    })
    expect(wrapped.groups.map(({ beside }) => beside)).toEqual([false, false])
  })
})

describe('fitMaterials', () => {
  it('总高放得下够大的图就用第一个上限，放不下才依次放宽', () => {
    const groups = [group([1, 1, 1]), group([0.5625, 0.5625])]
    const roomy = fitMaterials(groups, 900, { enough: 100, heights: [180, 400], max: 176 })
    expect(roomy.height).toBeLessThanOrEqual(180)
    expect(roomy.tile).toBeGreaterThanOrEqual(100)

    const tight = fitMaterials(groups, 300, { enough: 100, heights: [120, 400], max: 176 })
    expect(tight.height).toBeGreaterThan(120)
    expect(tight.height).toBeLessThanOrEqual(400)
  })

  it('怎么都放不下时仍给出一个排法', () => {
    const layout = fitMaterials([group(Array.from({ length: 16 }, () => 2))], 200, {
      enough: 100,
      heights: [60],
      max: 140,
    })
    expect(layout.groups).toHaveLength(1)
    expect(layout.tile).toBeGreaterThan(0)
  })
})
