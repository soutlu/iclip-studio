import { DEFAULT_VIDEO_GROUP, type VideoAllocation } from './video-model-groups.api'

/** 「视频模型」分区随弹窗存续的状态：左侧选中的组，以及改过、还没保存的各组分配（按组名）。 */
export type VideoModelsDraft = {
  selected: string
  edits: Readonly<Record<string, VideoAllocation>>
}

export const INITIAL_VIDEO_MODELS_DRAFT: VideoModelsDraft = {
  edits: {},
  selected: DEFAULT_VIDEO_GROUP,
}
