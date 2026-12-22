import { useState } from 'react'
import { IconButton } from '@/shared/ui/button'
import { DialogBody, DialogHeader, DialogRoot, DialogSurface } from '@/shared/ui/dialog'
import { versionLabel } from '../task-labels'
import type { Task } from '../tasks.api'
import { DeliveryPlayer, type DeliveryVideo } from './task-delivery-videos'
import { TaskRecordList } from './task-record-list'

type RecordsDialogProps = {
  task: Task
  open: boolean
  onOpenChange: (open: boolean) => void
}

/** 「处理记录」弹窗；与某一版有关、那一版带视频的可以直接播放那一版。 */
export function TaskRecordsDialog({ onOpenChange, open, task }: RecordsDialogProps) {
  const [playing, setPlaying] = useState<DeliveryVideo | null>(null)
  const deliveryOf = (version: number) => task.deliveries.find((item) => item.version === version)
  return (
    <DialogRoot onOpenChange={onOpenChange} open={open}>
      <DialogSurface aria-describedby={undefined} className="max-w-xl" returnFocus>
        <DialogHeader closeLabel="关闭" title="处理记录" />
        <DialogBody>
          <TaskRecordList
            actionOf={(version) => {
              const video = deliveryOf(version)?.video ?? null
              return video === null ? (
                <span className="size-(--control-height-sm)" />
              ) : (
                <IconButton
                  label={`播放${versionLabel(version)}`}
                  name="play"
                  onClick={() => setPlaying(video)}
                  size="sm"
                />
              )
            }}
            feedbackOf={(version) => deliveryOf(version)?.feedback ?? null}
            records={task.events.map((event) => ({ ...event, userName: event.user.name }))}
          />
        </DialogBody>
        <DeliveryPlayer
          name={playing?.fileName ?? ''}
          onClose={() => setPlaying(null)}
          video={playing}
        />
      </DialogSurface>
    </DialogRoot>
  )
}
