import type { App } from '@modelcontextprotocol/ext-apps/react'
import { createContext, use } from 'react'
import type { LightboxMedia } from '@/shared/ui/media-lightbox'

/** 卡片里各处要用到的宿主能力，由 `CardRuntimeProvider` 提供。 */
export type CardRuntime = {
  app: App
  /** 宿主支持全屏显示时才能放大看图、看视频。 */
  canExpand: boolean
  expand: (media: LightboxMedia) => void
  /** 宿主能替卡片打开外部链接；不能时只显示可选中的地址。 */
  canOpenLinks: boolean
  openLink: (url: string) => void
  /** 记下一张单的最新操作结果，并把整张卡片的汇总同步给模型。 */
  recordResult: (number: number, line: string) => void
}

export const CardRuntimeContext = createContext<CardRuntime | null>(null)

export function useCardRuntime(): CardRuntime {
  const runtime = use(CardRuntimeContext)
  if (runtime === null) throw new Error('卡片组件须放在 CardRuntimeProvider 里')
  return runtime
}
