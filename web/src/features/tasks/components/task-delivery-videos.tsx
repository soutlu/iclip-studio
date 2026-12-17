import { useState } from 'react'
import { useMediaDownload } from '@/shared/api/media-download'
import { DeliveryStatusTag, deliveryStatusOf } from '@/shared/deliveries'
import { Icon, type IconName } from '@/shared/icons'
import { videoSnapshotUrl } from '@/shared/lib/media-url'
import { cn } from '@/shared/lib/utils'
import { IconButton } from '@/shared/ui/button'
import { MediaLightbox, type LightboxMedia } from '@/shared/ui/media-lightbox'
import { videoClock, videoMetaText } from '@/shared/ui/media-preview'
import { PublicationRowDetails, useTaskPublications, type Publication } from '@/shared/publications'
import { monthDayLabel } from '../task-dates'
import type { TaskDelivery } from '../tasks.api'

// 16:9 框最宽 128px，按两倍屏取够横屏截帧的宽度
const SNAPSHOT_WIDTH = 320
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
}

/**
 * 16:9 的视频封面：对象存储里的视频取截帧，其余显示占位图标，上传中转圈。交付视频横竖屏都有且拿不到宽高，
 * 框的比例固定、画面整幅放进去不裁切，竖屏两侧露出底色。
 */
export function DeliveryThumb({
  busy = false,
  className,
  placeholder = 'video',
  url,
}: DeliveryThumbProps) {
  const poster = url === null ? undefined : videoSnapshotUrl(url, SNAPSHOT_WIDTH)
  return (
    <span
      className={cn(
        // 深色下对话框底和 surface-container-low 同一档，底色再亮一档才看得出是一块
        'relative grid aspect-video shrink-0 place-items-center overflow-hidden rounded-md bg-surface-container-low text-on-surface-muted dark:bg-surface-container-high',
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
          className="absolute inset-0 size-full object-contain"
          decoding="async"
          loading="lazy"
          src={poster}
        />
      )}
    </span>
  )
}

const LINK_CLASS =
  'inline-flex min-w-0 items-center gap-1 rounded-xs text-on-surface underline decoration-hairline underline-offset-4 ui-focus hover:decoration-on-surface'

/**
 * 「处理进度」里的交付物：每一版一行，新的在上。有视频的点封面播放、右侧下载；有修改意见的在下面写出
 * 意见，有发布记录的写出发布情况。
 */
export function TaskDeliveryVideos({
  deliveries,
  pendingId,
  taskId,
}: {
  /** 各版交付，按版本号升序。 */
  deliveries: readonly TaskDelivery[]
  /** 待验收的那一版的 id，没有为 null。 */
  pendingId: string | null
  taskId: string
}) {
  const publications = useTaskPublications(taskId)
  const byDelivery = new Map(publications.data?.map((item) => [item.deliveryId, item]))
  return (
    <section aria-label="交付物">
      <h3 className="mb-3 flex items-baseline gap-2 text-body font-semibold text-on-surface">
        交付物
        <span className="text-label font-normal text-on-surface-muted tabular-nums">
          {deliveries.length}
        </span>
      </h3>
      <ul className="flex flex-col rounded-xl border border-hairline bg-surface px-3">
        {[...deliveries].reverse().map((delivery) => (
          <DeliveryRow
            delivery={delivery}
            key={delivery.id}
            pending={delivery.id === pendingId}
            publication={byDelivery.get(delivery.id)}
          />
        ))}
      </ul>
    </section>
  )
}

type DeliveryVideo = NonNullable<TaskDelivery['video']>

