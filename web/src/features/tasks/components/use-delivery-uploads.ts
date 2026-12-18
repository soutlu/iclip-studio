import { useRef, useState } from 'react'
import { errorMessageOf } from '@/shared/api/client'
import { uploadMediaFile } from '@/shared/api/media-upload'

/** 交付弹窗里的视频：上传中带进度（0–1），传完带上传 id 与地址，失败带原因。 */
export type DeliveryUpload = {
  name: string
  sizeBytes: number
  /** 浏览器读到的时长；读不到为 null。 */
  durationMs: number | null
  progress: number
} & (
  | { state: 'uploading' }
  | { state: 'done'; uploadId: string; url: string }
  | { state: 'failed'; error: string }
)

/**
 * 读本地视频的时长。格式浏览器不认或环境不支持读元数据时读不到，按规则不显示、不上报，所以这里答 null 而不报错。
 * 交付视频与需求单的参考视频共用。
 */
export const readVideoDurationMs = (file: File): Promise<number | null> =>
  new Promise((resolve) => {
    let objectUrl: string
    try {
      objectUrl = URL.createObjectURL(file)
    } catch {
      resolve(null)
      return
    }
    const video = document.createElement('video')
    const finish = (durationMs: number | null) => {
      video.onloadedmetadata = null
      video.onerror = null
      video.removeAttribute('src')
      video.load()
      URL.revokeObjectURL(objectUrl)
      resolve(durationMs)
    }
    video.preload = 'metadata'
    video.onloadedmetadata = () =>
      finish(Number.isFinite(video.duration) ? Math.round(video.duration * 1000) : null)
    video.onerror = () => finish(null)
    video.src = objectUrl
  })

/** 需求单额外的大小上限（投放平台的要求），超过时不上传，`error` 是给用户看的原因。 */
export type DeliverySizeLimit = { maxBytes: number; error: string }

/**
 * 交付弹窗的视频上传：一次交付一个视频，选进来立即直传并显示进度。一次给了多个文件（拖进来的）时一个都不加，
 * `tooMany` 为真，由弹窗提示。超过 `limit` 的视频直接记为失败，不上传。直传不能中途取消，移除上传中的视频
 * 只是不再显示它，传完的结果直接丢掉。
 */
export function useDeliveryUpload(limit: DeliverySizeLimit | null = null) {
  const [item, setItem] = useState<DeliveryUpload | null>(null)
  const [tooMany, setTooMany] = useState(false)
  // 每选一次换一个序号，移除或重选之后，上一个文件迟到的结果不再写回来
  const currentRef = useRef(0)

  const patch = (turn: number, change: (current: DeliveryUpload) => DeliveryUpload) =>
    setItem((current) =>
      current === null || turn !== currentRef.current ? current : change(current),
    )

  const choose = (files: readonly File[]) => {
    if (files.length === 0) return
    const [file] = files
    if (files.length > 1 || file === undefined) {
      setTooMany(true)
      return
    }
    setTooMany(false)
    currentRef.current += 1
    const turn = currentRef.current
    const chosen = { durationMs: null, name: file.name, progress: 0, sizeBytes: file.size }
    if (limit !== null && file.size > limit.maxBytes) {
      setItem({ ...chosen, error: limit.error, state: 'failed' })
      return
    }
    setItem({ ...chosen, state: 'uploading' })
    void uploadMediaFile(file, 'video', {
      onProgress: (progress) =>
        patch(turn, (current) =>
          current.state === 'uploading' ? { ...current, progress } : current,
        ),
    }).then(
      ({ uploadId, url }) =>
        patch(turn, (current) => ({ ...current, progress: 1, state: 'done', uploadId, url })),
      (cause: unknown) =>
        patch(turn, (current) => ({
          ...current,
          error: errorMessageOf(cause, '上传失败'),
          state: 'failed',
        })),
    )
    void readVideoDurationMs(file).then((durationMs) => {
      if (durationMs !== null) patch(turn, (current) => ({ ...current, durationMs }))
    })
  }

  const remove = () => {
    currentRef.current += 1
    setTooMany(false)
    setItem(null)
  }

  return { choose, item, remove, tooMany }
}
