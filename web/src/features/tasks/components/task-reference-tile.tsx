import { useState, type HTMLAttributes } from 'react'
import { errorMessageOf } from '@/shared/api/client'
import { Icon, type IconName } from '@/shared/icons'
import { videoSnapshotUrl } from '@/shared/lib/media-url'
import { cn } from '@/shared/lib/utils'
import { Button } from '@/shared/ui/button'
import { toast } from '@/shared/ui/toast'
import { PORTRAIT_RATIO, type MediaRatios } from '../media-ratios'
import { useRetryTaskReference } from '../tasks.api'
import { MaterialTile } from './material-tile'
import { DeliveryPlayer, PlayMark } from './task-delivery-videos'
import { REVEAL } from './task-product-wall'
import type { ReferenceItem, TaskReference } from './use-task-materials'

const POSTER_WIDTH = 400

type Site = { name: string; icon: IconName }

const SITES: readonly (Site & { hosts: readonly string[] })[] = [
  { hosts: ['tiktok.com', 'douyin.com'], icon: 'platform-tiktok', name: 'TikTok' },
  { hosts: ['instagram.com'], icon: 'platform-instagram', name: 'Instagram' },
  { hosts: ['youtube.com', 'youtu.be'], icon: 'platform-youtube', name: 'YouTube' },
  { hosts: ['facebook.com', 'fb.watch'], icon: 'platform-facebook', name: 'Facebook' },
]

const siteOf = (url: string): Site => {
  const host = URL.parse(url)?.hostname.replace(/^www\./, '') ?? ''
  const known = SITES.find(({ hosts }) =>
    hosts.some((each) => host === each || host.endsWith(`.${each}`)),
  )
  return known ?? { icon: 'link', name: host }
}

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
 * 一条参考视频：已转存的是封面，点了放大播放；正在转存、转存失败的写明状态，失败的可以重试；普通链接写出网址。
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
        <PlayMark className="size-8" />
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
  const site = siteOf(url)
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
  const site = siteOf(source)
  // 刚加上、还没存好的也按转存中显示
  const status = reference?.status ?? 'pending'
  return (
    <span className="task-tile-face task-tile-link ui-state">
      <a
        aria-label={`打开${name}的原链接`}
        className="absolute inset-0 ui-state rounded-[inherit] ui-focus ui-focus-inline"
        draggable={false}
        href={source}
        rel="noreferrer"
        target="_blank"
        title={source}
      />
      <span className="task-tile-link-body relative text-label text-on-surface-variant">
        <Icon
          className="mb-auto shrink-0 text-on-surface"
          label={site.name}
          name={site.icon}
          size="md"
        />
        {status === 'pending' ? (
          <span className="flex items-center gap-1 whitespace-nowrap">
            <Icon className="animate-spin" decorative name="loading" size="xs" />
            转存中
          </span>
        ) : status === 'failed' ? (
          <>
            <span className="task-tile-link-long line-clamp-4 break-all text-error">
              {reference?.error ?? '转存失败'}
            </span>
            <span className="task-tile-link-short whitespace-nowrap text-error">转存失败</span>
            {canRetry && reference !== null ? (
              <RetryButton name={name} referenceId={reference.id} taskId={taskId} />
            ) : null}
          </>
        ) : (
          <>
            <span className="task-tile-link-long line-clamp-4 break-all">
              {source.replace(/^https?:\/\/(www\.)?/, '')}
            </span>
            <span className="task-tile-link-short max-w-full truncate">{site.name}</span>
          </>
        )}
      </span>
    </span>
  )
}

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
    <Button
      aria-label={`重试转存${name}`}
      className="pointer-events-auto h-(--control-height-xs) gap-1 px-1.5 text-label"
      leadingIcon="refresh"
      loading={retry.isPending}
      onClick={() =>
        retry.mutate(
          { referenceId, taskId },
          { onError: (cause) => toast.error(errorMessageOf(cause, '重试转存失败')) },
        )
      }
      size="compact"
      variant="outlined"
    >
      重试
    </Button>
  )
}
