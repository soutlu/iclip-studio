import { useState } from 'react'
import { measuredRatioOf } from '../library-layout'

export type VideoMeasure = { ratio: number; seconds: number }

/** 视频的宽高比与时长：读出来之前用墙上封面量到的比例，再没有就用 `fallbackRatio`。 */
export function useVideoMeasure(url: string, fallbackRatio: number) {
  const [measured, setMeasured] = useState<(VideoMeasure & { url: string }) | null>(null)
  const current = measured?.url === url ? measured : null
  return {
    measured: current !== null,
    onMeasured: (measure: VideoMeasure) => setMeasured({ ...measure, url }),
    ratio: current?.ratio ?? measuredRatioOf(url) ?? fallbackRatio,
    seconds: current?.seconds ?? null,
  }
}
