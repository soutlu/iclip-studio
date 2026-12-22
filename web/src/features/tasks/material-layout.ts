/** 展开面板里的一组素材：一款产品的图，或全部参考视频。 */
export type MaterialGroup = {
  /** 各格的宽高比（宽 / 高）。 */
  ratios: readonly number[]
  /** 图下面那两行字占的宽。 */
  labelWidth: number
  /** 与前一组是同一款的另一个颜色，挨得近一些。 */
  joined: boolean
}

export type MaterialLayout = {
  /** 每一格的高，全部一样；宽由各自的比例定，图不裁切。 */
  tile: number
  /** 整块实际占的宽与高。 */
  width: number
  height: number
  /** 各组里格子折行的宽，以及这一组是不是紧挨着同款的前一组（换到新一行的不算）。 */
  groups: readonly { width: number; beside: boolean }[]
}

export const TILE_GAP = 8
export const GROUP_GAP = 28
export const JOINED_GAP = 16
export const LINE_GAP = 16
/** 格子下面的款号与颜色两行，含与图的间距。 */
export const LABEL_HEIGHT = 40

const MIN_TILE = 56
const STEP = 2
// 一组最多折成几行；组数多时不折，各占一行里的一段
const MAX_FOLDS = 3
const MANY_GROUPS = 6

type Lines = { count: number; widest: number; first: number }

const foldInto = (widths: readonly number[], limit: number): Lines => {
  let count = 1
  let x = 0
  let widest = 0
  let first = 0
  for (const width of widths) {
    if (x > 0 && x + TILE_GAP + width > limit + 0.5) {
      if (count === 1) first = x
      count += 1
      x = width
    } else x += (x > 0 ? TILE_GAP : 0) + width
    widest = Math.max(widest, x)
  }
  return { count, first: count === 1 ? x : first, widest }
}

/** 一组折成至多 `folds` 行时的样子：在行数够用、第一行最满的前提下尽量窄。 */
const foldGroup = (widths: readonly number[], folds: number): Lines => {
  const allowed = Math.min(folds, Math.ceil(widths.length / 2))
  const total = widths.reduce((sum, width) => sum + width, 0) + TILE_GAP * (widths.length - 1)
  let limit = Math.max(...widths, total / allowed)
  let lines = foldInto(widths, limit)
  while (lines.count > allowed || lines.first < lines.widest - 0.5) {
    limit += 4
    lines = foldInto(widths, limit)
  }
  return lines
}

type Placed = MaterialLayout & { extraLines: number }

/** 格子高 `tile` 时把各组排进 `limit` 宽；有一组单独就放不下时为 null。`folds` 为 null 时放不下就在组里折行。 */
const place = (
  groups: readonly MaterialGroup[],
  limit: number,
  tile: number,
  folds: number | null,
): Placed | null => {
  const placed: { width: number; beside: boolean }[] = []
  let x = 0
  let top = 0
  let lineHeight = 0
  let width = 0
  let extraLines = 0
  for (const { joined, labelWidth, ratios } of groups) {
    const widths = ratios.map((ratio) => ratio * tile)
    const lines = folds === null ? foldInto(widths, limit) : foldGroup(widths, folds)
    if (folds !== null && lines.widest > limit + 0.5) return null
    const own = Math.max(lines.widest, labelWidth)
    const gap = joined ? JOINED_GAP : GROUP_GAP
    const wraps = x > 0 && x + gap + own > limit + 0.5
    if (wraps) {
      top += lineHeight + LINE_GAP
      x = 0
      lineHeight = 0
    }
    placed.push({ beside: joined && x > 0, width: lines.widest })
    x += (x > 0 ? gap : 0) + own
    lineHeight = Math.max(
      lineHeight,
      LABEL_HEIGHT + lines.count * tile + TILE_GAP * (lines.count - 1),
    )
    width = Math.max(width, x)
    extraLines += lines.count - 1
  }
  return { extraLines, groups: placed, height: top + lineHeight, tile, width }
}

const foldChoices = (groups: readonly MaterialGroup[]) =>
  Array.from({ length: groups.length > MANY_GROUPS ? 1 : MAX_FOLDS }, (_, index) => index + 1)

type FitOptions = {
  /** 依次放宽的总高上限，前一个放得下够大的图就不用后一个。 */
  heights: readonly number[]
  /** 格子最高多少。 */
  max: number
  /** 格子到这么高就算够大。 */
  enough: number
}

/** 在给定的宽和总高里，把格子放到能放的最大。 */
export const fitMaterials = (
  groups: readonly MaterialGroup[],
  width: number,
  { enough, heights, max }: FitOptions,
): MaterialLayout => {
  const wanted = Math.min(max, enough)
  let best: Placed | null = null
  for (const height of heights) {
    best = null
    for (const folds of foldChoices(groups)) {
      for (let tile = max; tile >= MIN_TILE && tile > (best?.tile ?? 0); tile -= STEP) {
        const found = place(groups, width, tile, folds)
        if (found === null || found.height > height) continue
        best = found
        break
      }
      if (best !== null && best.tile >= wanted) return best
    }
  }
  const fallback = Math.min(max, 96)
  return (
    best ??
    place(groups, width, fallback, null) ?? { groups: [], height: 0, tile: fallback, width: 0 }
  )
}

type BalanceOptions = {
  /** 旁边那一栏的高。 */
  beside: number
  max: number
  min: number
}

/** 与旁边一栏并排：单行时图尽量大，多行时缩小图，让两栏的高接近。 */
export const balanceMaterials = (
  groups: readonly MaterialGroup[],
  width: number,
  { beside, max, min }: BalanceOptions,
): MaterialLayout => {
  let best: { cost: number; layout: Placed } | null = null
  for (let tile = max; tile >= min; tile -= STEP) {
    for (const folds of foldChoices(groups)) {
      const layout = place(groups, width, tile, folds)
      if (layout === null) continue
      // 比旁边高出一截最难看，留白次之；同样接近时取图大、折行少的
      const cost =
        Math.max(0, layout.height - beside - 32) +
        Math.max(0, beside - layout.height) * 0.4 +
        (max - tile) * 1.5 +
        layout.extraLines * 48
      if (best === null || cost < best.cost) best = { cost, layout }
    }
  }
  return best?.layout ?? fitMaterials(groups, width, { enough: 72, heights: [340, 500], max })
}
