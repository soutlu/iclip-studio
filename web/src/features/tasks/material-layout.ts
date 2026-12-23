/** 一组素材：一款里一个颜色的图，或全部参考视频。 */
export type MaterialGroup = {
  /** 各格的宽高比（宽 / 高）。 */
  ratios: readonly number[]
  /** 图下面那行字占的宽，没有时为 0。 */
  labelWidth: number
}

/** 展开面板里的一块素材：上面一行标题（款号、参考视频），下面是各组。换行时整块一起换。 */
export type MaterialSection = {
  headingWidth: number
  groups: readonly MaterialGroup[]
}

export type MaterialLayout = {
  /** 每一格的高，全部一样；宽由各自的比例定，图不裁切。 */
  tile: number
  /** 整块实际占的宽与高。 */
  width: number
  height: number
  /** 各块的宽，以及块里各组格子折行的宽。 */
  sections: readonly { width: number; groups: readonly number[] }[]
}

const TILE_GAP = 8
const SECTION_GAP = 28
const GROUP_GAP = 16
const LINE_GAP = 16
/** 图上面的标题、图下面的颜色各一行，含与图的间距。 */
const TEXT_HEIGHT = 22

const MAX_TILE = 160
const MIN_TILE = 56
// 图到这么高就算够大，不再为了放大而多占一行
const ENOUGH_TILE = 72
// 为了一款不拆到两行，图可以缩到这么高
const WHOLE_TILE = 64
// 给的高放不下时依次多占这么多
const EXTRA_HEIGHTS = [0, 24, 48, 72, 96, 128, 160, 240, 320, 480, 640]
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

type Placed = MaterialLayout & {
  /** 没有哪一组比可用的宽还宽。 */
  fits: boolean
  /** 每一块都没有拆到两行。 */
  whole: boolean
}

type Box = { width: number; height: number }

/** 依次排开，放不下就换行；每一项的宽都不超过 `limit`。 */
const flow = (boxes: readonly Box[], gap: number, limit: number): Box & { wrapped: boolean } => {
  let x = 0
  let top = 0
  let lineHeight = 0
  let width = 0
  for (const box of boxes) {
    if (x > 0 && x + gap + box.width > limit + 0.5) {
      top += lineHeight + LINE_GAP
      x = 0
      lineHeight = 0
    }
    x += (x > 0 ? gap : 0) + box.width
    lineHeight = Math.max(lineHeight, box.height)
    width = Math.max(width, x)
  }
  return { height: top + lineHeight, width, wrapped: top > 0 }
}

/** 格子高 `tile` 时把各块排进 `limit` 宽。`folds` 是一组最多折成几行，为 null 时放不下就折、不限行数。 */
const place = (
  sections: readonly MaterialSection[],
  limit: number,
  tile: number,
  folds: number | null,
): Placed => {
  const placed: { width: number; groups: number[] }[] = []
  const blocks: Box[] = []
  let fits = true
  let whole = true
  for (const { groups, headingWidth } of sections) {
    const tilesWidths: number[] = []
    const boxes: Box[] = []
    for (const { labelWidth, ratios } of groups) {
      const widths = ratios.map((ratio) => ratio * tile)
      const lines = folds === null ? foldInto(widths, limit) : foldGroup(widths, folds)
      if (lines.widest > limit + 0.5) fits = false
      if (lines.count > 1) whole = false
      tilesWidths.push(lines.widest)
      boxes.push({
        height:
          lines.count * tile + TILE_GAP * (lines.count - 1) + (labelWidth > 0 ? TEXT_HEIGHT : 0),
        width: Math.max(lines.widest, labelWidth),
      })
    }
    const inner = flow(boxes, GROUP_GAP, limit)
    if (inner.wrapped) whole = false
    // 自己折了行的块占满整行，后面的块不插到它旁边
    const width = inner.wrapped ? limit : Math.max(inner.width, headingWidth)
    placed.push({ groups: tilesWidths, width })
    blocks.push({ height: TEXT_HEIGHT + inner.height, width })
  }
  const { height, width } = flow(blocks, SECTION_GAP, limit)
  return { fits, height, sections: placed, tile, whole, width }
}

const foldChoices = (sections: readonly MaterialSection[]) => {
  const count = sections.reduce((sum, { groups }) => sum + groups.length, 0)
  return Array.from({ length: count > MANY_GROUPS ? 1 : MAX_FOLDS }, (_, index) => index + 1)
}

/**
 * 在给定的宽里从上到下排开，格子放到能放的最大。先排进 `height`，放不下够大的图就往下多占一些；一款尽量不拆到两行，
 * 为此可以缩小一点。
 */
export const fitMaterials = (
  sections: readonly MaterialSection[],
  width: number,
  height: number,
): MaterialLayout => {
  const heights = EXTRA_HEIGHTS.map((extra) => height + extra)
  for (const least of [ENOUGH_TILE, WHOLE_TILE]) {
    for (const allowed of heights) {
      for (let tile = MAX_TILE; tile >= least; tile -= STEP) {
        const found = place(sections, width, tile, 1)
        if (found.fits && found.whole && found.height <= allowed) return found
      }
    }
  }
  let best: Placed | null = null
  for (const allowed of heights) {
    best = null
    for (const folds of foldChoices(sections)) {
      for (let tile = MAX_TILE; tile >= MIN_TILE && tile > (best?.tile ?? 0); tile -= STEP) {
        const found = place(sections, width, tile, folds)
        if (!found.fits || found.height > allowed) continue
        best = found
        break
      }
      if (best !== null && best.tile >= ENOUGH_TILE) return best
    }
  }
  return best ?? place(sections, width, ENOUGH_TILE, null)
}