/** 能点开播放的交付视频封面，左下角写时长；点了在大图层里播放。 */
export function PlayableDeliveryThumb({
  className,
  name,
  video,
}: {
  /** 宽度类。 */
  className: string
  /** 播放按钮与大图层上的名字。 */
  name: string
  video: DeliveryVideo
}) {
  const [preview, setPreview] = useState<LightboxMedia | null>(null)
  return (
    <>
      <button
        aria-label={`播放 ${name}`}
        className={cn('relative block shrink-0 cursor-pointer rounded-md ui-focus', className)}
        onClick={() =>
          setPreview({
            kind: 'video',
            name,
            poster: videoSnapshotUrl(video.url, POSTER_WIDTH),
            url: video.url,
          })
        }
        type="button"
      >
        <DeliveryThumb className="w-full" url={video.url} />
        <span className="library-card-badge pointer-events-none absolute bottom-1 left-1">
          <Icon decorative name="play" size="xs" />
          {videoClock(video.durationMs)}
        </span>
      </button>
      <MediaLightbox media={preview} onClose={() => setPreview(null)} />
    </>
  )
}

function DeliveryRow({
  delivery,
  pending,
  publication,
}: {
  delivery: TaskDelivery
  pending: boolean
  publication: Publication | undefined
}) {
  const { video, url } = delivery
  const status = deliveryStatusOf(delivery.outcome, pending)
  const byline = `${delivery.producer.name} · ${monthDayLabel(delivery.deliveredAt)}`
  return (
    <li className="flex min-w-0 items-start gap-4 py-3 not-last:border-b not-last:border-hairline">
      {video === null ? (
        <DeliveryThumb className="w-28" placeholder="link" url={null} />
      ) : (
        <PlayableDeliveryThumb className="w-28" name={video.fileName} video={video} />
      )}
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <div className="flex min-w-0 items-start gap-3">
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <p className="flex items-center gap-2">
              <span className="text-body font-semibold text-on-surface tabular-nums">
                V{delivery.version}
              </span>
              {status === null ? null : <DeliveryStatusTag status={status} />}
            </p>
            {/* 文件名是需求单标题用下划线连成的一长串，没有可折行的位置，按字符折 */}
            <p className="text-body font-medium break-all text-on-surface">
              {video === null ? '交付链接' : video.fileName}
            </p>
            <p className="text-label text-on-surface-muted tabular-nums">
              {video === null
                ? byline
                : `${videoMetaText(video.durationMs, video.sizeBytes)} · ${byline}`}
            </p>
            {url === null ? null : (
              <p className="flex min-w-0 items-center gap-3 text-body-sm">
                {video === null ? null : (
                  <span className="shrink-0 text-on-surface-muted">交付链接</span>
                )}
                <a className={LINK_CLASS} href={url} rel="noreferrer" target="_blank">
                  <span className="truncate">{url}</span>
                  <Icon
                    className="shrink-0 text-on-surface-variant"
                    decorative
                    name="external"
                    size="sm"
                  />
                </a>
              </p>
            )}
          </div>
          {video === null ? null : <DeliveryDownload video={video} />}
        </div>
        {delivery.outcome === 'changes_requested' && delivery.feedback !== null ? (
          <Feedback delivery={delivery} feedback={delivery.feedback} />
        ) : null}
        {publication === undefined ? null : <PublicationRowDetails publication={publication} />}
      </div>
    </li>
  )
}

function DeliveryDownload({ video }: { video: DeliveryVideo }) {
  // 共用的 VideoDownload 绑着生成记录（下载埋点、超分菜单），交付视频不是生成记录，这里只直接下载
  const { download, downloading } = useMediaDownload()
  return (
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
  )
}

/** 这一版的修改意见：谁、哪天提的，下面是原文，保留换行。 */
function Feedback({ delivery, feedback }: { delivery: TaskDelivery; feedback: string }) {
  const meta = [
    '修改意见',
    delivery.resolvedBy?.name,
    delivery.resolvedAt === null ? undefined : monthDayLabel(delivery.resolvedAt),
  ]
    .filter((part) => part !== undefined)
    .join(' · ')
  return (
    <div className="flex flex-col gap-1 rounded-md bg-surface-container-low px-3 py-2.5">
      <p className="text-label text-on-surface-muted tabular-nums">{meta}</p>
      <p className="text-body-sm wrap-break-word whitespace-pre-wrap text-on-surface">{feedback}</p>
    </div>
  )
}
