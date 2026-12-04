import { aspectOf } from '@/shared/lib/aspect-ratio'
import type { LibraryVideo } from './library.api'

export const columnCountFor = (width: number): number => {
  if (width >= 1380) return 5
  if (width >= 1060) return 4
  if (width >= 700) return 3
  return 2
}

export const columnGapFor = (width: number): number => (width < 700 ? 10 : 16)

// 卡片正文是标题加一行署名：标题一行时高 56px，两行时再多一行行高（20px）。最多两行的卡片取两者之间估。
const CARD_BODY_HEIGHT = 68
const ONE_LINE_CARD_BODY_HEIGHT = 56

export const cardHeightFor = (video: Pick<LibraryVideo, 'take'>, columnWidth: number): number => {
  const { w, h } = aspectOf(video.take.aspectRatio)
  return (columnWidth * h) / w + CARD_BODY_HEIGHT
}

export const PLACEHOLDER_VIDEO_RATIO = 9 / 16

export const placeholderCardHeightFor = (columnWidth: number): number =>
  columnWidth / PLACEHOLDER_VIDEO_RATIO + CARD_BODY_HEIGHT

/** 参考视频卡：标题固定一行。 */
export const referenceCardHeightFor = (columnWidth: number): number =>
  columnWidth / PLACEHOLDER_VIDEO_RATIO + ONE_LINE_CARD_BODY_HEIGHT

const SNAPSHOT_WIDTHS = [240, 360, 480, 640, 720] as const

export const snapshotWidthFor = (cssWidth: number, pixelRatio: number): number => {
  const wanted = cssWidth * Math.min(pixelRatio, 2)
  return SNAPSHOT_WIDTHS.find((width) => width >= wanted) ?? SNAPSHOT_WIDTHS.at(-1) ?? 720
}
