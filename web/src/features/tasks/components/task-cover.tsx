import { useState } from 'react'
import { Icon } from '@/shared/icons'
import { imageThumbnailUrl } from '@/shared/lib/media-url'
import { cn } from '@/shared/lib/utils'

/** 需求单的方形封面（第一款的封面图），读不到或没有时是图片图标；`className` 改大小。 */
export function TaskCover({ className, url }: { url: string | null; className?: string }) {
  const [failed, setFailed] = useState<string | null>(null)
  return (
    <span
      className={cn(
        'relative grid size-12 shrink-0 place-items-center overflow-hidden rounded-md bg-surface-container-low after:pointer-events-none after:absolute after:inset-0 after:rounded-[inherit] after:inset-ring after:inset-ring-hairline',
        className,
      )}
    >
      {url === null || failed === url ? (
        <Icon className="text-outline-variant" decorative name="image" size="lg" />
      ) : (
        <img
          alt=""
          className="size-full object-cover"
          decoding="async"
          loading="lazy"
          onError={() => setFailed(url)}
          src={imageThumbnailUrl(url, 'resize,s_160/format,webp')}
        />
      )}
    </span>
  )
}
