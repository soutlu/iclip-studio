import { useEffect, useEffectEvent, useId, useRef, useState, type ReactNode } from 'react'
import { Icon } from '@/shared/icons'
import { imageThumbnailUrl } from '@/shared/lib/media-url'
import { cn } from '@/shared/lib/utils'
import { compactCount, type Publication } from '@/shared/publications'
import { Button } from '@/shared/ui/button'
import { TooltipContent, TooltipRoot, TooltipTrigger } from '@/shared/ui/tooltip'
import { UserAvatar } from '@/shared/ui/user-avatar'
import type { TaskQuickAction } from '../task-actions'
import {
  DELIVERY_TYPE_LABELS,
  PRODUCTION_METHOD_LABELS,
  TASK_COUNTRIES,
  TASK_STAGE_LABELS,
} from '../task-labels'
import { taskNameOf, type Task } from '../tasks.api'
import { TASK_ACTION_CELL, TASK_COLUMN_SHOWN, TASK_COLUMNS_CLASS } from './task-columns'
import { TaskStatusTag } from './task-status-tag'

// 窄时没有表头：需求占两行，状态与期望交付在右侧上下叠放，箭头在最右
const NARROW_PLACE = {
  task: 'row-span-2 @2xl:row-span-1',
  stage:
    'col-start-2 row-start-1 justify-self-end @2xl:col-start-auto @2xl:row-start-auto @2xl:justify-self-start',
  due: 'col-start-2 row-start-2 @2xl:col-start-auto @2xl:row-start-auto',
  action:
    'col-start-3 row-span-2 row-start-1 @2xl:col-start-auto @2xl:row-span-1 @2xl:row-start-auto',
} as const

const MINOR_CLASS = 'truncate text-label text-on-surface-muted tabular-nums'
const STACK_CLASS = 'min-w-0 flex-col justify-center gap-0.5'

// 期望交付日已过而单还没交付，提示逾期
const OPEN_STATUSES: ReadonlySet<Task['status']> = new Set(['submitted', 'producing'])

/** 行的无障碍名称里的单名：有标题时是「#编号 标题」，草稿只有「#编号」。 */
const rowNameOf = (task: Task) =>
  task.title === null ? `#${task.number}` : `#${task.number} ${task.title}`

/** 各款的 CT 去重，保持出现的先后。 */
const ctsOf = (task: Task) => [
  ...new Map(task.products.flatMap(({ ct }) => (ct === null ? [] : [[ct.code, ct.name]]))),
]

type TaskRowProps = {
  task: Task
  /** 当前用户；当前处理人是自己时写「我」。 */
  meId: string | undefined
  today: string
  expanded: boolean
  /** 展开时行下面的面板。 */
  panel: ReactNode
  onToggle: () => void
  /** 收起时「操作」列的快捷操作，规则见 `quickActionOf`。 */
  quickAction: TaskQuickAction
  /** 验收通过那一版的发布记录（行上「N 播放」用），没有或还没读回来为 undefined。 */
  publication: Publication | undefined
  onDeliver: () => void
  onReveal: () => void
  onOpenData: (publication: Publication) => void
}

/**
 * 列表的一行：整行是展开 / 收起的按钮，展开后与下面的面板合成一块浅底圆角块。「操作」列的快捷操作叠在行按钮
 * 留出的那一列上，是行按钮的兄弟节点，点它不会展开整行（「去验收」「去发布」本身就是展开）。
 */
