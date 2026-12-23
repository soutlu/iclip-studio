import { useQuery } from '@tanstack/react-query'
import { apiFetch } from './client'
import type { VideoModelsOut } from './generated/types.gen'
import { zVideoModelsOut } from './generated/zod.gen'

/** 调用者所在组能用的视频模型（`GET /generations/video-models`）的查询键；改了组的分配后须使其失效。 */
export const VIDEO_MODELS_QUERY_KEY = ['generations', 'video-models'] as const

/** 调用者所在组能用的视频模型。 */
export const useVideoModels = () =>
  useQuery({
    queryFn: ({ signal }) =>
      apiFetch('/generations/video-models', zVideoModelsOut, {
        fallbackErrorMessage: '读取视频模型失败',
        signal,
      }),
    queryKey: VIDEO_MODELS_QUERY_KEY,
    staleTime: Infinity,
  })

/** `unassigned`：读到了，但所在组还没有分配视频模型（`default` 为 `null`）。 */
export type VideoModelsStatus = 'loading' | 'ready' | 'unavailable' | 'unassigned'

export const videoModelsStatusOf = (query: {
  isError: boolean
  data: VideoModelsOut | undefined
}): VideoModelsStatus =>
  query.isError
    ? 'unavailable'
    : query.data === undefined
      ? 'loading'
      : query.data.default === null
        ? 'unassigned'
        : 'ready'

export const UNASSIGNED_MODELS_TEXT = '所在组还没有分配视频模型，请联系管理员'

/** 模型还不能选时，模型键上的文字。 */
export const MODELS_PENDING_TEXT: Record<Exclude<VideoModelsStatus, 'ready'>, string> = {
  loading: '正在读取视频模型',
  unavailable: '视频模型读取失败',
  unassigned: '无可用模型',
}
