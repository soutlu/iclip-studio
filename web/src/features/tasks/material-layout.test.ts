import { describe, expect, it } from 'vitest'
import { fitMaterials, type MaterialLayout, type MaterialSection } from './material-layout'

/** 一款：每个颜色一组，值是各图的宽高比。 */
const style = (...colors: number[][]): MaterialSection => ({
  groups: colors.map((ratios) => ({ labelWidth: 40, ratios })),
  headingWidth: 80,
})

const squares = (count: number) => Array.from({ length: count }, () => 1)

/** 各款的颜色是否都排在一行里：块的宽等于各组并排的宽，图比标题窄时等于标题的宽。 */
const wholeStyles = ({ sections }: MaterialLayout) =>
  sections.every(({ groups, width }) => {
    const row = groups.reduce((sum, each) => sum + each, 16 * (groups.length - 1))
    return Math.abs(width - Math.max(80, row)) < 1
  })

describe('fitMaterials', () => {
  it('图少时用最大的格子，地方再大也不继续放大', () => {
    const layout = fitMaterials([style([1, 0.75])], 1200, 900)
    expect(layout.tile).toBe(160)
    expect(layout.width).toBe(160 + 8 + 120)
  })

  it('几款放得进一行就并排，放不下时整款换行，同款的颜色不拆开', () => {
    const styles = [style([1], [1], [1]), style([1], [1]), style([0.5625])]
    const oneLine = fitMaterials(styles, 900, 204)
    expect(wholeStyles(oneLine)).toBe(true)
    expect(oneLine.height).toBeLessThan(2 * oneLine.tile)

    const wrapped = fitMaterials(styles, 420, 204)
    expect(wholeStyles(wrapped)).toBe(true)
    expect(wrapped.height).toBeGreaterThan(2 * wrapped.tile)
    expect(wrapped.width).toBeLessThanOrEqual(420)
  })

  it('一款差一点放不下一行时，缩小图片而不是拆成两行', () => {
    const colors = squares(6).map((ratio) => [ratio])
    const layout = fitMaterials([style(...colors)], 480, 204)
    expect(layout.tile).toBeLessThan(72)
    expect(wholeStyles(layout)).toBe(true)
    expect(layout.width).toBeLessThanOrEqual(480)
  })

  it('一款的图多到一行放不下时在款内折行，不超出宽度', () => {
    const layout = fitMaterials([style(squares(16)), style([1])], 640, 240)
    expect(layout.width).toBeLessThanOrEqual(640)
    expect(layout.sections[0]?.groups[0]).toBeLessThanOrEqual(640)
    expect(layout.height).toBeGreaterThan(2 * layout.tile)
  })

  it('给的高放不下时往下多占，不把图缩得看不清', () => {
    const styles = Array.from({ length: 12 }, () => style([1]))
    const layout = fitMaterials(styles, 600, 120)
    expect(layout.height).toBeGreaterThan(120)
    expect(layout.tile).toBeGreaterThanOrEqual(72)
  })

  it('怎么都放不进时仍给出一个排法', () => {
    const layout = fitMaterials([style(Array.from({ length: 16 }, () => 3))], 100, 60)
    expect(layout.sections).toHaveLength(1)
    expect(layout.tile).toBeGreaterThan(0)
  })
})
