import { useState } from 'react'
import { videoSnapshotUrl } from '@/shared/lib/media-url'
import { LANDSCAPE_RATIO, PORTRAIT_RATIO, type MediaRatios } from '../media-ratios'
import { nextVersionOf, type Task, type TaskDelivery } from '../tasks.api'
import type { DeliveryUpload } from './delivery-uploads'

const POSTER_WIDTH = 720

/** 面板左边能看的一版：刚选好、还没提交的视频，或交付过的某一版。 */
export type DeliveryView =
  | { id: 'upload'; version: number; upload: DeliveryUpload }
  | {
      id: string
      version: number
      upload: null
      delivery: TaskDelivery
      poster: string | undefined
    }

const UPLOAD = 'upload'

/**
 * 面板左边的交付视频：各版从新到旧，刚选好的排最前；默认看最前面的一版，多出一版时回到最前。一版都没有时
 * `current` 为 null。`ratio` 是当前这一版的宽高比。
 */
export function useDeliveryStage(task: Task, upload: DeliveryUpload | null, ratios: MediaRatios) {
  const [picked, setPicked] = useState<{ id: string; among: string } | null>(null)
  const views: DeliveryView[] = [
    ...(upload === null
      ? []
      : [{ id: UPLOAD, upload, version: nextVersionOf(task) } satisfies DeliveryView]),
    ...task.deliveries.toReversed().map((delivery): DeliveryView => ({
      delivery,
      id: delivery.id,
      poster:
        delivery.video === null ? undefined : videoSnapshotUrl(delivery.video.url, POSTER_WIDTH),
      upload: null,
      version: delivery.version,
    })),
  ]
  const among = views.map(({ id }) => id).join()
  const current =
    (picked?.among === among ? views.find(({ id }) => id === picked.id) : undefined) ??
    views[0] ??
    null
  const ratio =
    current === null
      ? null
      : current.upload !== null
        ? (current.upload.ratio ?? PORTRAIT_RATIO)
        : current.delivery.video === null
          ? LANDSCAPE_RATIO
          : ratios.ratioOf(current.poster, PORTRAIT_RATIO)
  return { current, pick: (id: string) => setPicked({ among, id }), ratio, views }
}

export type DeliveryStage = ReturnType<typeof useDeliveryStage>
