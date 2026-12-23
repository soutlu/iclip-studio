import { useRef, useState, type ReactNode } from 'react'
import { TaskDescription, TaskFeedbacks } from '@/features/tasks/components/task-brief-parts'
import { TaskRecordList } from '@/features/tasks/components/task-record-list'
import { TaskStepLine } from '@/features/tasks/components/task-step-line'
import { usePanelLayout } from '@/features/tasks/components/use-panel-layout'
import type { MediaRatios } from '@/features/tasks/media-ratios'
import { taskStepsOf } from '@/features/tasks/task-steps'
import { Icon, type IconName } from '@/shared/icons'
import { Button } from '@/shared/ui/button'
import { UserAvatar } from '@/shared/ui/user-avatar'
import { PanelMaterials } from './panel-materials'
import { InlineViewer } from './panel-viewer'
import { useCopyState } from './use-copy-state'
import type { PanelViewer } from './use-panel-viewer'
import type { TaskDetailView } from './views'
import '@/features/tasks/components/task-panel.css'

/** 面板要写的内容；草稿没有制作人、交付与各步的时刻。 */
export type PanelTask = Pick<
  TaskDetailView,
  | 'claimed_at'
  | 'creator'
  | 'creator_departments'
  | 'deliveries'
  | 'delivery_type'
  | 'description'
  | 'duration_seconds'
  | 'events'
  | 'number'
  | 'platform'
  | 'producer'
  | 'production_method'
  | 'products'
  | 'references'
  | 'stage'
  | 'started_at'
  | 'status'
  | 'submitted_at'
  | 'title'
>

type TaskPanelProps = {
  task: PanelTask
  ratios: MediaRatios
  viewer: PanelViewer
  /** 左边的交付视频和它的宽高比；还没有交付时为 null，左边放素材。 */
  delivery: { content: ReactNode; ratio: number } | null
  /** 底部栏右侧的按钮。 */
  actions: ReactNode
  /** 底部栏里原地确认时，代替整条底部栏。 */
  confirm: ReactNode
  /** 底部栏上面的内容：报错、意见框。 */
  children?: ReactNode
}

/**
 * 一张单展开的内容，与网页列表里展开的面板同一套排布：左边是交付视频，没有时右边占满；右边从上到下是提交人、
 * 需求描述、规格、修改意见、各款产品图、参考视频与时间轴；底部是处理记录、复制名称和当前能做的动作。
 */
export function TaskPanel({
  actions,
  children,
  confirm,
  delivery,
  ratios,
  task,
  viewer,
}: TaskPanelProps) {
  const sectionRef = useRef<HTMLElement>(null)
  usePanelLayout(sectionRef, delivery?.ratio ?? null)
  const [recordsShown, setRecordsShown] = useState(false)
  const latest = task.deliveries.at(-1)
  return (
    <section
      aria-label="需求内容"
      className="group/panel @container/panel flex flex-col gap-4 px-4 pt-2 pb-4 @lg:px-5"
      ref={sectionRef}
    >
      <div
        className="task-panel-body"
        data-part="body"
        data-video={delivery === null ? undefined : delivery.ratio < 1 ? 'portrait' : 'landscape'}
      >
        {delivery?.content}
        <div className="task-panel-brief flex flex-col gap-3.5" data-part="brief">
          <Requester departments={task.creator_departments} name={task.creator} />
          <div className="flex">
            <TaskDescription compact={delivery !== null} text={task.description} />
          </div>
          <Facts task={task} />
          <TaskFeedbacks deliveries={task.deliveries} />
        </div>
        <PanelMaterials
          products={task.products}
          ratios={ratios}
          references={task.references}
          viewer={viewer}
        />
        <TaskStepLine
          steps={taskStepsOf({
            acceptedAt: latest?.outcome === 'accepted' ? latest.resolved_at : null,
            claimedAt: task.claimed_at,
            creatorName: task.creator,
            deliveredAt: latest?.delivered_at ?? null,
            platform: task.platform,
            producerName: task.producer,
            publishedAt: null,
            stage: task.stage,
            startedAt: task.started_at,
            status: task.status,
            submittedAt: task.submitted_at,
          })}
        />
      </div>
      <InlineViewer viewer={viewer} />
      {recordsShown ? (
        <TaskRecordList
          feedbackOf={(version) =>
            task.deliveries.find((each) => each.version === version)?.feedback ?? null
          }
          records={task.events.map((event) => ({ ...event, userName: event.user }))}
        />
      ) : null}
      {children}
      <div
        aria-label="需求单操作"
        className="-ml-2.5 flex min-h-9 items-center gap-x-4 gap-y-2 group-data-[size=narrow]/panel:gap-x-1"
        role="group"
      >
        {confirm ?? (
          <>
            <div className="flex shrink-0 items-center gap-0.5">
              <PanelLink
                expanded={recordsShown}
                icon="history"
                label="处理记录"
                onClick={() => setRecordsShown((shown) => !shown)}
              />
              {task.title === null ? null : <CopyName title={task.title} />}
            </div>
            <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-1.5">
              {actions}
            </div>
          </>
        )}
      </div>
    </section>
  )
}

function Requester({ departments, name }: { name: string; departments: readonly string[] }) {
  return (
    <p className="flex min-w-0 items-center gap-2.5" title="提交人">
      <UserAvatar avatarUrl="" name={name} />
      <b className="truncate text-body font-semibold">{name}</b>
      <span className="truncate text-label text-on-surface-muted">{departments.join('、')}</span>
    </p>
  )
}

/** CT、交付类型、制作方式与时长。 */
function Facts({ task }: { task: PanelTask }) {
  const cts = [...new Set(task.products.flatMap(({ ct }) => (ct === null ? [] : [ct])))]
  const facts: { icon: IconName; label: string; text: string }[] = [
    { icon: 'tag', label: 'CT', text: cts.join('、') },
    { icon: 'video-type', label: '交付类型', text: task.delivery_type },
    {
      icon: task.production_method === 'AI' ? 'sparkles' : 'camera',
      label: '制作方式',
      text: task.production_method,
    },
    {
      icon: 'timeout',
      label: '视频时长',
      text: task.duration_seconds === null ? '' : `${task.duration_seconds} 秒`,
    },
  ]
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1.5 text-ui text-on-surface-variant">
      {facts.map(({ icon, label, text }) =>
        text === '' ? null : (
          <li className="flex items-center gap-1.5" key={label}>
            <Icon label={label} name={icon} size="sm" />
            {text}
          </li>
        ),
      )}
    </ul>
  )
}

const COPY_LOOKS = {
  copied: { icon: 'check', label: '已复制' },
  failed: { icon: 'warning', label: '复制失败' },
  idle: { icon: 'copy', label: '复制名称' },
} as const satisfies Record<string, { icon: IconName; label: string }>

function CopyName({ title }: { title: string }) {
  const { copy, state } = useCopyState()
  return <PanelLink {...COPY_LOOKS[state ?? 'idle']} onClick={() => void copy(title)} />
}

/** 底部栏左侧的一个入口，窄时只留图标。 */
function PanelLink({
  expanded,
  icon,
  label,
  onClick,
}: {
  icon: IconName
  label: string
  expanded?: boolean
  onClick: () => void
}) {
  return (
    <Button
      aria-expanded={expanded}
      className="px-2.5 text-ui text-on-surface-variant hover:text-on-surface"
      leadingIcon={icon}
      onClick={onClick}
      size="md"
      title={label}
      variant="ghost"
    >
      <span className="group-data-[size=narrow]/panel:sr-only">{label}</span>
    </Button>
  )
}
