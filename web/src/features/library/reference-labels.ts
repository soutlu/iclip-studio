import { tagNamesOf, type TagIndex } from './library-tags'
import {
  isTaggingBusy,
  type BreakdownError,
  type ReferenceItem,
  type TagError,
} from './references.api'

/** 列表卡片左上角的进度：`queued` 排队、`busy` 进行中、`failed` 失败；拆解没完成时只报拆解。 */
export type ReferenceProgress = { label: string; tone: 'queued' | 'busy' | 'failed' }

export const referenceProgressOf = (
  item: Pick<ReferenceItem, 'breakdownStatus' | 'tagStatus'>,
): ReferenceProgress | null => {
  switch (item.breakdownStatus) {
    case 'pending':
      return { label: '排队中', tone: 'queued' }
    case 'running':
      return { label: '拆解中', tone: 'busy' }
    case 'failed':
      return { label: '拆解失败', tone: 'failed' }
    case 'completed':
      if (isTaggingBusy(item.tagStatus)) return { label: '打标中', tone: 'busy' }
      if (item.tagStatus === 'failed') return { label: '打标失败', tone: 'failed' }
      return null
  }
}

/**
 * 卡片标题：有标签时是标签名；没标签且拆解或打标还在进行时是 `waiting`，`text` 是进度词，
 * 供无障碍名称用，画面上是骨架条；其余是「未标注」。
 */
export const referenceTitleOf = (
  item: Pick<ReferenceItem, 'breakdownStatus' | 'tagIds' | 'tagStatus'>,
  index: TagIndex,
): { text: string; kind: 'tags' | 'waiting' | 'untagged' } => {
  const names = tagNamesOf(index, item.tagIds)
  if (names.length > 0) return { kind: 'tags', text: names.join(' · ') }
  const progress = referenceProgressOf(item)
  if (progress !== null && progress.tone !== 'failed')
    return { kind: 'waiting', text: progress.label }
  return { kind: 'untagged', text: '未标注' }
}

const BREAKDOWN_FAILURE_REASONS: Record<BreakdownError, string> = {
  model_call_failed: '服务连接失败',
  model_failed: '模型未能拆解',
  model_unavailable: '没启用拆解模型',
  timeout: '超时',
  video_unreadable: '视频读取失败',
}

/** 拆解失败的短原因，跟在卡片头「拆解失败」后面；没有错误码时不给原因。 */
export const breakdownFailureReasonOf = (errorCode: BreakdownError | null): string | null =>
  errorCode === null ? null : BREAKDOWN_FAILURE_REASONS[errorCode]

const TAG_FAILURE_REASONS: Record<TagError, string> = {
  model_call_failed: '服务连接失败',
  model_failed: '模型未能完成',
  model_unavailable: '没启用打标模型',
  no_source_text: '暂无可读的拆解',
  timeout: '超时',
}

export type TagLibrary = 'references' | 'hit-cases'

/** 打标失败的短原因；爆款素材按所在对话的新片执行方案打标，没有原文时说法不同。 */
export const tagFailureReasonOf = (
  tagError: TagError | null,
  library: TagLibrary,
): string | null =>
  tagError === null
    ? null
    : tagError === 'no_source_text' && library === 'hit-cases'
      ? '对话里没有新片执行方案'
      : TAG_FAILURE_REASONS[tagError]
