import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from 'react'
import { hasPermission, PERMISSION, useUser } from '@/shared/auth'
import { copyText } from '@/shared/lib/clipboard'
import {
  PublicationDataBrief,
  PublicationStatusLine,
  useTaskPublications,
  type Publication,
} from '@/shared/publications'
import { Button, IconButton } from '@/shared/ui/button'
import { DialogBody, DialogHeader, DialogRoot, DialogSurface } from '@/shared/ui/dialog'
import { MenuItem, MenuRoot, MenuSeparator, MenuSurface, MenuTrigger } from '@/shared/ui/menu'
import { TabsContent, TabsList, TabsRoot, TabsTrigger } from '@/shared/ui/tabs'
import { toast } from '@/shared/ui/toast'
import {
  canEditProductImages,
  panelActionsOf,
  taskActionsOf,
  type TaskPanelActions,
} from '../task-actions'
import type { TaskCreationStarter } from '../task-creation'
import {
  acceptedDeliveryOf,
  pendingDeliveryOf,
  useTasksFollowPublications,
  type Task,
} from '../tasks.api'
import { TaskActionDialogs } from './task-action-dialogs'
import { ACTION_LOOKS, startBlockedOf } from './task-action-looks'
import { TaskBrief } from './task-brief'
import { StartCreation, TaskActionButtons } from './task-panel-actions'
import { TaskPanelProducts } from './task-panel-products'
import { PublishedPost, TaskPublicationDialog } from './task-publication'
import { TaskEventList, TaskRecordsDialog, TaskTimeline } from './task-timeline'
import { useProductImageDrafts, type ProductImageSaving } from './use-product-image-drafts'
import { useTaskActionRunner, type TaskActionRunner } from './use-task-action-runner'

type TaskPanelProps = {
  task: Task
  creation: TaskCreationStarter
  /** 「关联对话」弹窗的内容，由路由注入（需求单不能引用对话功能）。 */
  relatedContent: (taskId: string) => ReactNode
  /** 草稿删掉之后。 */
  onDeleted: () => void
  /** 从行上「去验收」「去发布」展开：把动作行带进视野并聚焦主按钮，做完调 `onRevealed`。 */
  revealActions: boolean
  onRevealed: () => void
}

/**
 * 列表里展开的需求单面板。头部是下单人、制作人与「关联对话」「处理记录」「⋯」；左栏需求商品与需求信息，
 * 右栏交付时间线（还没有交付时是处理记录），已发布时右栏分「发布数据」「交付时间线」两页；底部动作行。
 * 窄时两栏上下叠放。
 */
