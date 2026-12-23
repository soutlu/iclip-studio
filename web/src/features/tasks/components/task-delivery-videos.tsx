import { useState } from 'react'
import { useMediaDownload } from '@/shared/api/media-download'
import { Icon, type IconName } from '@/shared/icons'
import { videoSnapshotUrl } from '@/shared/lib/media-url'
import { cn } from '@/shared/lib/utils'
import { IconButton } from '@/shared/ui/button'
import { MediaLightbox, type LightboxMedia } from '@/shared/ui/media-lightbox'
import { videoClock } from '@/shared/ui/media-preview'
import { PlayMark } from '@/shared/ui/play-mark'
import type { TaskDelivery } from '../tasks.api'

// 16:9 框最宽 192px，按两倍屏取够横屏截帧的宽度
const SNAPSHOT_WIDTH = 400
const POSTER_WIDTH = 720

type DeliveryThumbProps = {
  /** 宽度类。 */
  className: string
  /** 视频地址；还没有（上传中、上传失败）或这一版没有视频时为 null。 */
  url: string | null
  /** 上传中，显示转圈。 */
  busy?: boolean
  /** 没有截帧时的图标，缺省是视频。 */
  placeholder?: IconName
  /** 框随画面的比例走，不留底色边；`className` 改给高度和最小、最大宽度。 */
  natural?: boolean
}

/**
 * 16:9 的视频封面：对象存储里的视频取截帧，其余显示占位图标，上传中转圈。交付视频横竖屏都有且拿不到宽高，
 * 框的比例固定、画面整幅放进去不裁切，竖屏两侧露出底色；单独一张、不用对齐时给 `natural`。
 */
export function DeliveryThumb({
  busy = false,
  className,
  natural = false,
  placeholder = 'video',
  url,
}: DeliveryThumbProps) {
  const poster = url === null ? undefined : videoSnapshotUrl(url, SNAPSHOT_WIDTH)
  return (
    <span
      className={cn(
        'relative grid shrink-0 place-items-center overflow-hidden bg-surface-container-high text-on-surface-muted',
        natural ? 'rounded-sm' : 'aspect-video rounded-md',
        className,
      )}
    >
      {busy ? (
        <Icon
          className="animate-spin text-on-surface-variant"
          decorative
          name="loading"
          size="sm"
        />
      ) : poster === undefined ? (
        <Icon decorative name={placeholder} size="sm" />
      ) : (
        <img
          alt=""
          className={
            natural
              ? 'h-[inherit] w-auto max-w-full object-cover'
              : 'absolute inset-0 size-full object-contain'
          }
          decoding="async"
          loading="lazy"
          src={poster}
        />
      )}
    </span>
  )
}

export type DeliveryVideo = NonNullable<TaskDelivery['video']>

/** 能播放的一个视频：交付视频与已转存的参考视频都给得出这两样。 */
type PlayableVideo = Pick<DeliveryVideo, 'durationMs' | 'url'>

/** 播放一个视频（交付视频、参考视频）的大图层；`video` 为 null 时关着。 */
export function DeliveryPlayer({
  name,
  onClose,
  video,
}: {
  name: string
  video: PlayableVideo | null
  onClose: () => void
}) {
  const media: LightboxMedia | null =
    video === null
      ? null
      : { kind: 'video', name, poster: videoSnapshotUrl(video.url, POSTER_WIDTH), url: video.url }
  return <MediaLightbox media={media} onClose={onClose} />
}

/**
 * 能点开播放的视频封面（交付视频、参考视频），左下角写时长，不知道时长时只有播放图标；点了在大图层里播放。`natural`
 * 时封面随画面比例走、多半很窄，只在正中放播放钮，时长由调用方写在旁边。
 */
export function PlayableDeliveryThumb({
  className,
  name,
  natural = false,
  video,
}: {
  /** 尺寸类，同 {@link DeliveryThumb}。 */
  className: string
  natural?: boolean
  /** 播放按钮与大图层上的名字。 */
  name: string
  video: PlayableVideo
}) {
  const [playing, setPlaying] = useState(false)
  return (
    <>
      <button
        aria-label={`播放 ${name}`}
        className={cn(
          'relative block shrink-0 cursor-pointer ui-focus',
          natural ? 'rounded-sm' : ['rounded-md', className],
        )}
        onClick={() => setPlaying(true)}
        type="button"
      >
        {natural ? (
          <>
            <DeliveryThumb className={className} natural url={video.url} />
            <PlayMark className="size-6" />
          </>
        ) : (
          <>
            <DeliveryThumb className="w-full" url={video.url} />
            <span className="library-card-badge pointer-events-none absolute bottom-1 left-1">
              <Icon decorative name="play" size="xs" />
              {videoClock(video.durationMs)}
            </span>
          </>
        )}
      </button>
      <DeliveryPlayer
        name={name}
        onClose={() => setPlaying(false)}
        video={playing ? video : null}
      />
    </>
  )
}

/** 下载一版交付视频，存成交付时的文件名。 */
export function DeliveryDownload({
  onPicture = false,
  video,
}: {
  video: DeliveryVideo
  /** 压在画面上：垫深色底、图标用白色，画面深浅都看得清。 */
  onPicture?: boolean
}) {
  // 共用的 VideoDownload 绑着生成记录（下载埋点、超分菜单），交付视频不是生成记录，这里只直接下载
  const { download, downloading } = useMediaDownload()
  return (
    <IconButton
      aria-busy={downloading}
      className={cn(
        'shrink-0',
        onPicture && 'bg-scrim/60 text-on-scrim hover:bg-scrim/80 aria-disabled:text-on-scrim',
        downloading && '[&>svg]:animate-spin',
      )}
      disabled={downloading}
      label={downloading ? '正在准备下载…' : `下载 ${video.fileName}`}
      name={downloading ? 'loading' : 'download'}
      // 存成交付时的文件名，不用地址里的上传编号
      onClick={() => void download(video.url, video.fileName, video.fileName)}
      size="md"
    />
  )
}
