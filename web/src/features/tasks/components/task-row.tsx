import { Fragment, useId, useRef, useState, type MouseEvent, type ReactNode } from 'react'
import { MEDIA_VIDEO_ACCEPT } from '@/shared/api/media-upload'
import { Icon, type IconName } from '@/shared/icons'
import { videoSnapshotUrl } from '@/shared/lib/media-url'
import { cn } from '@/shared/lib/utils'
import { compactCount, type Publication } from '@/shared/publications'
import { Button } from '@/shared/ui/button'
import { useFileDropTarget } from '@/shared/ui/file-drop'
import { TooltipContent, TooltipRoot, TooltipTrigger } from '@/shared/ui/tooltip'
import { UserAvatar } from '@/shared/ui/user-avatar'
import type { TaskQuickAction } from '../task-actions'
import { momentShortLabel } from '../task-dates'
import {
  BUSINESS_LINE_LABELS,
  DELIVERY_TYPE_LABELS,
  PRODUCTION_METHOD_LABELS,
  TASK_COUNTRIES,
  TASK_STAGE_LABELS,
  versionLabel,
} from '../task-labels'
import { taskNameLinesOf } from '../task-name'
import { taskNameOf, type Task } from '../tasks.api'
import { useDeliveryDraft, useDeliveryPercent, type DeliveryUploads } from './delivery-uploads'
import { TaskCover } from './task-cover'
import { DeliveryPlayer, PlayMark, type DeliveryVideo } from './task-delivery-videos'
import { FileInput } from './task-product-wall'
import { TaskStageMark } from './task-stage-mark'
import { useEscape } from './use-escape'
import type { RowPick } from './use-task-selection'

const MINOR_CLASS = 'truncate text-label text-on-surface-muted tabular-nums'
const STACK_CLASS = 'flex flex-col justify-center gap-0.5'
const DAY_MS = 24 * 60 * 60 * 1000
// 离期望交付日不到这么多天时用琥珀提醒
const DUE_SOON_DAYS = 3
// 期望交付日已过而单还没交付，提示逾期
const OPEN_STATUSES: ReadonlySet<Task['status']> = new Set(['submitted', 'producing'])

const PLATFORM_ICONS: Readonly<Record<string, IconName>> = {
  Amazon: 'platform-amazon',
  Facebook: 'platform-facebook',
  Instagram: 'platform-instagram',
  TikTok: 'platform-tiktok',
  YouTube: 'platform-youtube',
  抖音: 'platform-tiktok',
}

/** 行的无障碍名称里的单名：有标题时是「#编号 标题」，草稿只有「#编号」。 */
const rowNameOf = (task: Task) =>
  task.title === null ? `#${task.number}` : `#${task.number} ${task.title}`

/** 状态下面的小字：待验收写最新一版，还要再交的写下一版，草稿写最近保存的时刻。 */
const stageNoteOf = (task: Task): string | null => {
  if (task.stage === 'draft') return momentShortLabel(task.updatedAt)
  const latest = task.deliveries.at(-1)?.version
  if (latest === undefined) return null
  if (task.status === 'delivered') return versionLabel(latest)
  return task.status === 'producing' ? versionLabel(latest + 1) : null
}

type TaskRowProps = {
  task: Task
  today: string
  expanded: boolean
  /** 展开时行下面的面板。 */
  panel: ReactNode
  /** 点行展开或收起；按 Esc 收起时没有 `event`。 */
  onToggle: (event?: MouseEvent) => void
  /** 在多选：点行就是勾选。 */
  selecting: boolean
  pick: RowPick
  picked: boolean
  /** `range` 为真时从上一次勾选的那行连选到这一行。 */
  onPick: (range: boolean) => void
  /** 收起时「操作」列的快捷操作，规则见 `quickActionOf`。 */
  quickAction: TaskQuickAction
  /** 验收通过那一版的发布记录（行上「N 播放」用），没有或还没读回来为 undefined。 */
  publication: Publication | undefined
  uploads: DeliveryUploads
  /** 选好或拖进来的交付视频，至少一个文件。 */
  onDeliver: (files: readonly File[]) => void
  onReveal: () => void
  onOpenData: (publication: Publication) => void
}

/**
 * 列表的一行：整行铺着一个展开 / 收起的按钮，格子里另有的按钮（播放、快捷操作）浮在它上面。展开后与下面的面板
 * 合成一张浮起的卡。能交付的行可以直接把视频拖上来。
 */