export function TaskPanel({
  creation,
  onDeleted,
  onRevealed,
  relatedContent,
  revealActions,
  task,
}: TaskPanelProps) {
  const user = useUser().data
  const userId = user?.id ?? null
  const canWrite = hasPermission(user, PERMISSION.tasksWrite)
  const canRun = hasPermission(user, PERMISSION.agentRun)
  // 未保存的产品图放在面板这一层：动作行要用；收起或换单时整块重来，改动直接丢弃
  const images = useProductImageDrafts(task, canEditProductImages(task, userId, canWrite))
  // 当前这一版：待验收的那版，没有时是验收通过的那版；只有带视频的版本才可能被发布
  const current = pendingDeliveryOf(task) ?? acceptedDeliveryOf(task)
  const publications = useTaskPublications(current?.video ? task.id : null)
  useTasksFollowPublications(publications.data)
  const record =
    current === null ? undefined : publications.data?.find((item) => item.deliveryId === current.id)
  const actions = panelActionsOf(
    taskActionsOf(task, userId, canWrite, images.saveState.pending, {
      canPublish: hasPermission(user, PERMISSION.publicationsPublish),
      publications: publications.data,
    }),
  )
  const runner = useTaskActionRunner({ onDeleted, record, task })
  const [position, setPosition] = useState(0)
  const [records, setRecords] = useState(false)
  const [related, setRelated] = useState(false)
  const [data, setData] = useState(false)
  const published = record?.status === 'published' ? record : undefined

  const footerRef = useRef<HTMLDivElement>(null)
  const hasActions = actions.primary.length > 0
  const revealed = useEffectEvent(onRevealed)
  useEffect(() => {
    if (!revealActions || !hasActions) return
    const footer = footerRef.current
    footer?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
    // 主按钮是动作行最后一个
    const buttons = footer?.querySelectorAll<HTMLButtonElement>('button')
    buttons?.[buttons.length - 1]?.focus({ preventScroll: true })
    revealed()
  }, [hasActions, revealActions])

  return (
    <section
      aria-label="需求详情"
      className="@container/panel flex flex-col gap-4 border-t border-hairline px-2 pt-3 pb-4 @2xl:px-3"
    >
      <PanelHeader
        actions={actions}
        onOpenRecords={() => setRecords(true)}
        onOpenRelated={() => setRelated(true)}
        runner={runner}
        task={task}
      />
      <div className="grid grid-cols-1 gap-6 @3xl/panel:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] @3xl/panel:gap-0">
        <div className="flex min-w-0 flex-col gap-5 @3xl/panel:border-r @3xl/panel:border-hairline @3xl/panel:pr-6">
          <TaskPanelProducts
            editing={images.editing}
            onPositionChange={setPosition}
            position={position}
            task={task}
          />
          <TaskBrief
            canRetry={
              canWrite &&
              userId !== null &&
              (task.creator.id === userId || task.producer?.id === userId)
            }
            position={position}
            task={task}
          />
        </div>
        <div className="flex min-w-0 flex-col gap-4 @3xl/panel:pl-6">
          {published === undefined ? (
            <RightTimeline task={task} />
          ) : (
            <PublishedTabs onOpenData={() => setData(true)} publication={published} task={task} />
          )}
          <ActionRow
            actions={actions}
            canRun={canRun}
            creation={creation}
            footerRef={footerRef}
            images={images.saveState}
            record={record}
            runner={runner}
            task={task}
          />
        </div>
      </div>

      <TaskActionDialogs runner={runner} task={task} />
      <TaskRecordsDialog onOpenChange={setRecords} open={records} task={task} />
      <DialogRoot onOpenChange={setRelated} open={related}>
        <DialogSurface aria-describedby={undefined} className="max-w-xl" returnFocus>
          <DialogHeader
            actions={
              [...actions.secondary, ...actions.primary].includes('startCreation') ? (
                <StartCreation
                  blocked={startBlockedOf(canRun, images.saveState)}
                  creation={creation}
                  task={task}
                  variant="outlined"
                />
              ) : null
            }
            closeLabel="关闭"
            title="关联对话"
          />
          <DialogBody>{related ? relatedContent(task.id) : null}</DialogBody>
        </DialogSurface>
      </DialogRoot>
      {published === undefined ? null : (
        <TaskPublicationDialog
          onOpenChange={setData}
          open={data}
          publication={published}
          task={task}
        />
      )}
    </section>
  )
}

type PanelHeaderProps = {
  task: Task
  actions: TaskPanelActions
  runner: TaskActionRunner
  onOpenRecords: () => void
  onOpenRelated: () => void
}

/** 头部：左侧下单人与制作人；右侧「关联对话」「处理记录」和「⋯」菜单。 */
function PanelHeader({ actions, onOpenRecords, onOpenRelated, runner, task }: PanelHeaderProps) {
  // 菜单选完就关，图标换不成对勾，复制结果用提示告诉
  const copy = (text: string, done: string) =>
    void copyText(text).then(
      () => toast.success(done),
      () => toast.error('复制失败，请重试'),
    )
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
      {/* 放不下时按钮换到下一行，人名不截断 */}
      <p className="flex min-w-0 grow basis-56 flex-wrap items-center gap-x-1.5 text-body-sm text-on-surface-muted">
        <span>下单人</span>
        <span className="text-on-surface">{task.creator.name}</span>
        {task.producer === null ? null : (
          <>
            <span aria-hidden>·</span>
            <span>制作人</span>
            <span className="text-on-surface">{task.producer.name}</span>
          </>
        )}
      </p>
      <div className="flex shrink-0 items-center gap-1">
        {/* 关联对话挂在制作人名下，没有制作人就没有 */}
        {task.producer === null ? null : (
          <Button leadingIcon="message" onClick={onOpenRelated} size="compact" variant="ghost">
            关联对话
          </Button>
        )}
        {task.events.length === 0 ? null : (
          <Button leadingIcon="history" onClick={onOpenRecords} size="compact" variant="ghost">
            处理记录
          </Button>
        )}
        <MenuRoot>
          <MenuTrigger asChild>
            <IconButton label="更多操作" name="more" size="sm" />
          </MenuTrigger>
          <MenuSurface align="end">
            <MenuItem icon="copy" onSelect={() => copy(`#${task.number}`, '已复制编号')}>
              复制编号
            </MenuItem>
            {task.title === null ? null : (
              <MenuItem icon="copy" onSelect={() => copy(task.title ?? '', '已复制完整标题')}>
                复制完整标题
              </MenuItem>
            )}
            {actions.menu.length === 0 ? null : <MenuSeparator />}
            {actions.menu.map((action) => (
              <MenuItem
                icon={ACTION_LOOKS[action].icon}
                key={action}
                onSelect={() => runner.trigger(action)}
              >
                {ACTION_LOOKS[action].label}
              </MenuItem>
            ))}
          </MenuSurface>
        </MenuRoot>
      </div>
    </div>
  )
}

