import type { z } from 'zod'
import { ApiError, apiFetch } from '@/shared/api/client'
import {
  zRecordEventTrackingEventsPostResponse,
  type zRecordEventTrackingEventsPostBody,
} from '@/shared/api/generated/zod.gen'

type TrackingEvent = z.input<typeof zRecordEventTrackingEventsPostBody>

const RETRY_DELAYS_MS = [1_000, 4_000]

const worthRetrying = (error: unknown) =>
  error instanceof ApiError && (error.status === 0 || error.status >= 500)

const send = async (event: TrackingEvent, delays: readonly number[]): Promise<void> => {
  try {
    await apiFetch('/tracking/events', zRecordEventTrackingEventsPostResponse, {
      body: event,
      fallbackErrorMessage: '记录下载失败',
      keepalive: true,
      method: 'POST',
    })
  } catch (error) {
    const [delay, ...later] = delays
    if (delay === undefined || !worthRetrying(error)) throw error
    await new Promise((resolve) => window.setTimeout(resolve, delay))
    await send(event, later)
  }
}

/** 记一次视频下载；断网或服务出错时重试两次，仍不成只在控制台留一条，不打扰用户。 */
export const recordVideoDownloaded = (jobId: string): void => {
  send({ jobId, name: 'video.downloaded' }, RETRY_DELAYS_MS).catch((error: unknown) => {
    console.warn('下载埋点没记上', { error, jobId })
  })
}
