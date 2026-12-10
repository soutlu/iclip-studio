import { Icon } from '@/shared/icons'

/**
 * 压在图片格子右上角的 ✓：表示这张图已插入正文。放在 `relative` 的格子里；
 * 黑底白勾加细白边，浅色深色一个样子，深色图上也分得开。
 */
export function CheckBadge() {
  return (
    <span
      aria-hidden
      className="pointer-events-none absolute top-2.5 right-2.5 grid size-5 place-items-center rounded-full bg-scrim text-on-scrim ring-1 ring-on-scrim"
    >
      <Icon decorative name="check" size="xs" />
    </span>
  )
}
