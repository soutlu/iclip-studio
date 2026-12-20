import { useState } from 'react'
import { Icon } from '@/shared/icons'
import { cn } from '@/shared/lib/utils'
import { MediaFallback } from '@/shared/ui/media-fallback'
import { VideoPlayer } from '@/shared/ui/video-player'
import { useCardRuntime } from './card-runtime-context'

const TILE =
  'relative grid shrink-0 place-items-center overflow-hidden rounded-md bg-surface-container'

type CardImageProps = {
  url: string | null
  /** 读屏与放大层上的名字。 */
  name: string
  /** 尺寸类。 */
  className: string
  /** 列表行里的小封面：放在可点的行里，不能点击放大（免得按钮套按钮），加载失败只显示图标。 */
  thumb?: boolean
}

/**
 * 一张图（商品图、封面）：没有图时是图片图标的空位；加载失败（限时地址过期等）时显示共用的失败占位，不留破图；
 * 宿主支持全屏时点击放大。
 */
export function CardImage({ className, name, thumb = false, url }: CardImageProps) {
  const runtime = useCardRuntime()
  const canExpand = !thumb && runtime.canExpand
  const [failed, setFailed] = useState<string | null>(null)
  if (url === null || (thumb && failed === url)) {
    return (
      <span
        aria-label={url === null ? `${name}：暂无图片` : `${name}：图片加载失败`}
        className={cn(TILE, 'text-on-surface-faint', className)}
        role="img"
      >
        <Icon decorative name="image" size="sm" />
      </span>
    )
  }
  if (failed === url) {
    return (
      <span className={cn(TILE, className)}>
        <MediaFallback compact kind="image" />
      </span>
    )
  }
  const image = (
    <img
      alt={name}
      className="size-full object-cover"
      decoding="async"
      onError={() => setFailed(url)}
      src={url}
    />
  )
  if (!canExpand) return <span className={cn(TILE, className)}>{image}</span>
  return (
    <button
      aria-label={`放大查看 ${name}`}
      className={cn(TILE, 'cursor-zoom-in ui-focus', className)}
      onClick={() => runtime.expand({ kind: 'image', name, url })}
      type="button"
    >
      {image}
    </button>
  )
}

/**
 * 卡片里原位播放的视频（交付视频、参考视频），用共用播放器；宿主支持全屏时控件条上有放大，双击画面也放大。
 */
export function CardVideo({
  className,
  label,
  url,
}: {
  url: string
  label: string
  className: string
}) {
  const { canExpand, expand } = useCardRuntime()
  return (
    <VideoPlayer
      className={className}
      label={label}
      onExpand={
        canExpand ? (startAt) => expand({ kind: 'video', name: label, startAt, url }) : undefined
      }
      src={url}
    />
  )
}