export function TaskRow({
  expanded,
  meId,
  onDeliver,
  onOpenData,
  onReveal,
  onToggle,
  panel,
  publication,
  quickAction,
  task,
  today,
}: TaskRowProps) {
  const toggleRef = useRef<HTMLButtonElement>(null)
  const panelId = useId()
  const collapse = () => {
    onToggle()
    toggleRef.current?.focus()
  }
  useEscapeCollapse(expanded, collapse)
  const itemRef = useRef<HTMLLIElement>(null)
  // 展开后把这一行连同面板带进视野（放不下时行顶对齐）；带着 ?task= 进来时也一样
  useEffect(() => {
    if (expanded) itemRef.current?.scrollIntoView({ block: 'nearest' })
  }, [expanded])
  const action =
    expanded || (quickAction === 'published' && publication === undefined) ? null : quickAction
  const [first] = task.products
  const cts = ctsOf(task)
  const overdue = task.deadline !== null && task.deadline < today && OPEN_STATUSES.has(task.status)
  const styleNo = first?.styleNo ?? ''
  const style = task.products.length > 1 ? `${styleNo} 等 ${task.products.length} 款` : styleNo
  const spec = [
    PRODUCTION_METHOD_LABELS[task.productionMethod],
    task.durationSeconds === null ? null : `${task.durationSeconds} 秒`,
  ].filter((part) => part !== null)
  const name = taskNameOf(task)

  return (
    <li
      className={cn('flex flex-col', expanded && 'rounded-xl bg-surface-container-low')}
      ref={itemRef}
    >
      <div className="relative">
        <button
          aria-controls={expanded ? panelId : undefined}
          aria-expanded={expanded}
          aria-label={`${rowNameOf(task)} ${TASK_STAGE_LABELS[task.stage]}`}
          className={cn(
            'grid w-full ui-state cursor-pointer items-center gap-y-1 rounded-md px-2 py-3 text-left text-on-surface ui-focus @2xl:px-3',
            expanded && 'rounded-b-none',
            TASK_COLUMNS_CLASS,
          )}
          onClick={onToggle}
          ref={toggleRef}
          type="button"
        >
          <span className={cn('flex min-w-0 items-center gap-3', NARROW_PLACE.task)}>
            <TaskCover key={first?.coverUrl ?? 'none'} url={first?.coverUrl ?? null} />
            <span className="flex min-w-0 flex-col gap-0.5">
              <Hint label={name}>
                <span className="truncate text-body font-medium">{name}</span>
              </Hint>
              <span className={cn(MINOR_CLASS, 'flex gap-1.5')}>
                {style === '' ? null : <span className="min-w-0 truncate">{style}</span>}
                {style === '' ? null : <span aria-hidden>·</span>}
                <span className="shrink-0">#{task.number}</span>
                {cts.length === 0 ? null : (
                  <span className="flex shrink-0 gap-1.5 @5xl:hidden">
                    <span aria-hidden>·</span>
                    {cts.map(([code]) => code).join('、')}
                  </span>
                )}
              </span>
            </span>
          </span>

          <span className={cn(TASK_COLUMN_SHOWN.ct, STACK_CLASS, 'text-body')}>
            {cts.length === 0 ? (
              <span className="text-on-surface-faint">—</span>
            ) : (
              cts.map(([code, ctName]) => (
                <Hint key={code} label={ctName}>
                  <span className="truncate">{code}</span>
                </Hint>
              ))
            )}
          </span>

          <span className={cn(TASK_COLUMN_SHOWN.platform, STACK_CLASS)}>
            {task.platform === null ? null : (
              <span className="truncate text-body">{task.platform}</span>
            )}
            <span className={MINOR_CLASS}>{TASK_COUNTRIES[task.country] ?? task.country}</span>
          </span>

          <span className={cn(TASK_COLUMN_SHOWN.delivery, STACK_CLASS)}>
            <span className="truncate text-body">{DELIVERY_TYPE_LABELS[task.deliveryType]}</span>
            <span className={MINOR_CLASS}>{spec.join(' · ')}</span>
          </span>

          <span className={cn('flex', NARROW_PLACE.stage)}>
            <TaskStatusTag stage={task.stage} />
          </span>

          <span className={cn(TASK_COLUMN_SHOWN.handler, 'min-w-0 items-center gap-2')}>
            <HandlerCell handler={task.handler} meId={meId} />
          </span>

          <TaskDue deadline={task.deadline} overdue={overdue} />

          <span
            className={cn('grid place-items-center text-on-surface-variant', NARROW_PLACE.action)}
          >
            {/* 有快捷操作时箭头只在不放快捷操作的窄宽度下出现 */}
            <Icon
              className={cn(action !== null && '@2xl:hidden')}
              decorative
              name={expanded ? 'collapse' : 'expand'}
              size="sm"
            />
          </span>
        </button>
        {action === null ? null : (
          <div
            className={cn(
              'pointer-events-none absolute inset-y-0 right-2 items-center justify-center @2xl:right-3',
              TASK_ACTION_CELL,
            )}
          >
            <span className="pointer-events-auto">
              <TaskQuickActionButton
                action={action}
                onDeliver={onDeliver}
                onOpenData={onOpenData}
                onReveal={onReveal}
                publication={publication}
                task={task}
              />
            </span>
          </div>
        )}
      </div>
      {expanded ? <div id={panelId}>{panel}</div> : null}
    </li>
  )
}