/** 右栏的标题行与内容：有交付时是交付时间线，没有时是处理记录。 */
function RightTimeline({ task }: { task: Task }) {
  const count = task.deliveries.length
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <h3 className="flex min-h-(--control-height-sm) items-center gap-2 text-body font-semibold text-on-surface">
        {count === 0 ? '处理记录' : '交付时间线'}
        {count === 0 ? null : (
          <span className="text-label font-normal text-on-surface-muted tabular-nums">
            {count} 版
          </span>
        )}
      </h3>
      {count === 0 ? <TaskEventList task={task} /> : <TaskTimeline task={task} />}
    </div>
  )
}

/** 已发布：右栏分「发布数据」「交付时间线」两页，右上角「数据详情」开完整数据。 */
function PublishedTabs({
  onOpenData,
  publication,
  task,
}: {
  task: Task
  publication: Publication
  onOpenData: () => void
}) {
  return (
    <TabsRoot className="flex min-w-0 flex-col gap-3" defaultValue="data">
      <div className="flex min-w-0 items-center justify-between gap-2 border-b border-hairline">
        <TabsList aria-label="已发布需求单" className="h-9 gap-4">
          <TabsTrigger className="shrink-0 px-0 after:inset-x-0" value="data">
            发布数据
          </TabsTrigger>
          <TabsTrigger className="shrink-0 px-0 after:inset-x-0" value="timeline">
            交付时间线
          </TabsTrigger>
        </TabsList>
        <Button leadingIcon="chart" onClick={onOpenData} size="compact" variant="ghost">
          数据详情
        </Button>
      </div>
      <TabsContent className="flex min-w-0 flex-col gap-4" value="data">
        <PublishedPost publication={publication} task={task} />
        <PublicationDataBrief publication={publication} />
      </TabsContent>
      <TabsContent value="timeline">
        <TaskTimeline task={task} />
      </TabsContent>
    </TabsRoot>
  )
}

type ActionRowProps = {
  task: Task
  actions: TaskPanelActions
  runner: TaskActionRunner
  images: ProductImageSaving
  canRun: boolean
  creation: TaskCreationStarter
  record: Publication | undefined
  footerRef: React.RefObject<HTMLDivElement | null>
}

/** 底部动作行：左侧是未发布完成的发布状态，右侧是动作按钮；都没有时不占位。 */
function ActionRow({
  actions,
  canRun,
  creation,
  footerRef,
  images,
  record,
  runner,
  task,
}: ActionRowProps) {
  const status = record !== undefined && record.status !== 'published' ? record : undefined
  const empty = actions.secondary.length === 0 && actions.primary.length === 0
  if (empty && status === undefined) return null
  return (
    <div
      aria-label="需求单操作"
      className="mt-auto flex min-w-0 flex-wrap items-center justify-end gap-x-3 gap-y-2"
      ref={footerRef}
      role="group"
    >
      {status === undefined ? null : (
        <div className="mr-auto min-w-0 flex-1 basis-48">
          <PublicationStatusLine publication={status} withAccount />
        </div>
      )}
      {empty ? null : (
        <div className="flex flex-wrap items-center justify-end gap-2">
          <TaskActionButtons
            actions={actions}
            canRun={canRun}
            creation={creation}
            images={images}
            runner={runner}
            task={task}
          />
        </div>
      )}
    </div>
  )
}
