import { LANDSCAPE_RATIO, PORTRAIT_RATIO, type MediaRatios } from '@/features/tasks/media-ratios'
import { videoSnapshotUrl } from '@/shared/lib/media-url'
import type { Delivery } from './views'

const POSTER_WIDTH = 720

/** 这一版交付视频的封面；没有视频或取不到截帧时为 undefined。 */
export const posterOf = (delivery: Delivery): string | undefined =>
  delivery.video === null ? undefined : videoSnapshotUrl(delivery.video.url, POSTER_WIDTH)

/** 这一版画面的宽高比；没有视频、只有链接的按横版留位置。 */
export const deliveryRatioOf = (delivery: Delivery, ratios: MediaRatios): number =>
  delivery.video === null ? LANDSCAPE_RATIO : ratios.ratioOf(posterOf(delivery), PORTRAIT_RATIO)