export function TaskRow({
  expanded,
  onDeliver,
  onOpenData,
  onPick,
  onReveal,
  onToggle,
  panel,
  pick,
  picked,
  publication,
  quickAction,
  selecting,
  task,
  today,
  uploads,
}: TaskRowProps) {
  const toggleRef = useRef<HTMLButtonElement>(null)
  const panelId = useId()
  useEscape(expanded, () => {
    onToggle()
    toggleRef.current?.focus()
  })
  const action =
    expanded || (quickAction === 'published' && publication === undefined) ? null : quickAction
  const drop = useFileDropTarget({ blocked: false, onDirectory: onDeliver, onFiles: onDeliver })
  const note = stageNoteOf(task)
  const spec = [
    PRODUCTION_METHOD_LABELS[task.productionMethod],
    task.durationSeconds === null ? null : `${task.durationSeconds} 秒`,
  ].filter((part) => part !== null)

  return (
    <li
      className="task-item"
      data-drop={action === 'deliver' && drop.dragOver ? '' : undefined}
      data-open={expanded ? '' : undefined}
      data-picked={picked ? '' : undefined}
      data-task={task.id}
      {...(action === 'deliver' ? drop.dragHandlers : {})}
    >
      <div className="task-line">
        <button
          aria-controls={expanded ? panelId : undefined}
          aria-label={`${rowNameOf(task)} ${TASK_STAGE_LABELS[task.stage]}`}
          className="absolute inset-0 cursor-pointer rounded-[inherit] ui-focus-row ui-focus"
          ref={toggleRef}
          type="button"
          {...(selecting
            ? {
                'aria-disabled': pick !== 'free',
                'aria-pressed': picked,
                onClick: (event: MouseEvent) => onPick(event.shiftKey),
              }
            : { 'aria-expanded': expanded, onClick: onToggle })}
        />
        <RowLead onPick={onPick} pick={pick} picked={picked} task={task} />
        <NameCell task={task} />
        <div className="task-cell task-cell-business text-body font-semibold">
          {task.businessLine === null ? <Missing /> : BUSINESS_LINE_LABELS[task.businessLine]}
        </div>
        <div className={cn('task-cell task-cell-requester', STACK_CLASS)}>
          <span className="truncate text-body">{task.creator.name}</span>
          {task.creator.departments.length === 0 ? null : (
            <span className={MINOR_CLASS} title={task.creator.departments.join('、')}>
              {task.creator.departments.join('、')}
            </span>
          )}
        </div>
        <div className={cn('task-cell task-cell-ct', STACK_CLASS)}>
          <CtCell task={task} />
        </div>
        <div className="task-cell task-cell-platform flex items-center gap-1.5 text-body">
          <PlatformMark platform={task.platform} />
          <span className="truncate">{TASK_COUNTRIES[task.country] ?? task.country}</span>
        </div>
        <div className="task-cell task-cell-delivery flex items-center justify-between gap-1.5">
          <span className={cn('min-w-0', STACK_CLASS)}>
            <span className="truncate text-body">{DELIVERY_TYPE_LABELS[task.deliveryType]}</span>
            <span className={MINOR_CLASS}>{spec.join(' · ')}</span>
          </span>
          <LatestVideo hidden={expanded} task={task} />
        </div>
        <div className={cn('task-cell task-cell-stage', STACK_CLASS)}>
          <TaskStageMark stage={task.stage} />
          {note === null ? null : (
            <span className={cn(MINOR_CLASS, task.stage !== 'draft' && 'task-stage-note')}>
              {note}
            </span>
          )}
        </div>
        <div className="task-cell task-cell-handler flex items-center gap-2">
          {task.handler === null ? null : (
            <>
              <UserAvatar
                avatarUrl={task.handler.avatarUrl ?? ''}
                className="size-6 text-caption"
                name={task.handler.name}
              />
              <span className="truncate text-body" title={task.handler.name}>
                {task.handler.name}
              </span>
            </>
          )}
        </div>
        <div className={cn('task-cell task-cell-due', STACK_CLASS)}>
          <DueCell task={task} today={today} />
        </div>
        <div className="task-cell task-cell-action flex items-center justify-end">
          {action === null || selecting ? null : (
            <span className="task-quick">
              <TaskQuickActionButton
                action={action}
                onDeliver={onDeliver}
                onExpand={onToggle}
                onOpenData={onOpenData}
                onReveal={onReveal}
                publication={publication}
                task={task}
                uploads={uploads}
              />
            </span>
          )}
          <Icon
            className={cn(
              'task-chevron text-on-surface-muted transition-transform duration-(--dur-l) ease-(--ease)',
              expanded && 'rotate-180 text-on-surface',
            )}
            decorative
            name="expand"
            size="md"
          />
        </div>
      </div>
      {expanded ? (
        <>
          <div data-part="panel" id={panelId}>
            <div>{panel}</div>
          </div>
          <div aria-hidden className="task-ground" data-part="ground" />
        </>
      ) : null}
    </li>
  )
}

