import { useReducer } from 'react'

/** 竖版视频的比例，还没量到、或没有画面可量时用它留位置。 */
export const PORTRAIT_RATIO = 9 / 16
export const LANDSCAPE_RATIO = 16 / 9

const known = new Map<string, number>()

/**
 * 图片的宽高比（宽 / 高）。接口不给尺寸，要等图片读到才知道；量过一次就一直记着，再显示同一张时直接用。
 * 还没量到的用 `fallback`。
 */
export function useMediaRatios() {
  const [, refresh] = useReducer((count: number) => count + 1, 0)
  return {
    ratioOf: (src: string | undefined, fallback: number): number =>
      (src === undefined ? undefined : known.get(src)) ?? fallback,
    /** 图片读到时调。 */
    measure: (src: string, { naturalHeight, naturalWidth }: HTMLImageElement) => {
      if (naturalWidth === 0 || naturalHeight === 0 || known.has(src)) return
      known.set(src, naturalWidth / naturalHeight)
      refresh()
    },
  }
}

export type MediaRatios = ReturnType<typeof useMediaRatios>
