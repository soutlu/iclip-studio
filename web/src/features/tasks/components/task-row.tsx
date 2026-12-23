import { useId, useRef, type MouseEvent, type ReactNode } from 'react'
import { MEDIA_VIDEO_ACCEPT } from '@/shared/api/media-upload'
import { Icon } from '@/shared/icons'
import { cn } from '@/shared/lib/utils'
import { compactCount, type Publication } from '@/shared/publications'
import { Button } from '@/shared/ui/button'
import { useFileDropTarget } from '@/shared/ui/file-drop'
import { TooltipContent, TooltipRoot, TooltipTrigger } from '@/shared/ui/tooltip'
import { groupByStyle } from '../style-groups'
import type { TaskQuickAction } from '../task-actions'
import {
  BUSINESS_LINE_LABELS,
  PRODUCTION_METHOD_LABELS,
  TASK_COUNTRIES,
  TASK_STAGE_LABELS,
} from '../task-labels'
import { taskRowNameOf } from '../task-name'
import { taskCtTextOf, type Task } from '../tasks.api'
import { useDeliveryDraft, useDeliveryPercent, type DeliveryUploads } from './delivery-uploads'
import { TaskCover, TaskCoverMosaic } from './task-cover'
import { MissingText, PlatformMark, TaskDue } from './task-line-parts'
import { FileInput } from './file-input'
import { TaskStageIcon } from './task-stage-mark'
import { useEscape } from './use-escape'
import type { RowPick } from './use-task-selection'

type TaskRowProps = {
  task: Task
  today: string
  expanded: boolean
  /** 展开时行下面的面板。 */
  panel: ReactNode
  /** 点行展开或收起；按 Esc 收起时没有 `event`。 */
  onToggle: (event?: MouseEvent) => void
  /** 列表里有勾选：Esc 先放弃勾选，不收起这一行。 */
  selecting: boolean
  pick: RowPick
  picked: boolean
  /** `range` 为真时从上一次勾选的那行连选到这一行。 */
  onPick: (range: boolean) => void
  /** 收起时行尾的快捷操作，规则见 `quickActionOf`。 */
  quickAction: TaskQuickAction
  /** 验收通过那一版的发布记录（行上「N 播放」用），没有或还没读回来为 undefined。 */
  publication: Publication | undefined
  uploads: DeliveryUploads
  /** 选好或拖进来的交付视频，至少一个文件。 */
  onDeliver: (files: readonly File[]) => void
  onOpenData: (publication: Publication) => void
}

/**
 * 列表的一行：整行铺着一个展开 / 收起的按钮，格子里的快捷操作浮在它上面。每格只写一行，其余的在面板里看。
 * 展开后与下面的面板合成一张浮起的卡。能交付的行可以直接把视频拖上来。
 */
