import { useState, type CSSProperties, type ReactNode } from 'react'
import { Icon } from '@/shared/icons'
import { cn } from '@/shared/lib/utils'
import { MediaFallback } from '@/shared/ui/media-fallback'
import { VideoPlayer } from '@/shared/ui/video-player'
import { useCardRuntime } from './card-runtime-context'

const TILE =
  'relative grid shrink-0 place-items-center overflow-hidden rounded-md bg-surface-container'

type CardImageProps = {
  url: string | null
  /** 读屏上的名字。 */
  name: string
  /** 尺寸类。 */
  className: string
  /** 列表行里的小封面：加载失败只显示图标。 */
  thumb?: boolean
  /** 给了就能点开浏览。 */
  onOpen?: (() => void) | undefined
  /** 压在图上的内容，如「+N」。 */
  overlay?: ReactNode
}

/**
 * 一张图（商品图、封面）：没有图时是图片图标的空位；加载失败（限时地址过期等）时显示共用的失败占位，不留破图；
 * 给了 `onOpen` 时可点。
 */
export function CardImage({
  className,
  name,
  onOpen,
  overlay,
  thumb = false,
  url,
}: CardImageProps) {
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
  const image =
    failed === url ? (
      <MediaFallback compact kind="image" />
    ) : (
      <img
        alt={name}
        className="size-full object-cover"
        decoding="async"
        onError={() => setFailed(url)}
        src={url}
      />
    )
  if (onOpen === undefined) return <span className={cn(TILE, className)}>{image}</span>
  return (
    <button
      aria-label={`查看 ${name}`}
      className={cn(TILE, 'cursor-zoom-in ui-focus', className)}
      onClick={onOpen}
      type="button"
    >
      {image}
      {overlay}
    </button>
  )
}

type CardVideoProps = {
  url: string
  label: string
  className: string
  autoPlay?: boolean
  onLoadedMetadata?: (video: HTMLVideoElement) => void
  style?: CSSProperties
}

/**
 * 卡片里原位播放的视频（交付视频、参考视频），用共用播放器；宿主支持全屏时控件条上有放大，双击画面也放大。
 */
export function CardVideo({
  autoPlay = false,
  className,
  label,
  onLoadedMetadata,
  style,
  url,
}: CardVideoProps) {
  const { canExpand, expand } = useCardRuntime()
  return (
    <VideoPlayer
      autoPlay={autoPlay}
      className={className}
      label={label}
      onExpand={
        canExpand ? (startAt) => expand({ kind: 'video', name: label, startAt, url }) : undefined
      }
      onLoadedMetadata={
        onLoadedMetadata === undefined
          ? undefined
          : (event) => onLoadedMetadata(event.currentTarget)
      }
      src={url}
      style={style}
    />
  )
}

// 交付视频的最大高度：竖屏视频按这个高度收窄，不把卡片撑得过长。卡片随内容定高，不能用视口单位
const DELIVERY_MAX_HEIGHT_PX = 480

/** 交付视频：居中，读到画面尺寸后按原始比例显示，读到之前按 16:9 占位。换一版时由调用方换 key 重新读。 */
export function DeliveryVideo({ label, url }: { url: string; label: string }) {
  const [ratio, setRatio] = useState(16 / 9)
  return (
    <CardVideo
      className="mx-auto max-w-full overflow-hidden rounded-md"
      label={label}
      onLoadedMetadata={(video) => {
        if (video.videoWidth > 0 && video.videoHeight > 0) {
          setRatio(video.videoWidth / video.videoHeight)
        }
      }}
      style={{ aspectRatio: ratio, width: `min(100%, ${DELIVERY_MAX_HEIGHT_PX * ratio}px)` }}
      url={url}
    />
  )
}
