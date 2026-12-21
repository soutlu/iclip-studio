import type { VideoGenerationIn, VideoModelsOut } from '@/shared/api/generated/types.gen'
import { supportsDirect1080p, supportsResolution } from '@/shared/lib/video-model-support'

const BASE_RESOLUTIONS = ['480p', '720p'] as const

const DIRECT_1080P_RESOLUTIONS = [...BASE_RESOLUTIONS, '1080p'] as const

export type VideoResolution = (typeof DIRECT_1080P_RESOLUTIONS)[number]

/** 出片栏里该模型可选的分辨率：只有能直出 1080p 的模型才有 1080p，模型不出的分辨率不给。 */
export const videoResolutionsOf = (model: string | undefined): readonly VideoResolution[] => {
  const resolutions: readonly VideoResolution[] = supportsDirect1080p(model)
    ? DIRECT_1080P_RESOLUTIONS
    : BASE_RESOLUTIONS
  return resolutions.filter((resolution) => supportsResolution(model, resolution))
}

export const DRAFT_QUALITY = 'draft'

export type VideoQuality = VideoResolution | typeof DRAFT_QUALITY

export const DRAFT_LABEL = '样片'

const DRAFT_RESOLUTION: VideoResolution = '480p'

export type VideoGenerationOptions = {
  model: VideoGenerationIn['model'] | undefined
  quality: VideoQuality
  generateAudio: NonNullable<VideoGenerationIn['generate_audio']>
}

export type VideoChoice = {
  model: string
  resolution: VideoResolution
  generateAudio: boolean
  draft?: true
}

export const DEFAULT_GENERATE_AUDIO = true

export const DEFAULT_VIDEO_RESOLUTION: VideoResolution = '720p'

export type DraftSupport = 'off' | 'unsupported' | 'supported'

export const draftSupportOf = (
  draftModels: readonly string[],
  model: string | undefined,
): DraftSupport =>
  draftModels.length === 0
    ? 'off'
    : model !== undefined && draftModels.includes(model)
      ? 'supported'
      : 'unsupported'

/** 选中的画质在该模型下不可用（不支持样片或没有该分辨率）时回到默认分辨率。 */
export const usableQuality = (
  quality: VideoQuality,
  model: string | undefined,
  support: DraftSupport,
): VideoQuality => {
  const available =
    quality === DRAFT_QUALITY
      ? support === 'supported'
      : videoResolutionsOf(model).includes(quality)
  return available ? quality : DEFAULT_VIDEO_RESOLUTION
}

export const choiceOf = (
  model: string,
  { generateAudio, quality }: Omit<VideoGenerationOptions, 'model'>,
): VideoChoice =>
  quality === DRAFT_QUALITY
    ? { draft: true, generateAudio, model, resolution: DRAFT_RESOLUTION }
    : { generateAudio, model, resolution: quality }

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

/** 出片栏要的模型清单：可选模型、读取状态、当前模型的样片支持，以及菜单说明用到的片段规格与样片模型。 */
export type VideoModels = {
  items: readonly string[]
  status: VideoModelsStatus
  draft: DraftSupport
  clipModels: VideoModelsOut['clipModels']
  draftModels: readonly string[]
}

/** 模型还不能选时，出片栏模型键上的文字。 */
export const MODELS_PENDING_TEXT: Record<Exclude<VideoModelsStatus, 'ready'>, string> = {
  loading: '正在读取视频模型',
  unavailable: '视频模型读取失败',
  unassigned: '无可用模型',
}
