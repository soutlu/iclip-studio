import { useState } from 'react'
import { Icon } from '@/shared/icons'
import { imageThumbnailUrl } from '@/shared/lib/media-url'
import { cn } from '@/shared/lib/utils'

const FRAME_CLASS =
  'relative grid size-12 shrink-0 overflow-hidden rounded-md after:pointer-events-none after:absolute after:inset-0 after:rounded-[inherit] after:inset-ring after:inset-ring-hairline'
// 多款的封面最多拼这么多款
const MOSAIC_MAX = 4

/** 需求单的方形封面（第一款的封面图），读不到或没有时是图片图标；`className` 改大小。 */
export function TaskCover({ className, url }: { url: string | null; className?: string }) {
  return (
    <span className={cn(FRAME_CLASS, 'place-items-center bg-surface-container-low', className)}>
      <CoverImage iconSize="lg" url={url} />
    </span>
  )
}

/** 多款的单的封面：拼前四款的代表图，外框与单款的一样。两款左右各半，三款左一右二，四款起田字格。 */
export function TaskCoverMosaic({
  className,
  styles,
}: {
  styles: readonly { styleNo: string; coverUrl: string | null }[]
  className?: string
}) {
  const shown = styles.slice(0, MOSAIC_MAX)
  return (
    <span
      className={cn(
        FRAME_CLASS,
        'grid-cols-2 grid-rows-2 gap-0.5 bg-surface-container-lowest',
        className,
      )}
    >
      {shown.map(({ coverUrl, styleNo }, index) => (
        <span
          className={cn(
            'grid min-h-0 min-w-0 place-items-center overflow-hidden bg-surface-container-low',
            (shown.length === 2 || (shown.length === 3 && index === 0)) && 'row-span-2',
          )}
          key={styleNo}
        >
          <CoverImage iconSize="sm" url={coverUrl} />
        </span>
      ))}
    </span>
  )
}

function CoverImage({ iconSize, url }: { url: string | null; iconSize: 'sm' | 'lg' }) {
  const [failed, setFailed] = useState<string | null>(null)
  if (url === null || failed === url) {
    return <Icon className="text-outline-variant" decorative name="image" size={iconSize} />
  }
  return (
    <img
      alt=""
      className="size-full object-cover"
      decoding="async"
      loading="lazy"
      onError={() => setFailed(url)}
      src={imageThumbnailUrl(url, 'resize,s_160/format,webp')}
    />
  )
}
