import { useEffect, useRef, useState } from 'react'
import { errorMessageOf } from '@/shared/api/client'
import { toast } from '@/shared/ui/toast'
import { MAX_PRODUCT_IMAGES } from '../task-form'
import { useReplaceTaskProductImages, type Task } from '../tasks.api'
import { useProductImageQueue, type ProductImageSlot } from './use-product-image-queue'

type Drafts = ReadonlyMap<number, readonly string[]>

/** 制作人在详情里改图时，图墙要用的东西；按商品位置取。 */
export type ProductImageEditing = {
  imagesOf: (position: number) => readonly string[]
  change: (position: number, urls: readonly string[]) => void
  slot: (position: number) => ProductImageSlot
}

/** 底部动作条要用的保存状态。 */
export type ProductImageSaving = {
  /** 有没保存的改动，或有图正在添加：此时「开始创作」会带上旧图，不能用。 */
  pending: boolean
  /** 有图正在上传或转存，不能保存。 */
  busy: boolean
  saving: boolean
  save: () => Promise<void>
}

const sameList = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((url, index) => url === b[index])

/**
 * 进行中需求单的制作人改产品图：改动先只存在前端，点「保存产品图」时每个改过的款各发一次整组 PUT。
 * 放在详情层（换单时随详情一起重来，切页签不丢）；`enabled` 为假（不是制作人、单已不在进行中）时只读，
 * 留着的改动也不再算数。
 */
export function useProductImageDrafts(task: Task, enabled: boolean) {
  const [drafts, setDrafts] = useState<Drafts>(() => new Map())
  const [saving, setSaving] = useState(false)
  const replace = useReplaceTaskProductImages()
  // 上传、转存回来时按最新的服务器值接上，不能用发起那一刻的
  const productsRef = useRef(task.products)
  useEffect(() => {
    productsRef.current = task.products
  }, [task.products])

  const serverOf = (position: number) => productsRef.current[position]?.imageUrls ?? []
  const update = (position: number, next: (urls: readonly string[]) => readonly string[]) =>
    setDrafts((prev) => {
      const urls = next(prev.get(position) ?? serverOf(position))
      const map = new Map(prev)
      if (sameList(urls, serverOf(position))) map.delete(position)
      else map.set(position, urls)
      return map
    })
  const imagesOf = (position: number) =>
    drafts.get(position) ?? task.products[position]?.imageUrls ?? []

  const queue = useProductImageQueue<number>({
    append: (position, url) =>
      update(position, (urls) =>
        urls.includes(url) || urls.length >= MAX_PRODUCT_IMAGES ? urls : [...urls, url],
      ),
    imagesOf,
    remove: (position, url) => update(position, (urls) => urls.filter((each) => each !== url)),
  })

  const save = async () => {
    if (saving || queue.busy) return
    setSaving(true)
    try {
      for (const [position, imageUrls] of [...drafts].sort(([a], [b]) => a - b)) {
        await replace.mutateAsync({ imageUrls: [...imageUrls], position, taskId: task.id })
        // 只清掉发出去的那一版；保存期间又改过的留着
        setDrafts((prev) => {
          if (prev.get(position) !== imageUrls) return prev
          const map = new Map(prev)
          map.delete(position)
          return map
        })
      }
      toast.success('已保存产品图')
    } catch (cause) {
      // 失败的款和还没发的款都留着本地改动，可以再点保存
      toast.error(errorMessageOf(cause, '保存产品图失败'))
    } finally {
      setSaving(false)
    }
  }

  const editing: ProductImageEditing | null = enabled
    ? {
        change: (position, urls) => update(position, () => urls),
        imagesOf,
        slot: queue.slot,
      }
    : null
  const saveState: ProductImageSaving = {
    busy: enabled && queue.busy,
    pending: enabled && (drafts.size > 0 || queue.busy),
    save,
    saving,
  }
  return { editing, saveState }
}
