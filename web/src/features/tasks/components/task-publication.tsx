import {
  PublicationDataFull,
  PublicationLink,
  platformLabel,
  type Publication,
} from '@/shared/publications'
import { DialogBody, DialogHeader, DialogRoot, DialogSurface } from '@/shared/ui/dialog'
import { Tag } from '@/shared/ui/tag'
import { momentShortLabel } from '../task-dates'
import { versionLabel } from '../task-labels'
import type { Task } from '../tasks.api'
import { DeliveryDownload, DeliveryThumb, PlayableDeliveryThumb } from './task-delivery-videos'

/**
 * 已发布的那条帖子一行：封面（点了播放）、平台与账号，下面是版本、「已发布」和发布时刻；右侧下载与在平台打开。
 */
export function PublishedPost({ publication, task }: { task: Task; publication: Publication }) {
  const delivery = task.deliveries.find((each) => each.id === publication.deliveryId) ?? null
  const video = delivery?.video ?? null
  const meta = [
    delivery === null ? null : versionLabel(delivery.version),
    publication.publishedAt === null ? null : momentShortLabel(publication.publishedAt),
  ]
  return (
    <div aria-label="已发布的帖子" className="flex min-w-0 items-center gap-3" role="group">
      {video === null ? (
        <DeliveryThumb className="w-24" url={null} />
      ) : (
        <PlayableDeliveryThumb className="w-24" name={video.fileName} video={video} />
      )}
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <p className="flex min-w-0 items-baseline gap-1.5 text-body-sm">
          <span className="shrink-0 text-on-surface-muted">{platformLabel(publication)}</span>
          <span className="truncate font-medium text-on-surface">{publication.account}</span>
        </p>
        <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-label text-on-surface-muted tabular-nums">
          {meta[0] === null ? null : <span>{meta[0]}</span>}
          <Tag>已发布</Tag>
          {meta[1] === null ? null : <span>{meta[1]}</span>}
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <PublicationLink publication={publication} />
        {video === null ? null : <DeliveryDownload video={video} />}
      </div>
    </div>
  )
}

type TaskPublicationDialogProps = {
  task: Task
  publication: Publication
  open: boolean
  onOpenChange: (open: boolean) => void
}

/** 「发布数据」弹窗：帖子一行，下面是八项数据和可切 7 / 14 天的趋势。 */
export function TaskPublicationDialog({
  onOpenChange,
  open,
  publication,
  task,
}: TaskPublicationDialogProps) {
  return (
    <DialogRoot onOpenChange={onOpenChange} open={open}>
      <DialogSurface aria-describedby={undefined} className="max-w-2xl" returnFocus>
        <DialogHeader closeLabel="关闭" title="发布数据" />
        <DialogBody className="flex flex-col gap-5">
          <PublishedPost publication={publication} task={task} />
          <PublicationDataFull publication={publication} />
        </DialogBody>
      </DialogSurface>
    </DialogRoot>
  )
}
