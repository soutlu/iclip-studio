import { useEffect, useRef, useState } from 'react'
import { errorMessageOf } from '@/shared/api/client'
import { uploadMediaFile } from '@/shared/api/media-upload'
import { mintUuid } from '@/shared/lib/uuid'
import { toast } from '@/shared/ui/toast'
import { MAX_PRODUCT_IMAGES, MAX_REFERENCE_URLS } from '../task-form'
import { useReplaceTaskProductImages, useReplaceTaskReferences, type Task } from '../tasks.api'
import { useProductImageQueue, type ProductImageSlot } from './use-product-image-queue'
import { useSerialSave } from './use-serial-save'

export type TaskReference = Task['references'][number]

/** 面板里的一条参考视频；刚加上、服务器还没答复时没有 `reference`。 */
export type ReferenceItem = { url: string; reference: TaskReference | null }

/** 正在上传的参考视频，`progress` 为 0–1。 */
export type ReferenceUpload = { key: string; name: string; progress: number }

/** 制作人整理素材：每一处改动立即保存。 */
export type MaterialEditing = {
  changeImages: (position: number, urls: readonly string[]) => void
  slot: (position: number) => ProductImageSlot
  changeReferences: (urls: readonly string[]) => void
  uploadReferences: (files: readonly File[]) => void
  uploads: readonly ReferenceUpload[]
  /** 最近一次添加参考视频失败的原因。 */
  referenceError: string | null
}

const REFERENCES = 'references'

/**
 * 面板里的产品图与参考视频。`enabled`（进行中需求单的制作人）时能加、能删、能调顺序，每次改动按款、按参考视频
 * 整组保存；`busy` 为真时还有改动没存完。放在面板这一层，收起面板后没存完的照常存完。
 */
export function useTaskMaterials(task: Task, enabled: boolean) {
  const replaceImages = useReplaceTaskProductImages()
  const replaceReferences = useReplaceTaskReferences()
  // 保存的答复比查询缓存通知到这里早一步，先用答复里的，免得闪回旧内容
  const [saved, setSaved] = useState(task)
  const server = Date.parse(saved.updatedAt) > Date.parse(task.updatedAt) ? saved : task
  // 上传、转存回来时按最新的服务器值接上，不能用发起那一刻的
  const serverRef = useRef(server)
  useEffect(() => {
    serverRef.current = server
  }, [server])
  const accept = (answer: Task) => {
    serverRef.current = answer
    setSaved(answer)
  }

  const images = useSerialSave<number, readonly string[]>({
    onError: (cause) => toast.error(errorMessageOf(cause, '保存产品图失败')),
    save: async (position, urls) =>
      accept(await replaceImages.mutateAsync({ imageUrls: [...urls], position, taskId: task.id })),
  })
  const references = useSerialSave<typeof REFERENCES, readonly string[]>({
    onError: (cause) => toast.error(errorMessageOf(cause, '保存参考视频失败')),
    save: async (_key, urls) =>
      accept(await replaceReferences.mutateAsync({ referenceUrls: [...urls], taskId: task.id })),
  })

  const latestImages = (position: number) =>
    images.latest(position) ?? serverRef.current.products[position]?.imageUrls ?? []
  const latestReferences = () => references.latest(REFERENCES) ?? serverRef.current.referenceUrls
  const imagesOf = (position: number) =>
    images.pending.get(position) ?? server.products[position]?.imageUrls ?? []
  const queue = useProductImageQueue<number>({
    append: (position, url) => {
      const urls = latestImages(position)
      if (urls.includes(url) || urls.length >= MAX_PRODUCT_IMAGES) return
      images.change(position, [...urls, url])
    },
    imagesOf,
    remove: (position, url) =>
      images.change(
        position,
        latestImages(position).filter((each) => each !== url),
      ),
  })

  const [uploads, setUploads] = useState<readonly ReferenceUpload[]>([])
  const [referenceError, setReferenceError] = useState<string | null>(null)
  const uploadReferences = (files: readonly File[]) => {
    const room = MAX_REFERENCE_URLS - latestReferences().length - uploads.length
    if (files.length > room) {
      setReferenceError(`最多 ${MAX_REFERENCE_URLS} 条参考视频，还可添加 ${Math.max(room, 0)} 条`)
      return
    }
    setReferenceError(null)
    for (const file of files) {
      const key = mintUuid()
      setUploads((prev) => [...prev, { key, name: file.name, progress: 0 }])
      void uploadMediaFile(file, 'video', {
        onProgress: (progress) =>
          setUploads((prev) =>
            prev.map((each) => (each.key === key ? { ...each, progress } : each)),
          ),
      })
        .then(
          ({ url }) => references.change(REFERENCES, [...latestReferences(), url]),
          (cause: unknown) =>
            setReferenceError(`${file.name}：${errorMessageOf(cause, '上传失败')}`),
        )
        .finally(() => setUploads((prev) => prev.filter((each) => each.key !== key)))
    }
  }

  const shownReferences = (references.pending.get(REFERENCES) ?? server.referenceUrls).map(
    (url): ReferenceItem => ({
      reference:
        server.references.find((each) => each.url === url || each.sourceUrl === url) ?? null,
      url,
    }),
  )
  const editing: MaterialEditing | null = enabled
    ? {
        changeImages: images.change,
        changeReferences: (urls) => references.change(REFERENCES, urls),
        referenceError,
        slot: queue.slot,
        uploadReferences,
        uploads,
      }
    : null
  return {
    busy:
      images.pending.size > 0 || references.pending.size > 0 || queue.busy || uploads.length > 0,
    editing,
    imagesOf,
    references: shownReferences,
  }
}

export type TaskMaterials = ReturnType<typeof useTaskMaterials>
