import { useState } from 'react'
import { Icon } from '@/shared/icons'
import { ChipGroup, FilterChip } from '@/shared/ui/chip'
import type { MediaRatios } from '../media-ratios'
import { momentShortLabel } from '../task-dates'
import { versionLabel } from '../task-labels'
import { useDeliveryPercent, type DeliveryUploads } from './delivery-uploads'
import { PlayMark } from './play-mark'
import { DeliveryDownload, DeliveryPlayer } from './task-delivery-videos'
import type { DeliveryStage, DeliveryView } from './use-delivery-stage'

type TaskDeliveryStageProps = {
  taskId: string
  stage: DeliveryStage
  uploads: DeliveryUploads
  ratios: MediaRatios
}

const PLAYER_CLASS = 'task-tile-face ui-focus'

/** 面板左边的交付视频：多版时在标题旁切换；点画面放大播放，右上角下载。上传中显示本地画面和进度。 */
export function TaskDeliveryStage({ ratios, stage, taskId, uploads }: TaskDeliveryStageProps) {
  const { current, pick, ratio, views } = stage
  if (current === null || ratio === null) return null
  const video = current.upload === null ? current.delivery.video : null
  return (
    <section aria-label="交付视频" className="task-panel-video" data-part="video">
      <div className="mb-1.5 flex min-h-(--control-height-xs) flex-wrap items-center gap-x-2 gap-y-1 text-label text-on-surface-muted">
        <h3 className="font-semibold text-on-surface">交付视频</h3>
        {views.length === 1 ? (
          <span className="tabular-nums">{versionLabel(current.version)}</span>
        ) : (
          <ChipGroup
            aria-label="交付版本"
            className="auto-cols-auto"
            onValueChange={(id) => {
              if (id !== '') pick(id)
            }}
            size="compact"
            type="single"
            value={current.id}
            variant="segmented"
          >
            {views.map((view) => (
              <FilterChip
                aria-label={versionLabel(view.version)}
                key={view.id}
                title={
                  view.upload === null
                    ? `${view.delivery.producer.name} · ${momentShortLabel(view.delivery.deliveredAt)}`
                    : view.upload.name
                }
                value={view.id}
                variant="segmented"
              >
                {views.length > 2 && view !== current ? view.version : versionLabel(view.version)}
              </FilterChip>
            ))}
          </ChipGroup>
        )}
      </div>
      <div className="relative" style={{ aspectRatio: ratio }}>
        <StageMedia
          key={current.id}
          ratios={ratios}
          taskId={taskId}
          uploads={uploads}
          view={current}
        />
        {video === null ? null : (
          <span className="absolute top-1.5 right-1.5">
            <DeliveryDownload video={video} />
          </span>
        )}
      </div>
      {current.upload === null && current.delivery.url !== null && video !== null ? (
        <LinkLine url={current.delivery.url} />
      ) : null}
    </section>
  )
}

function StageMedia({
  ratios,
  taskId,
  uploads,
  view,
}: {
  view: DeliveryView
  ratios: MediaRatios
  uploads: DeliveryUploads
  taskId: string
}) {
  const [playing, setPlaying] = useState(false)
  if (view.upload !== null) {
    const { durationMs, name, previewUrl } = view.upload
    const url = view.upload.state === 'done' ? view.upload.url : null
    return (
      <>
        <button
          aria-label={`播放 ${name}`}
          className={PLAYER_CLASS}
          disabled={url === null}
          onClick={() => setPlaying(true)}
          type="button"
        >
          {previewUrl === null ? null : (
            // 从 0.1 秒取画面：不少视频的第一帧是黑的
            <video
              aria-hidden
              className="absolute inset-0 size-full object-cover"
              muted
              playsInline
              preload="metadata"
              src={`${previewUrl}#t=0.1`}
              tabIndex={-1}
            />
          )}
          {url === null ? null : <PlayMark className="size-15" />}
        </button>
        {view.upload.state === 'uploading' ? (
          <UploadProgress name={name} taskId={taskId} uploads={uploads} />
        ) : null}
        <DeliveryPlayer
          name={name}
          onClose={() => setPlaying(false)}
          video={playing && url !== null ? { durationMs, url } : null}
        />
      </>
    )
  }
  const { delivery, poster } = view
  if (delivery.video === null) {
    return delivery.url === null ? (
      <span className="task-tile-face text-on-surface-muted">
        <span className="grid size-full place-items-center">
          <Icon label="没有交付视频" name="video" size="lg" />
        </span>
      </span>
    ) : (
      <a
        aria-label="打开交付链接"
        className="task-tile-face ui-state ui-focus"
        href={delivery.url}
        rel="noreferrer"
        target="_blank"
        title={delivery.url}
      >
        <span className="grid size-full place-content-center justify-items-center gap-2 p-4 text-center text-label text-on-surface-variant">
          <Icon className="text-on-surface" decorative name="link" size="lg" />
          <span className="line-clamp-3 break-all">{delivery.url.replace(/^https?:\/\//, '')}</span>
        </span>
      </a>
    )
  }
  const { fileName } = delivery.video
  return (
    <>
      <button
        aria-label={`播放 ${fileName}`}
        className={`${PLAYER_CLASS} cursor-pointer`}
        onClick={() => setPlaying(true)}
        type="button"
      >
        {poster === undefined ? null : (
          <img
            alt=""
            className="absolute inset-0 size-full object-cover"
            draggable={false}
            onLoad={(event) => ratios.measure(poster, event.currentTarget)}
            src={poster}
          />
        )}
        <PlayMark className="size-15" />
      </button>
      <DeliveryPlayer
        name={fileName}
        onClose={() => setPlaying(false)}
        video={playing ? delivery.video : null}
      />
    </>
  )
}

/** 画面底边的一条上传进度。 */
function UploadProgress({
  name,
  taskId,
  uploads,
}: {
  name: string
  uploads: DeliveryUploads
  taskId: string
}) {
  const percent = useDeliveryPercent(uploads, taskId)
  return (
    <div className="pointer-events-none absolute inset-0 overflow-hidden rounded-md bg-surface/45">
      <div
        aria-label={`${name} 上传进度`}
        aria-valuemax={100}
        aria-valuemin={0}
        aria-valuenow={percent}
        className="absolute inset-x-0 bottom-0 h-1 bg-surface/60"
        role="progressbar"
      >
        <div className="h-full bg-on-surface ui-motion-s" style={{ width: `${percent}%` }} />
      </div>
    </div>
  )
}

/** 这一版除了视频还带着的交付链接。 */
function LinkLine({ url }: { url: string }) {
  return (
    <a
      className="mt-2 flex min-w-0 items-center gap-1 rounded-xs text-label text-on-surface-variant ui-focus hover:text-on-surface"
      href={url}
      rel="noreferrer"
      target="_blank"
      title={url}
    >
      <Icon className="shrink-0" decorative name="link" size="xs" />
      <span className="truncate">{url.replace(/^https?:\/\//, '')}</span>
    </a>
  )
}