type QuickActionProps = {
  action: Exclude<TaskQuickAction, null>
  task: Task
  publication: Publication | undefined
  onDeliver: () => void
  onReveal: () => void
  onOpenData: (publication: Publication) => void
}

/** 「操作」列的快捷操作；无障碍名称带上单号，一列里各行的同名按钮分得清。 */
function TaskQuickActionButton({
  action,
  onDeliver,
  onOpenData,
  onReveal,
  publication,
  task,
}: QuickActionProps) {
  const subject = `#${task.number}`
  if (action === 'deliver') {
    return (
      <Button
        aria-label={`提交交付物 ${subject}`}
        leadingIcon="upload"
        onClick={onDeliver}
        size="compact"
        variant="outlined"
      >
        提交交付物
      </Button>
    )
  }
  if (action === 'published') {
    if (publication === undefined) return null
    const views = publication.metrics?.values.views
    return (
      <Button
        aria-label={`查看 ${subject} 的发布数据`}
        leadingIcon="chart"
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
      onClick={onReveal}
      size="compact"
      trailingIcon="next"
      variant="ghost"
    >
      {label}
    </Button>
  )
}

const FIELD_SELECTOR = 'input, textarea, select'
// 开着的弹窗、弹层、菜单与放大图都按自己的方式用掉 Esc
const OPEN_LAYER_SELECTOR = '[role="dialog"], [role="alertdialog"], [role="menu"]'

/** 展开时，没有弹窗、弹层或菜单开着，焦点也不在输入框里，Esc 收起。 */
function useEscapeCollapse(active: boolean, onCollapse: () => void) {
  const collapse = useEffectEvent(onCollapse)
  useEffect(() => {
    if (!active) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return
      const target = event.target
      if (
        target instanceof HTMLElement &&
        (target.isContentEditable || target.closest(FIELD_SELECTOR) !== null)
      ) {
        return
      }
      if (document.querySelector(OPEN_LAYER_SELECTOR) !== null) return
      collapse()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [active])
}

/** 悬停给全文；行本身是按钮，提示挂在文字上，不另加可聚焦的东西。 */
function Hint({ label, children }: { label: string; children: ReactNode }) {
  return (
    <TooltipRoot>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent className="wrap-anywhere">{label}</TooltipContent>
    </TooltipRoot>
  )
}

function HandlerCell({ handler, meId }: { handler: Task['handler']; meId: string | undefined }) {
  if (handler === null) return <span className="text-body text-on-surface-faint">—</span>
  return (
    <>
      <UserAvatar
        avatarUrl={handler.avatarUrl ?? ''}
        className="size-6 text-caption"
        name={handler.name}
      />
      <span className="truncate text-body">{handler.id === meId ? '我' : handler.name}</span>
    </>
  )
}

function TaskDue({ deadline, overdue }: { deadline: string | null; overdue: boolean }) {
  const place = cn('justify-self-end @2xl:justify-self-start', NARROW_PLACE.due)
  if (deadline === null) {
    return <span className={cn(place, 'text-body text-on-surface-faint')}>—</span>
  }
  const [year, month, day] = deadline.split('-')
  return (
    <span
      className={cn(
        place,
        'flex flex-col items-end text-body tabular-nums @2xl:items-start',
        overdue && 'text-warning',
      )}
      title={`期望交付 ${year} 年 ${Number(month)} 月 ${Number(day)} 日`}
    >
      <time dateTime={deadline}>
        {month}/{day}
      </time>
      {overdue ? <span className="text-label">逾期</span> : null}
    </span>
  )
}

/** 需求单的方形封面（第一款的封面图），读不到或没有时是图片图标；行与弹窗的上下文行共用。 */
export function TaskCover({ url }: { url: string | null }) {
  const [failed, setFailed] = useState(false)
  return (
    <span className="relative grid size-12 shrink-0 place-items-center overflow-hidden rounded-md bg-surface-container-low after:pointer-events-none after:absolute after:inset-0 after:rounded-[inherit] after:inset-ring after:inset-ring-hairline">
      {url === null || failed ? (
        <Icon className="text-outline-variant" decorative name="image" size="lg" />
      ) : (
        <img
          alt=""
          className="size-full object-cover"
          decoding="async"
          loading="lazy"
          onError={() => setFailed(true)}
          src={imageThumbnailUrl(url, 'resize,s_160/format,webp')}
        />
      )}
    </span>
  )
}
