import { BufferingOverlay } from '@/shared/ui/media-buffering/buffering-overlay'

/** 卡片里的缓冲提示：只转圈，不带场记板动画。 */
export function MediaBuffering({ compact = false }: { compact?: boolean }) {
  return <BufferingOverlay compact={compact} />
}
