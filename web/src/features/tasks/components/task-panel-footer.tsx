import { useEffect, useRef, useState, type RefObject } from 'react'
import { errorMessageOf } from '@/shared/api/client'
import type { IconName } from '@/shared/icons'
import { copyText } from '@/shared/lib/clipboard'
import { Button, IconButton } from '@/shared/ui/button'
import { useCopyFeedback } from '@/shared/ui/copy-feedback'
import { useEscapeAheadOfDialog } from '@/shared/ui/dialog'
import { MenuItem, MenuRoot, MenuSeparator, MenuSurface, MenuTrigger } from '@/shared/ui/menu'
import { toast } from '@/shared/ui/toast'
import type { TaskPanelActions } from '../task-actions'
import type { TaskCreationStarter } from '../task-creation'
import { versionLabel } from '../task-labels'
import { nextVersionOf, useDeliverTask, type Task } from '../tasks.api'
import { useDeliveryPercent, type DeliveryDraft, type DeliveryUploads } from './delivery-uploads'
import { ACTION_LOOKS, BAR_CONFIRMS, isBarConfirm, type BarConfirmKind } from './task-action-looks'
import { BAR_BUTTON, BAR_BUTTON_FILLED, TaskActionButtons } from './task-panel-actions'
import type { TaskActionRunner } from './use-task-action-runner'

type TaskPanelFooterProps = {
  task: Task
  actions: TaskPanelActions
  runner: TaskActionRunner
  savingMaterials: boolean
  canRun: boolean
  creation: TaskCreationStarter
  uploads: DeliveryUploads
  /** 这张单选好的交付视频；不能交付时为 null。 */
  delivery: DeliveryDraft | null
  onChooseDelivery: () => void
  /** 已发布时开「发布数据」弹窗，没有发布时为 null。 */
  onOpenData: (() => void) | null
  onOpenRecords: () => void
  onOpenRelated: () => void
  /** 右侧那组按钮，最后一个是主按钮。 */
  actionsRef: RefObject<HTMLDivElement | null>
}

/**
 * 面板的底部栏：左侧是关联对话、处理记录、复制名称和「⋯」，右侧是当前能做的动作；选好交付视频后右侧换成
 * 取消、换一个和提交。撤回、删除在这里原地确认。
 */
export function TaskPanelFooter(props: TaskPanelFooterProps) {
  const { actions, actionsRef, delivery, onChooseDelivery, onOpenData, runner, task, uploads } =
    props
  const { kind } = runner.confirm
  const asking = kind !== null && isBarConfirm(kind) ? kind : null
  const footerRef = useRef<HTMLDivElement>(null)
  const askedRef = useRef<BarConfirmKind | null>(null)
  // 取消之后焦点回到刚才点的那个按钮
  useEffect(() => {
    const asked = askedRef.current
    askedRef.current = asking
    if (asking !== null || asked === null) return
    footerRef.current?.querySelector<HTMLElement>(`[data-action="${asked}"]`)?.focus()
  }, [asking])

  return (
    <div
      aria-label="需求单操作"
      className="-ml-2.5 flex min-h-9 items-center gap-x-4 gap-y-2 group-data-[size=narrow]/panel:gap-x-1"
      ref={footerRef}
      role="group"
    >
      {asking !== null ? (
        <BarConfirm kind={asking} runner={runner} task={task} />
      ) : (
        <>
          <FooterLinks {...props} />
          <div
            className="ml-auto flex min-w-0 scroll-mb-6 flex-wrap items-center justify-end gap-1.5"
            ref={actionsRef}
          >
            {delivery?.refused == null ? null : (
              <span className="mr-2 text-ui text-error" role="alert">
                {delivery.refused}
              </span>
            )}
            {delivery !== null && delivery.upload !== null ? (
              <DeliveryButtons
                onChooseDelivery={onChooseDelivery}
                task={task}
                upload={delivery.upload}
                uploads={uploads}
              />
            ) : (
              <TaskActionButtons {...props} actions={visibleActionsOf(actions, task)} />
            )}
            {onOpenData === null ? null : (
              <Button className={BAR_BUTTON_FILLED} onClick={onOpenData} size="md" variant="tonal">
                数据详情
              </Button>
            )}
          </div>
        </>
      )}
    </div>
  )
}

/** 第一版的上传入口在素材那一排里，底部不再重复。 */
const visibleActionsOf = (actions: TaskPanelActions, task: Task): TaskPanelActions =>
  task.deliveries.length > 0
    ? actions
    : { ...actions, primary: actions.primary.filter((action) => action !== 'deliver') }

