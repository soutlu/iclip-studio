import { useEffect, useRef, useState } from 'react'
import { saveMedia } from '@/shared/api/media-download'
import type { Task } from '../tasks.api'
import type { DeliveryVideo } from './task-delivery-videos'

export type VideoToSave = { task: Task; video: DeliveryVideo }

/** 正在下载：`at` 是现在这一个，`percent` 是这一批的整体进度。 */
type Running = { items: readonly VideoToSave[]; at: number; percent: number }
/** 下完了，有几个没成功；`saved` 是这一批已经存好的个数。 */
type Failed = { items: readonly VideoToSave[]; saved: number }

type VideoDownloadOptions = {
  /** 存好了一个。 */
  onSaved: (taskId: string) => void
  /** 这一批全部存好。 */
  onDone: (count: number) => void
}

/** 批量下载视频：一个一个下，失败的留到最后一起重试；离开页面时停下。 */
export function useVideoDownload({ onDone, onSaved }: VideoDownloadOptions) {
  const [running, setRunning] = useState<Running | null>(null)
  const [failed, setFailed] = useState<Failed | null>(null)
  const controllerRef = useRef<AbortController | null>(null)
  useEffect(() => () => controllerRef.current?.abort(), [])

  const start = async (items: readonly VideoToSave[], savedBefore = 0) => {
    const controller = new AbortController()
    const { signal } = controller
    controllerRef.current = controller
    setFailed(null)
    const missed: VideoToSave[] = []
    let saved = savedBefore
    for (const [at, item] of items.entries()) {
      const { fileName, sizeBytes, url } = item.video
      const onProgress = (loaded: number) => {
        const percent = Math.floor(((at + Math.min(1, loaded / sizeBytes)) / items.length) * 100)
        setRunning((shown) =>
          shown?.at === at && shown.percent === percent ? shown : { at, items, percent },
        )
      }
      onProgress(0)
      try {
        await saveMedia(url, fileName, { onProgress, signal })
        saved += 1
        onSaved(item.task.id)
      } catch {
        if (signal.aborted) break
        missed.push(item)
      }
    }
    setRunning(null)
    if (signal.aborted) return
    if (missed.length > 0) setFailed({ items: missed, saved })
    else onDone(saved)
  }

  return {
    running,
    failed,
    start: (items: readonly VideoToSave[]) => void start(items),
    /** 再下一次没成功的几个。 */
    retry: () => {
      if (failed !== null) void start(failed.items, failed.saved)
    },
    /** 停下；已经存好的不受影响。 */
    stop: () => controllerRef.current?.abort(),
    dismissFailed: () => setFailed(null),
  }
}
