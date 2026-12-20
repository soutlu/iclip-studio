import type { App } from '@modelcontextprotocol/ext-apps/react'
import { createContext, use } from 'react'
import type { LightboxGallery, LightboxMedia } from '@/shared/ui/media-lightbox'

/** 卡片里各处要用到的宿主能力，由 `CardRuntimeProvider` 提供。 */
export type CardRuntime = {
  app: App
  /** 宿主支持全屏显示时才能放大看图、看视频。 */
  canExpand: boolean
  /** 先请宿主切到全屏，切过去了再打开放大层。 */
  expand: (media: LightboxMedia | LightboxGallery) => void
  /** 宿主能替卡片打开外部链接；不能时只显示可选中的地址。 */
  canOpenLinks: boolean
  openLink: (url: string) => void
  /** 记下一张单的最新操作结果，并把整张卡片的汇总同步给模型。 */
  recordResult: (number: number, line: string) => void
  /** 一张单某一版没提交的修改意见，没有时为空串。 */
  feedbackOf: (number: number, version: number) => string
  /** 记下一张单某一版没提交的修改意见（只在内存里）；传空串即清掉。 */
  keepFeedback: (number: number, version: number, text: string) => void
}

export const CardRuntimeContext = createContext<CardRuntime | null>(null)

export function useCardRuntime(): CardRuntime {
  const runtime = use(CardRuntimeContext)
  if (runtime === null) throw new Error('卡片组件须放在 CardRuntimeProvider 里')
  return runtime
}