export function TaskRow({
  expanded,
  onDeliver,
  onOpenData,
  onPick,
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
  useEscape(expanded && !selecting, () => {
    onToggle()
    toggleRef.current?.focus()
  })
  const action =
    expanded || (quickAction === 'published' && publication === undefined) ? null : quickAction
  const drop = useFileDropTarget({ blocked: false, onDirectory: onDeliver, onFiles: onDeliver })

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
          aria-expanded={expanded}
          aria-label={`${taskRowNameOf(task)} ${TASK_STAGE_LABELS[task.stage]}`}
          className="absolute inset-0 cursor-pointer rounded-[inherit] ui-focus-row ui-focus"
          onClick={onToggle}
          ref={toggleRef}
          type="button"
        />
        <RowLead onPick={onPick} pick={pick} picked={picked} task={task} />
        <NameCell task={task} />
        <div className="task-cell task-cell-business text-body font-medium">
          {task.businessLine === null ? <MissingText /> : BUSINESS_LINE_LABELS[task.businessLine]}
        </div>
        <div className="task-cell task-cell-ct truncate text-body text-on-surface-variant">
          {taskCtTextOf(task)}
        </div>
        <div className="task-cell task-cell-method text-body font-medium">
          {PRODUCTION_METHOD_LABELS[task.productionMethod]}
        </div>
        <div className="task-cell task-cell-platform flex items-center gap-1.5 text-body text-on-surface-variant">
          <PlatformMark className="text-on-surface-muted" platform={task.platform} size="sm" />
          <span className="truncate">{TASK_COUNTRIES[task.country] ?? task.country}</span>
        </div>
        <div className="task-cell task-cell-stage flex items-center gap-2 text-body whitespace-nowrap">
          <TaskStageIcon className="size-4" stage={task.stage} />
          {TASK_STAGE_LABELS[task.stage]}
        </div>
        <div className="task-cell task-cell-due text-body">
          <TaskDue deadline={task.deadline} inline status={task.status} today={today} />
        </div>
        <div className="task-cell task-cell-handler truncate text-body text-on-surface-variant">
          {task.handler?.name}
        </div>
        <div className="task-cell task-cell-requester truncate text-body text-on-surface-variant">
          {task.creator.name}
        </div>
        <div className="task-cell task-cell-action flex items-center justify-end">
          {action === null ? null : action === 'accept' || action === 'publish' ? (
            // 整行点开就能做，这里只说明轮到做什么
            <span aria-hidden className="task-quick text-ui font-medium" data-hint>
              {action === 'accept' ? '验收' : '发布'}
            </span>
          ) : (
            <span className="task-quick">
              {action === 'deliver' ? (
                <DeliverButton
                  onExpand={onToggle}
                  onFiles={onDeliver}
                  subject={`#${task.number}`}
                  taskId={task.id}
                  uploads={uploads}
                />
              ) : (
                <PublicationViews
                  onOpen={onOpenData}
                  publication={publication}
                  subject={`#${task.number}`}
                />
              )}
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
      {pick !== 'locked' ? (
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

/** 封面、编号与款号。多款时拼几款的封面，写第一款和一共几款；草稿没填款号的那几款不算。 */
function NameCell({ task }: { task: Task }) {
  const styles = groupByStyle(task.products, ({ styleNo }) => styleNo)
    .filter(({ styleNo }) => styleNo !== '')
    .map(({ colors, styleNo }) => ({ coverUrl: colors[0]?.product.coverUrl ?? null, styleNo }))
  const [first] = styles
  return (
    <div className="task-cell task-cell-name flex items-center gap-3.5">
      <span data-part="cover">
        {styles.length > 1 ? (
          <TaskCoverMosaic className="size-11" styles={styles} />
        ) : (
          <TaskCover className="size-11" url={first?.coverUrl ?? null} />
        )}
      </span>
      <span className="task-name-text text-body">
        <span className="task-name-number text-on-surface-muted tabular-nums">#{task.number}</span>
        <span className="task-name-styles">
          {first === undefined ? (
            <MissingText />
          ) : (
            <span className="truncate font-semibold">{first.styleNo}</span>
          )}
          {styles.length > 1 ? (
            <span className="shrink-0 text-on-surface-variant">等 {styles.length} 款</span>
          ) : null}
        </span>
        {/* 最窄时没有这两列，写在款号下面 */}
        {task.businessLine === null ? null : (
          <span className="task-name-minor text-label font-medium">
            {BUSINESS_LINE_LABELS[task.businessLine]}
          </span>
        )}
        <span className="task-name-minor text-label font-medium">
          {PRODUCTION_METHOD_LABELS[task.productionMethod]}
        </span>
      </span>
    </div>
  )
}

/** 已发布的单有多少播放，点了看发布数据；平台还没给数据时写明没有。 */
function PublicationViews({
  onOpen,
  publication,
  subject,
}: {
  subject: string
  publication: Publication | undefined
  onOpen: (publication: Publication) => void
}) {
  if (publication === undefined) return null
  const views = publication.metrics?.values.views
  if (views === undefined) return <span className="text-ui text-on-surface-muted">暂无数据</span>
  return (
    <Button
      aria-label={`查看 ${subject} 的发布数据`}
      className="-mr-2.5 text-ui text-on-surface-variant"
      onClick={() => onOpen(publication)}
      size="compact"
      variant="ghost"
    >
      {`${compactCount(views)} 播放`}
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
        className="task-deliver -mr-2.5 text-ui"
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