function Missing() {
  return <span className="text-label font-normal text-on-surface-faint">未填</span>
}

/** 行左侧空档里的勾选圆点；已经开始制作的是一把锁。 */
function RowLead({
  onPick,
  pick,
  picked,
  task,
}: {
  task: Task
  pick: RowPick
  picked: boolean
  onPick: (range: boolean) => void
}) {
  if (pick === null) return null
  return (
    <div className="task-lead">
      {pick === 'free' ? (
        <button
          aria-checked={picked}
          aria-label={`选择 #${task.number}`}
          className="task-check ui-focus"
          onClick={(event) => onPick(event.shiftKey)}
          role="checkbox"
          type="button"
        >
          <Icon decorative name="check" size="xs" />
        </button>
      ) : (
        <TooltipRoot>
          <TooltipTrigger asChild>
            <span className="text-on-surface-muted">
              <Icon label="已开始制作，不能撤回或删除" name="locked" size="sm" />
            </span>
          </TooltipTrigger>
          <TooltipContent>已开始制作，不能撤回或删除</TooltipContent>
        </TooltipRoot>
      )}
    </div>
  )
}

function NameCell({ task }: { task: Task }) {
  const { lead, main, rest } = taskNameLinesOf(task)
  return (
    <div className="task-cell task-cell-name flex items-center gap-4">
      <span data-part="cover">
        <TaskCover className="size-13.5" url={task.products[0]?.coverUrl ?? null} />
      </span>
      <span className="task-name-text flex min-w-0 flex-col" title={taskNameOf(task)}>
        {lead === '' ? null : (
          <span className="truncate text-label text-on-surface-variant">{lead}</span>
        )}
        <span className="line-clamp-2 text-body wrap-anywhere">
          <span className="font-semibold">{main}</span>
          {rest.map((part) => (
            <Fragment key={part}>
              _<wbr />
              {part}
            </Fragment>
          ))}
        </span>
        {task.businessLine === null ? null : (
          <span className="task-name-business text-label font-semibold">
            {BUSINESS_LINE_LABELS[task.businessLine]}
          </span>
        )}
      </span>
      <span className="task-name-brief min-w-0 flex-1 text-ui text-on-surface-variant">
        <span className="line-clamp-2 max-w-3xl text-pretty">{task.description}</span>
      </span>
    </div>
  )
}

/** 各款的 CT 去重，保持出现的先后。 */
function CtCell({ task }: { task: Task }) {
  const codes = new Set(task.products.flatMap(({ ct }) => (ct === null ? [] : [ct.code])))
  return [...codes].map((code) => (
    <span className="truncate text-body" key={code}>
      {code}
    </span>
  ))
}

function PlatformMark({ platform }: { platform: string | null }) {
  if (platform === null) return null
  return (
    <span className="shrink-0" title={platform}>
      <Icon label={platform} name={PLATFORM_ICONS[platform] ?? 'web'} size="md" />
    </span>
  )
}

/** 最新一版交付视频的缩略图，点了放大播放；没有视频时不占地方。展开后面板里有大的，这里只留位置。 */
function LatestVideo({ hidden, task }: { task: Task; hidden: boolean }) {
  const [playing, setPlaying] = useState<DeliveryVideo | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  const video = task.deliveries.at(-1)?.video ?? null
  if (video === null) return null
  const poster = videoSnapshotUrl(video.url, 160)
  return (
    <span
      className={cn(
        'task-video grid w-(--task-video-width) shrink-0 place-items-center',
        hidden && 'invisible',
      )}
    >
      <button
        aria-label={`播放 ${video.fileName}`}
        className="relative grid cursor-pointer place-items-center overflow-hidden rounded-sm bg-surface-container-high ui-focus"
        onClick={() => setPlaying(video)}
        type="button"
      >
        {poster === undefined || failed === poster ? (
          <span className="block aspect-video w-(--task-video-width)" />
        ) : (
          <img
            alt=""
            className="max-h-13.5 max-w-(--task-video-width)"
            decoding="async"
            loading="lazy"
            onError={() => setFailed(poster)}
            src={poster}
          />
        )}
        <PlayMark className="size-5.5 [&>svg]:size-3" />
      </button>
      <DeliveryPlayer name={video.fileName} onClose={() => setPlaying(null)} video={playing} />
    </span>
  )
}

