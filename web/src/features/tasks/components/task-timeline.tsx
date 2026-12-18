import { useState } from 'react'
import { DeliveryStatusTag, deliveryStatusOf } from '@/shared/deliveries'
import { Icon } from '@/shared/icons'
import { cn } from '@/shared/lib/utils'
import { IconButton } from '@/shared/ui/button'
import { DialogBody, DialogHeader, DialogRoot, DialogSurface } from '@/shared/ui/dialog'
import { momentShortLabel } from '../task-dates'
import { taskEventLabel, versionLabel } from '../task-labels'
import { pendingDeliveryOf, type Task, type TaskDelivery } from '../tasks.api'
import {
  DeliveryDownload,
  DeliveryPlayer,
  DeliveryThumb,
  PlayableDeliveryThumb,
  type DeliveryVideo,
} from './task-delivery-videos'

const LINK_CLASS =
  'inline-flex min-w-0 items-center gap-1 rounded-xs text-on-surface underline decoration-hairline underline-offset-4 ui-focus hover:decoration-on-surface'

/**
 * 交付时间线：各版自上而下从旧到新，左侧一条竖线串起来；较早的版本小封面，最新一版大封面、节点更醒目。
 * 每版写版本与状态、制作人与交付时刻、交付链接、修改意见，有视频的点封面播放、右侧下载。
 */
export function TaskTimeline({ task }: { task: Task }) {
  const pendingId = pendingDeliveryOf(task)?.id ?? null
  const last = task.deliveries.length - 1
  return (
    <ol aria-label="交付时间线" className="flex flex-col">
      {task.deliveries.map((delivery, index) => (
        <TimelineItem
          delivery={delivery}
          first={index === 0}
          key={delivery.id}
          latest={index === last}
          pending={delivery.id === pendingId}
        />
      ))}
    </ol>
  )
}

