import { Fragment } from 'react'
import { Icon } from '@/shared/icons'
import {
  PublicationCard,
  PublicationLink,
  platformLabel,
  type Publication,
} from '@/shared/publications'
import { DialogBody, DialogHeader, DialogRoot, DialogSurface } from '@/shared/ui/dialog'
import { videoClock } from '@/shared/ui/media-preview'
import { platformIconOf } from '../platform-icons'
import { momentShortLabel } from '../task-dates'
import { versionLabel } from '../task-labels'
import type { Task } from '../tasks.api'
import { DeliveryDownload, DeliveryThumb, PlayableDeliveryThumb } from './task-delivery-videos'

// 竖屏 9:16 时正好占满最小宽度，截帧读出来前后不跳
const POSTER_CLASS = 'h-18 min-w-10 max-w-32'

/** 已发布的那条帖子一行：封面（点了播放）、账号与平台，下面是版本、时长和发布时刻；右侧在平台打开与下载。 */
function PublishedPost({ publication, task }: { task: Task; publication: Publication }) {
  const platform = platformLabel(publication)
  const delivery = task.deliveries.find((each) => each.id === publication.deliveryId) ?? null
  const video = delivery?.video ?? null
  const facts = [
    delivery === null ? null : versionLabel(delivery.version),
    video === null ? null : videoClock(video.durationMs),
    publication.publishedAt === null ? null : `${momentShortLabel(publication.publishedAt)} 发布`,
  ].filter((each) => each !== null)
  return (
    <div
      aria-label="已发布的帖子"
      className="flex min-w-0 flex-wrap items-center gap-3"
      role="group"
    >
      {video === null ? (
        <DeliveryThumb className={POSTER_CLASS} natural url={null} />
      ) : (
        <PlayableDeliveryThumb
          className={POSTER_CLASS}
          name={video.fileName}
          natural
          video={video}
        />
      )}
      <div className="flex min-w-44 flex-1 flex-col gap-1">
        <p className="flex min-w-0 items-center gap-1.5 text-title font-semibold text-on-surface">
          <Icon className="shrink-0" label={platform} name={platformIconOf(platform)} size="md" />
          <span className="truncate" title={publication.account}>
            {publication.account}
          </span>
        </p>
        <p className="text-label text-on-surface-muted tabular-nums">
          {facts.map((fact, index) => (
            <Fragment key={fact}>
              {index === 0 ? null : ' · '}
              <span className="whitespace-nowrap">{fact}</span>
            </Fragment>
          ))}
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <PublicationLink publication={publication} />
        {video === null ? null : (
          <span className="-mr-2.5">
            <DeliveryDownload video={video} />
          </span>
        )}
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

/** 「发布数据」弹窗：帖子一行，下面是发布数据卡。 */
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
          <PublicationCard publication={publication} />
        </DialogBody>
      </DialogSurface>
    </DialogRoot>
  )
}