function FooterLinks({
  actions,
  onOpenRecords,
  onOpenRelated,
  runner,
  task,
}: Pick<TaskPanelFooterProps, 'actions' | 'onOpenRecords' | 'onOpenRelated' | 'runner' | 'task'>) {
  const { copied, copy } = useCopyFeedback()
  const { title } = task
  return (
    <div className="flex shrink-0 items-center gap-0.5">
      {/* 关联对话挂在制作人名下，没有制作人就没有 */}
      {task.producer === null ? null : (
        <FooterLink icon="message" label="关联对话" onClick={onOpenRelated} />
      )}
      {task.events.length === 0 ? null : (
        <FooterLink icon="history" label="处理记录" onClick={onOpenRecords} />
      )}
      {title === null ? null : (
        <FooterLink
          icon={copied ? 'check' : 'copy'}
          label={copied ? '已复制' : '复制名称'}
          onClick={() => void copy(title)}
        />
      )}
      <MenuRoot>
        <MenuTrigger asChild>
          <IconButton label="更多操作" name="more" size="md" />
        </MenuTrigger>
        <MenuSurface align="start" side="top">
          {actions.menu.map((action) => (
            <MenuItem
              icon={ACTION_LOOKS[action].icon}
              key={action}
              onSelect={() => runner.trigger(action)}
            >
              {ACTION_LOOKS[action].label}
            </MenuItem>
          ))}
          {actions.menu.length === 0 ? null : <MenuSeparator />}
          <MenuItem
            icon="copy"
            onSelect={() =>
              // 菜单选完就关，图标换不成对勾，复制结果用提示告诉
              void copyText(`#${task.number}`).then(
                () => toast.success('已复制编号'),
                () => toast.error('复制失败，请重试'),
              )
            }
          >
            复制编号
          </MenuItem>
        </MenuSurface>
      </MenuRoot>
    </div>
  )
}

/** 左侧的一个入口，窄时只留图标。 */
function FooterLink({
  icon,
  label,
  onClick,
}: {
  icon: IconName
  label: string
  onClick: () => void
}) {
  return (
    <Button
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

/** 选好交付视频之后：上传中可以取消，传完可以移除、换一个或提交；上传失败写出原因。 */
function DeliveryButtons({
  onChooseDelivery,
  task,
  upload,
  uploads,
}: {
  task: Task
  upload: NonNullable<DeliveryDraft['upload']>
  uploads: DeliveryUploads
  onChooseDelivery: () => void
}) {
  const deliver = useDeliverTask()
  const [failure, setFailure] = useState<string | null>(null)
  const version = versionLabel(nextVersionOf(task))
  const error = upload.state === 'failed' ? upload.error : failure
  const remove = (label: string) => (
    <Button
      className={BAR_BUTTON}
      disabled={deliver.isPending}
      onClick={() => uploads.remove(task.id)}
      size="md"
      variant="ghost"
    >
      {label}
    </Button>
  )
  if (upload.state === 'uploading') {
    return (
      <>
        <UploadingText taskId={task.id} uploads={uploads} />
        {remove('取消')}
      </>
    )
  }
  return (
    <>
      {error === null ? null : (
        <span className="mr-2 text-ui text-error" role="alert">
          {error}
        </span>
      )}
      {remove('移除')}
      <Button
        className={BAR_BUTTON_FILLED}
        disabled={deliver.isPending}
        onClick={onChooseDelivery}
        size="md"
        variant="tonal"
      >
        换一个
      </Button>
      {upload.state === 'failed' ? null : (
        <Button
          className={BAR_BUTTON_FILLED}
          loading={deliver.isPending}
          onClick={() => {
            setFailure(null)
            deliver.mutate(
              {
                body: {
                  video: {
                    ...(upload.durationMs === null ? {} : { durationMs: upload.durationMs }),
                    fileName: upload.name,
                    uploadId: upload.uploadId,
                  },
                },
                taskId: task.id,
              },
              {
                onError: (cause) => setFailure(errorMessageOf(cause, '交付失败')),
                onSuccess: () => {
                  uploads.remove(task.id)
                  toast.success(`已提交${version}`)
                },
              },
            )
          }}
          size="md"
          variant="primary"
        >
          提交{version}
        </Button>
      )}
    </>
  )
}

function UploadingText({ taskId, uploads }: { taskId: string; uploads: DeliveryUploads }) {
  const percent = useDeliveryPercent(uploads, taskId)
  return (
    <span className="mr-2 text-ui text-on-surface-variant tabular-nums">上传中 {percent}%</span>
  )
}

/** 底部栏里原地确认撤回或删除；打开时焦点进来，按 Esc 等于取消。 */
function BarConfirm({
  kind,
  runner,
  task,
}: {
  kind: BarConfirmKind
  runner: TaskActionRunner
  task: Task
}) {
  const cancelRef = useRef<HTMLButtonElement>(null)
  useEffect(() => cancelRef.current?.focus(), [])
  const { confirmLabel, danger, message, title } = BAR_CONFIRMS[kind]
  const { close, pending, run } = runner.confirm
  useEscapeAheadOfDialog(!pending, close)
  const claimed = task.producer === null ? '' : `${task.producer.name}已认领，`
  return (
    <div
      aria-label={title}
      className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-4 gap-y-2 pl-2.5"
      role="alertdialog"
    >
      <p className="flex min-w-0 flex-wrap items-baseline gap-x-2.5">
        <b className="text-body font-semibold text-on-surface">{title}</b>
        <span className="text-label text-on-surface-muted">
          {claimed}
          {message}
        </span>
      </p>
      <div className="ml-auto flex items-center gap-1.5">
        <Button
          className={BAR_BUTTON}
          disabled={pending}
          onClick={close}
          ref={cancelRef}
          size="md"
          variant="ghost"
        >
          取消
        </Button>
        <Button
          className={BAR_BUTTON_FILLED}
          loading={pending}
          onClick={run}
          size="md"
          variant={danger ? 'danger' : 'inverted'}
        >
          {confirmLabel}
        </Button>
      </div>
    </div>
  )
}
