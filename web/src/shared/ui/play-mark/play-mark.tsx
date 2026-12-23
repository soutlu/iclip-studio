import { Icon } from '@/shared/icons'
import { cn } from '@/shared/lib/utils'

/** 压在格子正中的圆形标记，所在的格子须是相对定位；大小另给。 */
export const CENTER_MARK =
  'absolute inset-0 m-auto grid place-items-center rounded-full bg-surface-container-lowest/90 text-on-surface'

/** 压在画面正中的圆形播放钮；`className` 给大小。 */
export function PlayMark({ className }: { className: string }) {
  return (
    <span className={cn(CENTER_MARK, className)}>
      <Icon decorative name="play" size="sm" />
    </span>
  )
}
