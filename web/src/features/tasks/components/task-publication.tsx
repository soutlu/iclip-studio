import { Fragment } from 'react'
import { Icon } from '@/shared/icons'
import {
  NO_DATA,
  PublicationData,
  PublicationLink,
  platformLabel,
  type Publication,
} from '@/shared/publications'
import { IconButton } from '@/shared/ui/button'
import { DialogBody, DialogRoot, DialogSurface, DialogTitle } from '@/shared/ui/dialog'
import { videoClock } from '@/shared/ui/media-preview'
import { platformIconOf } from '../platform-icons'
import { momentShortLabel } from '../task-dates'
import { versionLabel } from '../task-labels'
import type { Task } from '../tasks.api'
import { DeliveryDownload, DeliveryThumb, PlayableDeliveryThumb } from './task-delivery-videos'

// 竖屏 9:16 时正好占满最小宽度，截帧读出来前后不跳；横屏的裁到和账号并排放得下
const POSTER_CLASS = 'h-16 min-w-9 max-w-24'

/** 已发布的那条帖子一行：封面（点了播放）、账号与平台，下面是版本、时长和发布时刻；右侧在平台打开、下载和关闭。 */
function PublishedPost({
  onClose,
  publication,
  task,
}: {
  onClose: () => void
  publication: Publication
  task: Task
}) {
  const platform = platformLabel(publication)
  const delivery = task.deliveries.find((each) => each.id === publication.deliveryId) ?? null
  const video = delivery?.video ?? null
  const facts = [
    delivery === null ? null : versionLabel(delivery.version),
    video === null ? null : videoClock(video.durationMs),
    publication.publishedAt === null ? null : `${momentShortLabel(publication.publishedAt)} 发布`,
  ].filter((each) => each !== null)
  return (
    <div aria-label="已发布的帖子" className="flex min-w-0 items-center gap-3" role="group">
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
      <div className="flex min-w-0 flex-1 flex-col">
        <p className="flex min-w-0 items-center gap-1.5 text-title font-medium text-on-surface">
          <Icon className="shrink-0" label={platform} name={platformIconOf(platform)} size="md" />
          <span className="truncate" title={publication.account}>
            {publication.account}
          </span>
        </p>
        <p className="text-body-sm text-on-surface-muted tabular-nums">
          {facts.map((fact, index) => (
            <Fragment key={fact}>
              {index === 0 ? null : ' · '}
              <span className="whitespace-nowrap">{fact}</span>
            </Fragment>
          ))}
        </p>
      </div>
      {/* 按钮的热区比叉号宽，往外让出这一截，叉号正好落在右边线上 */}
      <div className="-mr-3.5 flex shrink-0 items-center">
        <PublicationLink publication={publication} />
        {video === null ? null : <DeliveryDownload video={video} />}
        <IconButton label="关闭" name="close" onClick={onClose} size="md" />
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

/** 「发布数据」弹窗：帖子一行，下面是它的数据；整张弹窗就是一张卡，标题只给读屏。 */
export function TaskPublicationDialog({
  onOpenChange,
  open,
  publication,
  task,
}: TaskPublicationDialogProps) {
  return (
    <DialogRoot onOpenChange={onOpenChange} open={open}>
      <DialogSurface aria-describedby={undefined} className="max-w-160" returnFocus>
        <DialogTitle className="sr-only">发布数据</DialogTitle>
        <div className="shrink-0 px-8 pt-8 pb-4 max-sm:px-5 max-sm:pt-5">
          <PublishedPost
            onClose={() => onOpenChange(false)}
            publication={publication}
            task={task}
          />
        </div>
        <DialogBody className="px-8 pt-3 pb-8 max-sm:px-5 max-sm:pb-5">
          {publication.metrics === null ? (
            <p className="py-14 text-center text-body-sm text-on-surface-muted">{NO_DATA}</p>
          ) : (
            <PublicationData publication={publication} />
          )}
        </DialogBody>
      </DialogSurface>
    </DialogRoot>
  )
}
