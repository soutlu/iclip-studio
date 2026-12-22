export const PLACEHOLDER_VIDEO_RATIO = 9 / 16

/** 缩略图从小到大的档位；数字越大图越大，每行越少。 */
export const THUMB_SIZE = { default: 6, max: 8, min: 3 } as const

// 默认档位在这个宽度下每行 5 张
const BASE_WIDTH = 1112

export const columnCountFor = (width: number, thumbSize: number): number => {
  const wanted = (THUMB_SIZE.max + THUMB_SIZE.min - thumbSize) * (width / BASE_WIDTH) ** 0.82
  return Math.min(12, Math.max(2, Math.round(wanted)))
}

export const columnGapFor = (width: number): number => (width < 640 ? 12 : 16)

// 卡片正文：标题一行加署名一行；搜索命中时署名换成两行命中的句子
const CAPTION_HEIGHT = 46
const HIT_CAPTION_HEIGHT = 62

export const cardHeightFor = (columnWidth: number, ratio: number, hit: boolean): number =>
  columnWidth / ratio + (hit ? HIT_CAPTION_HEIGHT : CAPTION_HEIGHT)

// 画幅只能等封面读出来才知道的视频，读过一次就记住，卡片滚出去再回来时不再跳
const measuredRatios = new Map<string, number>()

export const measuredRatioOf = (videoUrl: string): number | undefined =>
  measuredRatios.get(videoUrl)

export const rememberRatio = (videoUrl: string, ratio: number): void => {
  measuredRatios.set(videoUrl, ratio)
}

const SNAPSHOT_WIDTHS = [240, 360, 480, 640, 720] as const

export const snapshotWidthFor = (cssWidth: number, pixelRatio: number): number => {
  const wanted = cssWidth * Math.min(pixelRatio, 2)
  return SNAPSHOT_WIDTHS.find((width) => width >= wanted) ?? SNAPSHOT_WIDTHS.at(-1) ?? 720
}
