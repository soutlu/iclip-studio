import { useState } from 'react'
import { useMediaDownload } from '@/shared/api/media-download'
import { Icon } from '@/shared/icons'
import { videoSnapshotUrl } from '@/shared/lib/media-url'
import { cn } from '@/shared/lib/utils'
import { IconButton } from '@/shared/ui/button'
import { MediaLightbox, type LightboxMedia } from '@/shared/ui/media-lightbox'
import { videoClock, videoMetaText } from '@/shared/ui/media-preview'
import { useTaskPublications, type Publication } from '../publications.api'
import type { TaskDeliveryVideo } from '../tasks.api'
import { DeliveryPublication } from './task-delivery-publication'

const SNAPSHOT_WIDTH = 128
const POSTER_WIDTH = 720

type DeliveryThumbProps = {
  /** 宽度类。 */
  className: string
  /** 视频地址；还没有（上传中、上传失败）为 null。 */
  url: string | null
  /** 上传中，显示转圈。 */
  busy?: boolean
}

/** 9:16 的视频封面：对象存储里的视频取截帧，其余显示视频图标，上传中转圈。 */
export function DeliveryThumb({ busy = false, className, url }: DeliveryThumbProps) {
  const poster = url === null ? undefined : videoSnapshotUrl(url, SNAPSHOT_WIDTH)
  return (
    <span
      className={cn(
        // 深色下对话框底和 surface-container-low 同一档，占位再亮一档才看得出是一块
        'relative grid aspect-9/16 shrink-0 place-items-center overflow-hidden rounded-md bg-surface-container-low text-on-surface-muted dark:bg-surface-container-high',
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
        <Icon decorative name="video" size="sm" />
      ) : (
        <img
          alt=""
          className="absolute inset-0 size-full object-cover"
          decoding="async"
          loading="lazy"
          src={poster}
        />
      )}
    </span>
  )
}

/** 「处理进度」里的交付物：每个视频一行，点封面播放，右侧下载；有发布记录的在下面显示发布情况。 */
export function TaskDeliveryVideos({
  taskId,
  videos,
}: {
  taskId: string
  videos: readonly TaskDeliveryVideo[]
}) {
  const [preview, setPreview] = useState<LightboxMedia | null>(null)
  const publications = useTaskPublications(taskId)
  const byVideo = new Map(publications.data?.map((item) => [item.deliveryVideoId, item]))
  return (
    <section aria-label="交付物">
      <h3 className="mb-3 flex items-baseline gap-2 text-body font-semibold text-on-surface">
        交付物
        <span className="text-label font-normal text-on-surface-muted tabular-nums">
          {videos.length}
        </span>
      </h3>
      <ul className="flex flex-col rounded-xl border border-hairline bg-surface px-3">
        {videos.map((video) => (
          <DeliveryRow
            key={video.id}
            onPlay={() =>
              setPreview({
                kind: 'video',
                name: video.fileName,
                poster: videoSnapshotUrl(video.url, POSTER_WIDTH),
                url: video.url,
              })
            }
            publication={byVideo.get(video.id)}
            video={video}
          />
        ))}
      </ul>
      <MediaLightbox media={preview} onClose={() => setPreview(null)} />
    </section>
  )
}

function DeliveryRow({
  onPlay,
  publication,
  video,
}: {
  onPlay: () => void
  publication: Publication | undefined
  video: TaskDeliveryVideo
}) {
  // 共用的 VideoDownload 绑着生成记录（下载埋点、超分菜单），交付视频不是生成记录，这里只直接下载
  const { download, downloading } = useMediaDownload()
  const clock = videoClock(video.durationMs)
  return (
    <li className="flex min-w-0 items-start gap-4 py-3 not-last:border-b not-last:border-hairline">
      <button
        aria-label={`播放 ${video.fileName}`}
        className="relative block w-16 shrink-0 cursor-pointer rounded-md ui-focus"
        onClick={onPlay}
        type="button"
      >
        <DeliveryThumb className="w-full" url={video.url} />
        <span className="library-card-badge pointer-events-none absolute bottom-1 left-1">
          <Icon decorative name="play" size="xs" />
          {clock}
        </span>
      </button>
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <div className="flex min-w-0 items-start gap-3">
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <p className="truncate text-body font-medium text-on-surface" title={video.fileName}>
              {video.fileName}
            </p>
            <p className="text-label text-on-surface-muted tabular-nums">
              {videoMetaText(video.durationMs, video.sizeBytes)}
            </p>
          </div>
          <IconButton
            aria-busy={downloading}
            className={cn('shrink-0', downloading && '[&>svg]:animate-spin')}
            disabled={downloading}
            label={downloading ? '正在准备下载…' : `下载 ${video.fileName}`}
            name={downloading ? 'loading' : 'download'}
            // 存成交付时的文件名，不用地址里的上传编号
            onClick={() => void download(video.url, video.fileName, video.fileName)}
            size="md"
          />
        </div>
        {publication === undefined ? null : <DeliveryPublication publication={publication} />}
      </div>
    </li>
  )
}
