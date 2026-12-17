import { useRef, useState } from 'react'
import { errorMessageOf } from '@/shared/api/client'
import { uploadMediaFile } from '@/shared/api/media-upload'

export const MAX_DELIVERY_VIDEOS = 10

/** 交付弹窗里的一个视频：上传中带进度（0–1），传完带上传 id 与地址，失败带原因。 */
export type DeliveryUpload = {
  key: number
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
 */
const readVideoDurationMs = (file: File): Promise<number | null> =>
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

/**
 * 交付弹窗的视频上传：选进来立即直传，各自显示进度；最多 `MAX_DELIVERY_VIDEOS` 个，多出的不加并给出提示。
 * 直传不能中途取消，移除上传中的视频只是不再显示它，传完的结果直接丢掉。
 */
export function useDeliveryUploads() {
  const [items, setItems] = useState<readonly DeliveryUpload[]>([])
  const [overflow, setOverflow] = useState(false)
  const nextKeyRef = useRef(0)

  const patch = (key: number, change: (item: DeliveryUpload) => DeliveryUpload) =>
    setItems((prev) => prev.map((item) => (item.key === key ? change(item) : item)))

  const start = (key: number, file: File) => {
    void uploadMediaFile(file, 'video', {
      onProgress: (progress) =>
        patch(key, (item) => (item.state === 'uploading' ? { ...item, progress } : item)),
    }).then(
      ({ uploadId, url }) =>
        patch(key, (item) => ({ ...item, progress: 1, state: 'done', uploadId, url })),
      (cause: unknown) =>
        patch(key, (item) => ({
          ...item,
          error: errorMessageOf(cause, '上传失败'),
          state: 'failed',
        })),
    )
    void readVideoDurationMs(file).then((durationMs) => {
      if (durationMs !== null) patch(key, (item) => ({ ...item, durationMs }))
    })
  }

  const add = (files: readonly File[]) => {
    if (files.length === 0) return
    const taken = files.slice(0, Math.max(MAX_DELIVERY_VIDEOS - items.length, 0))
    setOverflow(taken.length < files.length)
    const added = taken.map((file): [DeliveryUpload, File] => {
      nextKeyRef.current += 1
      return [
        {
          durationMs: null,
          key: nextKeyRef.current,
          name: file.name,
          progress: 0,
          sizeBytes: file.size,
          state: 'uploading',
        },
        file,
      ]
    })
    setItems((prev) => [...prev, ...added.map(([item]) => item)])
    for (const [item, file] of added) start(item.key, file)
  }

  const remove = (key: number) => {
    setOverflow(false)
    setItems((prev) => prev.filter((item) => item.key !== key))
  }

  return {
    add,
    /** 已满，不能再加。 */
    full: items.length >= MAX_DELIVERY_VIDEOS,
    items,
    /** 上一次选的文件超出上限，多出的没加进来。 */
    overflow,
    remove,
  }
}