function DueCell({ task, today }: { task: Task; today: string }) {
  const { deadline } = task
  if (deadline === null) return <Missing />
  const [year, month, day] = deadline.split('-')
  const days = Math.round((Date.parse(deadline) - Date.parse(today)) / DAY_MS)
  const finished = task.status === 'accepted'
  const overdue = days < 0 && OPEN_STATUSES.has(task.status)
  const note = finished
    ? '已完成'
    : days > 0
      ? `${days} 天后`
      : days === 0
        ? '今天'
        : overdue
          ? '逾期'
          : null
  const soon = !finished && (overdue || (days >= 0 && days <= DUE_SOON_DAYS))
  return (
    <span
      className={cn('flex flex-col gap-0.5 tabular-nums', soon && 'text-warning')}
      title={`期望交付 ${year} 年 ${Number(month)} 月 ${Number(day)} 日`}
    >
      <time className="text-body" dateTime={deadline}>
        {month}/{day}
      </time>
      {note === null ? null : (
        <span className={cn('text-label', !soon && 'text-on-surface-muted')}>{note}</span>
      )}
    </span>
  )
}

type QuickActionProps = {
  action: Exclude<TaskQuickAction, null>
  task: Task
  publication: Publication | undefined
  uploads: DeliveryUploads
  onDeliver: (files: readonly File[]) => void
  onExpand: () => void
  onReveal: () => void
  onOpenData: (publication: Publication) => void
}

/** 「操作」列的快捷操作；无障碍名称带上单号，一列里各行的同名按钮分得清。 */
function TaskQuickActionButton({
  action,
  onDeliver,
  onExpand,
  onOpenData,
  onReveal,
  publication,
  task,
  uploads,
}: QuickActionProps) {
  const subject = `#${task.number}`
  if (action === 'deliver') {
    return (
      <DeliverButton
        onExpand={onExpand}
        onFiles={onDeliver}
        subject={subject}
        taskId={task.id}
        uploads={uploads}
      />
    )
  }
  if (action === 'published') {
    if (publication === undefined) return null
    const views = publication.metrics?.values.views
    return (
      <Button
        aria-label={`查看 ${subject} 的发布数据`}
        className="-mr-2.5 text-ui"
        onClick={() => onOpenData(publication)}
        size="compact"
        variant="ghost"
      >
        {views === undefined ? '发布数据' : `${compactCount(views)} 播放`}
      </Button>
    )
  }
  const label = action === 'accept' ? '去验收' : '去发布'
  return (
    <Button
      aria-label={`${label} ${subject}`}
      className="-mr-2.5 text-ui"
      onClick={onReveal}
      size="compact"
      trailingIcon="next"
      variant="ghost"
    >
      {label}
    </Button>
  )
}

/** 行上的「上传交付」；已经选好视频的写到了哪一步，点了展开接着提交。 */
function DeliverButton({
  onExpand,
  onFiles,
  subject,
  taskId,
  uploads,
}: {
  subject: string
  taskId: string
  uploads: DeliveryUploads
  onFiles: (files: readonly File[]) => void
  onExpand: () => void
}) {
  const fileRef = useRef<HTMLInputElement>(null)
  const { upload } = useDeliveryDraft(uploads, taskId)
  const percent = useDeliveryPercent(uploads, taskId)
  if (upload !== null) {
    const text =
      upload.state === 'uploading'
        ? `上传中 ${percent}%`
        : upload.state === 'failed'
          ? '上传失败'
          : '待提交'
    return (
      <Button
        aria-label={`${text} ${subject}`}
        className={cn('-mr-2.5 text-ui tabular-nums', upload.state === 'failed' && 'text-error')}
        onClick={onExpand}
        size="compact"
        variant="ghost"
      >
        {text}
      </Button>
    )
  }
  return (
    <>
      <Button
        aria-label={`上传交付 ${subject}`}
        className="task-deliver text-ui"
        leadingIcon="upload"
        onClick={() => fileRef.current?.click()}
        size="compact"
        title="点击或拖入视频"
        variant="ghost"
      >
        <span>
          <span className="task-deliver-verb">上传</span>交付
        </span>
      </Button>
      <FileInput
        accept={MEDIA_VIDEO_ACCEPT}
        fileRef={fileRef}
        label={`交付视频 ${subject}`}
        multiple={false}
        onFiles={onFiles}
      />
    </>
  )
}
