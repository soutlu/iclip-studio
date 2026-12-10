const COLUMNS = 3

// 格子 p-1.5：左右（上下）内边距之和，图与图之间因此留 12px
const TILE_PADDING = 12

const MIN_RATIO = 0.5
const MAX_RATIO = 2

/** 宽高比限制在 1:2 到 2:1 之间，极端长图不撑坏版面。 */
export const clampRatio = (ratio: number) => Math.min(MAX_RATIO, Math.max(MIN_RATIO, ratio))

export type MasonryBox = {
  readonly left: number
  readonly top: number
  readonly width: number
  readonly height: number
}

/** 三列瀑布流：按顺序把每张放进当前最短的列；格子宽为列宽，高为图片框按比例算出的高加上下内边距。 */
export const masonryLayout = (ratios: readonly number[], width: number) => {
  const column = width / COLUMNS
  const inner = Math.max(0, column - TILE_PADDING)
  const heights: number[] = Array.from({ length: COLUMNS }, () => 0)
  const boxes = ratios.map((ratio): MasonryBox => {
    const index = heights.indexOf(Math.min(...heights))
    const top = heights[index] ?? 0
    const height = inner / clampRatio(ratio) + TILE_PADDING
    heights[index] = top + height
    return { height, left: index * column, top, width: column }
  })
  return { boxes, height: Math.max(...heights) }
}
