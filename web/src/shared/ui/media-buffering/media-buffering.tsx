import { Icon } from '@/shared/icons'
import { cn } from '@/shared/lib/utils'
import { BusyRing } from '@/shared/ui/busy-ring'
import { CENTER_MARK } from '@/shared/ui/play-mark'

/**
 * 等数据时盖在播放区上的提示：画面正中的播放钮里转一圈细弧。
 * `compact` 用在封面、播放键这种几十像素的小块上：细弧直接画在小块里，绕着它自己的图标转，颜色也跟它走。
 */
export function MediaBuffering({ compact = false }: { compact?: boolean }) {
  const ring = (
    // 往里收一点：贴着外缘的话，弧线会和外面同色的画面、底色连成一片
    <span className="absolute inset-0.75 rounded-full">
      <BusyRing />
    </span>
  )
  return (
    <div
      aria-label="正在缓冲"
      className={cn(
        'pointer-events-none absolute inset-0 z-(--z-local-2) animate-in delay-300 duration-(--dur-m) fill-mode-backwards fade-in',
        compact && 'rounded-[inherit] bg-scrim/32',
      )}
      role="status"
    >
      {compact ? (
        ring
      ) : (
        <span className={cn(CENTER_MARK, 'size-12')}>
          {ring}
          <Icon className="opacity-50" decorative name="play" size="sm" />
        </span>
      )}
    </div>
  )
}
