import { useRef, useState } from 'react'
import { fileNameOfUrl } from '@/shared/lib/media-url'
import { toast } from '@/shared/ui/toast'

type SaveOptions = {
  signal?: AbortSignal
  /** 每读到一段调一次，给出已读的字节数。 */
  onProgress?: (loaded: number) => void
}

/** 边读边报进度；内容和类型不变。 */
const withProgress = (response: Response, onProgress: (loaded: number) => void): Response => {
  if (response.body === null) return response
  let loaded = 0
  const counted = response.body.pipeThrough(
    new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
      transform: (chunk, controller) => {
        loaded += chunk.byteLength
        onProgress(loaded)
        controller.enqueue(chunk)
      },
    }),
  )
  return new Response(counted, { headers: response.headers })
}

/** 把一个媒体文件下载到本机，存成 `fileName`；读不到、内容为空或被 `signal` 取消时抛错。 */
export const saveMedia = async (
  url: string,
  fileName: string,
  { onProgress, signal }: SaveOptions = {},
): Promise<void> => {
  const response = await fetch(url, signal === undefined ? {} : { signal })
  if (!response.ok) throw new Error(`Download failed: ${response.status}`)
  const blob = await (
    onProgress === undefined ? response : withProgress(response, onProgress)
  ).blob()
  if (blob.size === 0) throw new Error('Empty download')
  const objectUrl = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  try {
    anchor.href = objectUrl
    anchor.download = fileName
    document.body.append(anchor)
    anchor.click()
  } finally {
    anchor.remove()
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000)
  }
}

/**
 * 下载一个媒体文件，同时只下一个，失败时弹提示。文件名：给了 `saveName` 就用它，否则取地址里的文件名，地址里没有再用
 * `fallbackName`。
 */
export const useMediaDownload = () => {
  const activeRef = useRef(false)
  const [downloading, setDownloading] = useState(false)

  const download = async (
    url: string,
    fallbackName: string,
    saveName?: string,
  ): Promise<boolean> => {
    if (activeRef.current) return false
    activeRef.current = true
    setDownloading(true)
    try {
      await saveMedia(url, saveName ?? (fileNameOfUrl(url) || fallbackName))
      return true
    } catch {
      toast.error('视频下载失败，请重试')
      return false
    } finally {
      activeRef.current = false
      setDownloading(false)
    }
  }

  return { downloading, download }
}