function TimelineItem({
  delivery,
  first,
  latest,
  pending,
}: {
  delivery: TaskDelivery
  first: boolean
  latest: boolean
  pending: boolean
}) {
  const { url, video } = delivery
  const status = deliveryStatusOf(delivery.outcome, pending)
  const thumbClass = latest ? 'w-48 max-w-2/5' : 'w-24'
  return (
    <li className="flex min-w-0 items-stretch gap-3">
      <Rail first={first} last={latest} strong={latest} />
      <div className="flex min-w-0 flex-1 items-center gap-3 py-1.5">
        {video === null ? (
          <DeliveryThumb className={thumbClass} placeholder="link" url={null} />
        ) : (
          <PlayableDeliveryThumb className={thumbClass} name={video.fileName} video={video} />
        )}
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span
              className={cn(
                'font-semibold text-on-surface tabular-nums',
                latest ? 'text-body' : 'text-body-sm',
              )}
            >
              {versionLabel(delivery.version)}
            </span>
            {status === null ? null : <DeliveryStatusTag status={status} />}
          </p>
          <p className="text-label text-on-surface-muted tabular-nums">
            {delivery.producer.name} · {momentShortLabel(delivery.deliveredAt)}
          </p>
          {url === null ? null : (
            <p className="flex min-w-0 items-center gap-2 text-body-sm">
              <span className="shrink-0 text-on-surface-muted">交付链接</span>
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
          {delivery.outcome === 'changes_requested' && delivery.feedback !== null ? (
            <Feedback text={delivery.feedback} />
          ) : null}
        </div>
        {video === null ? null : <DeliveryDownload video={video} />}
      </div>
    </li>
  )
}

/** 时间线左侧的一段竖线和节点；第一段从节点往下画，最后一段画到节点为止。 */
function Rail({ first, last, strong }: { first: boolean; last: boolean; strong: boolean }) {
  return (
    <span aria-hidden className="relative w-4 shrink-0">
      {first && last ? null : (
        <span
          className={cn(
            'absolute left-1/2 w-px -translate-x-1/2 bg-outline-variant',
            first ? 'top-1/2' : 'top-0',
            last ? 'bottom-1/2' : 'bottom-0',
          )}
        />
      )}
      {strong ? (
        <span className="absolute top-1/2 left-1/2 grid size-4 -translate-1/2 place-items-center rounded-full border-2 border-on-surface bg-surface-container-low">
          <span className="size-1.5 rounded-full bg-on-surface" />
        </span>
      ) : (
        <span className="absolute top-1/2 left-1/2 size-2 -translate-1/2 rounded-full bg-outline" />
      )}
    </span>
  )
}

/** 一版的修改意见原文，保留换行，长串按字符折行。 */
function Feedback({ text }: { text: string }) {
  return (
    <p className="flex min-w-0 items-start gap-1.5 text-body-sm text-on-surface-variant">
      <Icon className="mt-0.5 shrink-0" label="修改意见" name="message" size="sm" />
      <span className="min-w-0 wrap-anywhere whitespace-pre-wrap">{text}</span>
    </p>
  )
}

type TaskEvent = Task['events'][number]

// 后端按时间新到旧给，这里按发生的先后从旧到新排，和时间线一致
const chronological = (task: Task): TaskEvent[] =>
  [...task.events].sort((a, b) => Date.parse(a.at) - Date.parse(b.at))

/** 还没有交付时右栏的处理记录：时刻、人和动作，从旧到新。 */
export function TaskEventList({ task }: { task: Task }) {
  return (
    <ol aria-label="处理记录" className="flex flex-col gap-3">
      {chronological(task).map((event) => (
        <li className="flex min-w-0 items-start gap-3" key={`${event.kind}-${event.version ?? ''}`}>
          <span aria-hidden className="mt-2 size-2 shrink-0 rounded-full bg-outline" />
          <span className="flex min-w-0 flex-col gap-0.5">
            <span className="text-body-sm text-on-surface">
              <span className="font-medium">{event.user.name}</span> {taskEventLabel(event)}
            </span>
            <time className="text-label text-on-surface-muted tabular-nums" dateTime={event.at}>
              {momentShortLabel(event.at)}
            </time>
          </span>
        </li>
      ))}
    </ol>
  )
}

type RecordsDialogProps = {
  task: Task
  open: boolean
  onOpenChange: (open: boolean) => void
}

/**
 * 「处理记录」弹窗：完整的时间线，每条是时刻、人、动作；提修改意见的写出意见原文，与某一版有关、那一版
 * 带视频的可以直接播放那一版。
 */
export function TaskRecordsDialog({ onOpenChange, open, task }: RecordsDialogProps) {
  const [playing, setPlaying] = useState<{ name: string; video: DeliveryVideo } | null>(null)
  const versionOf = (version: number | null) =>
    version === null ? undefined : task.deliveries.find((item) => item.version === version)
  return (
    <DialogRoot onOpenChange={onOpenChange} open={open}>
      <DialogSurface aria-describedby={undefined} className="max-w-xl" returnFocus>
        <DialogHeader closeLabel="关闭" title="处理记录" />
        <DialogBody>
          <ol aria-label="处理记录" className="flex flex-col">
            {chronological(task).map((event) => {
              const delivery = versionOf(event.version)
              const feedback =
                event.kind === 'changes_requested' ? (delivery?.feedback ?? null) : null
              const video = delivery?.video ?? null
              return (
                <li
                  className="grid grid-cols-[auto_minmax(0,6rem)_minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 border-b border-hairline py-2.5 last:border-b-0"
                  key={`${event.kind}-${event.version ?? ''}`}
                >
                  <time
                    className="text-label text-on-surface-muted tabular-nums"
                    dateTime={event.at}
                  >
                    {momentShortLabel(event.at)}
                  </time>
                  <span className="truncate text-body-sm text-on-surface" title={event.user.name}>
                    {event.user.name}
                  </span>
                  <span className="text-body-sm text-on-surface">{taskEventLabel(event)}</span>
                  {video === null || delivery === undefined ? (
                    <span className="size-(--control-height-sm)" />
                  ) : (
                    <IconButton
                      label={`播放${versionLabel(delivery.version)}`}
                      name="play"
                      onClick={() => setPlaying({ name: video.fileName, video })}
                      size="sm"
                    />
                  )}
                  {feedback === null ? null : (
                    <p className="col-start-3 col-end-5 text-body-sm wrap-anywhere whitespace-pre-wrap text-on-surface-variant">
                      {feedback}
                    </p>
                  )}
                </li>
              )
            })}
          </ol>
        </DialogBody>
        <DeliveryPlayer
          name={playing?.name ?? ''}
          onClose={() => setPlaying(null)}
          video={playing?.video ?? null}
        />
      </DialogSurface>
    </DialogRoot>
  )
}
