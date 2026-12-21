import type { ReactNode } from 'react'
import { Icon } from '@/shared/icons'
import { cn } from '@/shared/lib/utils'

type BufferingOverlayProps = {
  compact: boolean
  /** 底块上的内容已经画出来：底块换成实心卡片，不再转圈。 */
  drawn?: boolean
  children?: ReactNode
}

/** 缓冲提示的外框：盖在播放区上的状态容器、居中的底块，内容画出来之前转圈。 */
export function BufferingOverlay({ compact, drawn = false, children }: BufferingOverlayProps) {
  return (
    <div
      aria-label="正在缓冲"
      className="pointer-events-none absolute inset-0 z-(--z-local-2) grid animate-in place-items-center text-on-scrim delay-300 duration-(--dur-m) fill-mode-backwards fade-in"
      role="status"
    >
      <span
        className={cn(
          'grid place-items-center *:col-start-1 *:row-start-1',
          compact ? 'p-1' : 'p-2',
          drawn ? 'rounded-md bg-on-scrim shadow-1' : 'rounded-full bg-scrim/32',
        )}
      >
        {children}
        {drawn ? null : (
          <Icon className="animate-spin" decorative name="spinner" size={compact ? 'lg' : 'xl'} />
        )}
      </span>
    </div>
  )
}
