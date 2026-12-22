import { useState } from 'react'
import { IconButton } from '@/shared/ui/button'
import { DialogBody, DialogHeader, DialogRoot, DialogSurface } from '@/shared/ui/dialog'
import { momentShortLabel } from '../task-dates'
import { taskEventLabel, versionLabel } from '../task-labels'
import type { Task } from '../tasks.api'
import { DeliveryPlayer, type DeliveryVideo } from './task-delivery-videos'

// 后端按时间新到旧给，这里按发生的先后从旧到新排
const chronological = (task: Task): Task['events'] =>
  [...task.events].sort((a, b) => Date.parse(a.at) - Date.parse(b.at))

type RecordsDialogProps = {
  task: Task
  open: boolean
  onOpenChange: (open: boolean) => void
}

/**
 * 「处理记录」弹窗：每条是时刻、人、动作；提修改意见的写出意见原文，与某一版有关、那一版带视频的可以直接播放
 * 那一版。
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
