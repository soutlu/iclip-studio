import { useState, type HTMLAttributes } from 'react'
import { errorMessageOf } from '@/shared/api/client'
import { Icon } from '@/shared/icons'
import { videoSnapshotUrl } from '@/shared/lib/media-url'
import { cn } from '@/shared/lib/utils'
import { BusyRing } from '@/shared/ui/busy-ring'
import { CENTER_MARK, PlayMark } from '@/shared/ui/play-mark'
import { toast } from '@/shared/ui/toast'
import { PORTRAIT_RATIO, type MediaRatios } from '../media-ratios'
import { useRetryTaskReference } from '../tasks.api'
import { MaterialTile } from './material-tile'
import { REVEAL } from './overlay-button'
import { ReferenceLinkFace } from './reference-link-face'
import { referenceSiteOf } from './reference-site'
import { DeliveryPlayer } from './task-delivery-videos'
import type { ReferenceItem, TaskReference } from './use-task-materials'

const POSTER_WIDTH = 400

type ReferenceTileProps = {
  item: ReferenceItem
  /** 读屏用的名字，如「参考视频 1」。 */
  name: string
  taskId: string
  /** 下单人或制作人：转存失败的可以重试。 */
  canRetry: boolean
  ratios: MediaRatios
  onRemove: (() => void) | undefined
  lifted: boolean
  sorting: HTMLAttributes<HTMLLIElement>
}

/**
 * 一条参考视频：已转存的是封面，点了放大播放；正在转存、转存失败、普通链接各有标记，失败的可以重试。
 * 后三种点格子在新标签页打开原链接。
 */
export function ReferenceTile({
  canRetry,
  item,
  lifted,
  name,
  onRemove,
  ratios,
  sorting,
  taskId,
}: ReferenceTileProps) {
  const { reference, url } = item
  const poster = reference?.status === 'ready' ? videoSnapshotUrl(url, POSTER_WIDTH) : undefined
  return (
    <MaterialTile
      lifted={lifted}
      ratio={ratios.ratioOf(poster, PORTRAIT_RATIO)}
      remove={onRemove === undefined ? undefined : { label: `移除${name}`, onRemove }}
      sorting={sorting}
    >
      {reference?.status === 'ready' ? (
        <ReadyReference name={name} poster={poster} ratios={ratios} reference={reference} />
      ) : (
        <LinkReference
          canRetry={canRetry}
          name={name}
          reference={reference}
          taskId={taskId}
          url={url}
        />
      )}
    </MaterialTile>
  )
}

function ReadyReference({
  name,
  poster,
  ratios,
  reference,
}: {
  name: string
  poster: string | undefined
  ratios: MediaRatios
  reference: TaskReference
}) {
  const [playing, setPlaying] = useState(false)
  const { sourceUrl } = reference
  return (
    <>
      <button
        aria-label={`播放${name}`}
        className="task-tile-face cursor-pointer ui-focus"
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
        <PlayMark className="task-tile-mark" />
      </button>
      {sourceUrl === null ? null : <SourceLink name={name} url={sourceUrl} />}
      <DeliveryPlayer
        name={name}
        onClose={() => setPlaying(false)}
        video={playing ? { durationMs: reference.durationMs, url: reference.url } : null}
      />
    </>
  )
}

/** 左下角的原链接入口，悬停或聚焦时出现。 */
function SourceLink({ name, url }: { name: string; url: string }) {
  const site = referenceSiteOf(url)
  return (
    <a
      aria-label={`打开${name}的原链接`}
      className={cn(
        'absolute bottom-1.5 left-1.5 grid size-6 place-items-center rounded-sm bg-scrim/60 text-on-scrim ui-focus hover:bg-scrim/80',
        REVEAL,
      )}
      draggable={false}
      href={url}
      rel="noreferrer"
      target="_blank"
      title={`在 ${site.name} 打开`}
    >
      <Icon decorative name={site.icon} size="xs" />
    </a>
  )
}

function LinkReference({
  canRetry,
  name,
  reference,
  taskId,
  url,
}: {
  name: string
  reference: TaskReference | null
  url: string
  taskId: string
  canRetry: boolean
}) {
  const source = reference?.sourceUrl ?? url
  return (
    <ReferenceLinkFace
      error={reference?.error ?? null}
      opener={
        <a
          aria-label={`打开${name}的原链接`}
          className="task-tile-open ui-focus ui-focus-inline"
          draggable={false}
          href={source}
          rel="noreferrer"
          target="_blank"
        />
      }
      retry={
        canRetry && reference !== null ? (
          <RetryButton name={name} referenceId={reference.id} taskId={taskId} />
        ) : null
      }
      source={source}
      // 刚加上、还没存好的也按转存中显示
      status={reference?.status ?? 'pending'}
    />
  )
}

/** 失败那一格正中的圆形重试按钮；等答复时和转存中一样转圈。 */
function RetryButton({
  name,
  referenceId,
  taskId,
}: {
  name: string
  referenceId: string
  taskId: string
}) {
  const retry = useRetryTaskReference()
  return (
    <button
      aria-label={`重试转存${name}`}
      className={cn(
        CENTER_MARK,
        'task-tile-mark pointer-events-auto cursor-pointer text-error ui-focus ring-border-hover ui-motion-s ring-inset enabled:hover:ring-1 disabled:cursor-default disabled:text-on-surface',
      )}
      disabled={retry.isPending}
      onClick={() =>
        retry.mutate(
          { referenceId, taskId },
          { onError: (cause) => toast.error(errorMessageOf(cause, '重试转存失败')) },
        )
      }
      type="button"
    >
      {retry.isPending ? <BusyRing /> : null}
      <Icon
        className={cn(retry.isPending && 'text-disabled-text')}
        decorative
        name="refresh"
        size="sm"
      />
    </button>
  )
}
