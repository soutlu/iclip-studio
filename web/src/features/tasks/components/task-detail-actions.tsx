import { useState } from 'react'
import { errorMessageOf } from '@/shared/api/client'
import type { IconName } from '@/shared/icons'
import {
  momentLabel,
  useCancelPublication,
  useTaskPublications,
  type Publication,
} from '@/shared/publications'
import { Button } from '@/shared/ui/button'
import { InlineAlert } from '@/shared/ui/inline-alert'
import { MenuItem, MenuLabel, MenuRoot, MenuSurface, MenuTrigger } from '@/shared/ui/menu'
import { toast } from '@/shared/ui/toast'
import { TooltipContent, TooltipRoot, TooltipTrigger } from '@/shared/ui/tooltip'
import { taskActionsOf, type TaskAction } from '../task-actions'
import { buildTaskCreationDraft, type TaskCreationStarter } from '../task-creation'
import {
  acceptedDeliveryOf,
  pendingDeliveryOf,
  useAcceptTask,
  useClaimTask,
  useDeleteTaskDraft,
  useUnclaimTask,
  useWithdrawTask,
  useWithdrawTaskDelivery,
  type Task,
} from '../tasks.api'
import { TaskConfirmDialog } from './task-confirm-dialog'
import { TaskDeliverDialog } from './task-deliver-dialog'
import { TaskEditorDialog } from './task-editor-dialog'
import { TaskPublishDialog } from './task-publish-dialog'
import { TaskRequestChangesDialog } from './task-request-changes-dialog'
import type { ProductImageSaving } from './use-product-image-drafts'

type ButtonVariant = 'inverted' | 'outlined' | 'ghost'

const ACTION_LOOKS = {
  deleteDraft: { icon: 'delete', label: '删除草稿' },
  withdraw: { icon: 'undo', label: '撤回需求' },
  unclaim: { icon: 'undo', label: '放弃认领' },
  withdrawDelivery: { icon: 'undo', label: '撤回交付' },
  cancelSchedule: { icon: 'close', label: '取消排期' },
  edit: { icon: 'edit', label: '继续编辑' },
  duplicate: { icon: 'copy', label: '复制为新单' },
  claim: { icon: 'user', label: '认领需求' },
  startCreation: { icon: 'sparkles', label: '开始创作' },
  deliver: { icon: 'check', label: '提交交付物' },
  saveImages: { icon: 'check', label: '保存产品图' },
  requestChanges: { icon: 'message', label: '提修改意见' },
  accept: { icon: 'success', label: '验收通过' },
  publish: { icon: 'send', label: '发布到 TikTok' },
  republish: { icon: 'refresh', label: '重新发布' },
} satisfies Record<TaskAction, { icon: IconName; label: string }>

type ConfirmKind = 'withdraw' | 'deleteDraft' | 'unclaim' | 'withdrawDelivery' | 'accept'

/** 确认弹窗标题用到的：需求单编号与待验收那一版的版本号（没有为 null）。 */
type ConfirmSubject = { number: number; version: number | null }

const CONFIRMS = {
  withdraw: {
    title: ({ number }: ConfirmSubject) => `撤回需求 #${number}？`,
    message: '撤回后，该需求会停止处理。需要重新提交时可以复制为新单。',
    confirmLabel: '确认撤回',
    danger: true,
    done: '已撤回需求',
    failed: '撤回需求单失败',
  },
  deleteDraft: {
    title: () => '删除草稿？',
    message: '删除后无法恢复这份草稿。',
    confirmLabel: '删除',
    danger: true,
    done: '已删除草稿',
    failed: '删除草稿失败',
  },
  unclaim: {
    title: ({ number }: ConfirmSubject) => `放弃认领 #${number}？`,
    message: '放弃后，需求单将回到待认领，已关联的对话会保留。',
    confirmLabel: '确认放弃',
    danger: false,
    done: '已放弃认领',
    failed: '放弃认领失败',
  },
  withdrawDelivery: {
    title: ({ number }: ConfirmSubject) => `撤回交付 #${number}？`,
    message: '撤回后，需求单回到进行中，这一版会标为已撤回。',
    confirmLabel: '确认撤回',
    danger: false,
    done: '已撤回交付',
    failed: '撤回交付失败',
  },
  accept: {
    title: ({ number, version }: ConfirmSubject) => `验收通过 #${number} V${version}？`,
    message: '验收后需求单完成，这一版可以发布，之后不能再提修改意见。',
    confirmLabel: '确认验收',
    danger: false,
    done: '已验收',
    failed: '验收失败',
  },
} satisfies Record<ConfirmKind, unknown>

const isConfirmKind = (action: TaskAction): action is ConfirmKind => action in CONFIRMS

type TaskDetailActionsProps = {
  task: Task
  userId: string | null
  canWrite: boolean
  /** 有 `agent:run` 才能开始创作。 */
  canRun: boolean
  /** 有 `publications:publish` 才能发布到 TikTok。 */
  canPublish: boolean
  creation: TaskCreationStarter
  /** 制作人改产品图的保存状态。 */
  images: ProductImageSaving
  /** 草稿删掉之后回到列表。 */
  onDeleted: () => void
}

/** 详情底部的动作条，按角色和状态给按钮；没有按钮时整条不显示。 */
export function TaskDetailActions({
  canPublish,
  canRun,
  canWrite,
  creation,
  images,
  onDeleted,
  task,
  userId,
}: TaskDetailActionsProps) {
  const pending = pendingDeliveryOf(task)
  const accepted = acceptedDeliveryOf(task)
  // 只有带视频的版本才可能被发布
  const publications = useTaskPublications((pending ?? accepted)?.video ? task.id : null)
  const actions = taskActionsOf(task, userId, canWrite, images.pending, {
    canPublish,
    publications: publications.data,
  })
  const record =
    accepted === null
      ? undefined
      : publications.data?.find((item) => item.deliveryId === accepted.id)
  const [confirm, setConfirm] = useState<ConfirmKind | null>(null)
  const [delivering, setDelivering] = useState(false)
  const [requestingChanges, setRequestingChanges] = useState(false)
  const [editor, setEditor] = useState<{ mode: 'edit' | 'duplicate'; open: boolean } | null>(null)
  // 打开时记下当时的发布记录：提交后记录会变，弹窗要留到自己关掉
  const [publishing, setPublishing] = useState<{ open: boolean; failed?: Publication } | null>(null)
  const [cancelling, setCancelling] = useState<{ open: boolean; scheduled: Publication } | null>(
    null,
  )
  const [cancelError, setCancelError] = useState<string | null>(null)
  const claim = useClaimTask()
  const withdraw = useWithdrawTask()
  const remove = useDeleteTaskDraft()
  const unclaim = useUnclaimTask()
  const withdrawDelivery = useWithdrawTaskDelivery()
  const accept = useAcceptTask()
  const cancel = useCancelPublication()
  const confirming = {
    accept: accept.isPending,
    deleteDraft: remove.isPending,
    unclaim: unclaim.isPending,
    withdraw: withdraw.isPending,
    withdrawDelivery: withdrawDelivery.isPending,
  }

  const runConfirmed = (kind: ConfirmKind) => {
    const { done, failed } = CONFIRMS[kind]
    const options = {
      onError: (cause: Error) => {
        setConfirm(null)
        toast.error(errorMessageOf(cause, failed))
      },
      onSuccess: () => {
        setConfirm(null)
        toast.success(done)
        if (kind === 'deleteDraft') onDeleted()
      },
    }
    if (kind === 'withdraw') withdraw.mutate(task.id, options)
    else if (kind === 'deleteDraft') remove.mutate(task.id, options)
    else if (kind === 'unclaim') unclaim.mutate(task.id, options)
    else if (kind === 'accept') accept.mutate(task.id, options)
    else withdrawDelivery.mutate(task.id, options)
  }

  const trigger = (action: TaskAction) => {
    if (isConfirmKind(action)) setConfirm(action)
    else if (action === 'edit' || action === 'duplicate') setEditor({ mode: action, open: true })
    else if (action === 'deliver') setDelivering(true)
    else if (action === 'requestChanges') setRequestingChanges(true)
    else if (action === 'publish' || action === 'republish') {
      setPublishing({ open: true, ...(record?.status === 'failed' ? { failed: record } : {}) })
    } else if (action === 'cancelSchedule') {
      if (record?.status === 'scheduled') setCancelling({ open: true, scheduled: record })
    } else if (action === 'claim') {
      claim.mutate(task.id, {
        onError: (cause) => toast.error(errorMessageOf(cause, '认领失败')),
        onSuccess: () => toast.success('已认领'),
      })
    }
  }

  const render = (action: TaskAction, variant: ButtonVariant) => {
    if (action === 'startCreation') {
      return (
        <StartCreation
          blocked={
            !canRun ? '当前账号没有运行任务的权限' : images.pending ? '请先保存产品图' : null
          }
          creation={creation}
          key={action}
          task={task}
          variant={variant}
        />
      )
    }
    if (action === 'saveImages') {
      return (
        <span className="flex items-center gap-2" key={action}>
          {images.busy ? (
            <span className="text-caption text-on-surface-muted" role="status">
              产品图添加中
            </span>
          ) : null}
          <Button
            disabled={images.busy}
            leadingIcon={ACTION_LOOKS.saveImages.icon}
            loading={images.saving}
            onClick={() => void images.save()}
            size="md"
            variant="primary"
          >
            {ACTION_LOOKS.saveImages.label}
          </Button>
        </span>
      )
    }
    const look = ACTION_LOOKS[action]
    const blocked = actions.blocked[action]
    if (blocked !== undefined) {
      return (
        <BlockedButton
          icon={look.icon}
          key={action}
          label={look.label}
          reason={blocked}
          variant={variant}
        />
      )
    }
    return (
      <Button
        key={action}
        leadingIcon={look.icon}
        loading={action === 'claim' && claim.isPending}
        onClick={() => trigger(action)}
        size="md"
        variant={variant}
      >
        {look.label}
      </Button>
    )
  }

  const confirmLook = confirm === null ? null : CONFIRMS[confirm]
  const scheduled = cancelling?.scheduled
  return (
    <>
      {actions.secondary.length === 0 && actions.primary.length === 0 ? null : (
        <footer aria-label="需求单操作" className="shrink-0 border-t border-hairline">
          <div className="mx-auto flex w-full max-w-3xl flex-wrap items-center gap-2 px-4 py-3 sm:px-6">
            {actions.secondary.length > 0 ? (
              <div className="-ml-4 flex items-center gap-1">
                {actions.secondary.map((action) => render(action, 'ghost'))}
              </div>
            ) : null}
            <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
              {actions.primary.map((action, index) =>
                render(action, index === actions.primary.length - 1 ? 'inverted' : 'outlined'),
              )}
            </div>
          </div>
        </footer>
      )}

      {/* 发布与取消排期成功后按钮随即消失，弹窗不跟着按钮挂载，留到自己关掉 */}
      {publishing === null || accepted?.video == null ? null : (
        <TaskPublishDialog
          delivery={accepted}
          failed={publishing.failed}
          onOpenChange={(open) => setPublishing({ ...publishing, open })}
          open={publishing.open}
          task={task}
          video={accepted.video}
        />
      )}
      {cancelling === null || scheduled === undefined ? null : (
        <TaskConfirmDialog
          cancelLabel="暂不取消"
          confirmLabel="取消排期"
          danger
          error={cancelError}
          message={`取消后，这条视频将不会在 ${
            scheduled.scheduledAt === null ? '排期时间' : momentLabel(scheduled.scheduledAt)
          } 发布到 TikTok。`}
          onConfirm={() => {
            setCancelError(null)
            cancel.mutate(scheduled.id, {
              onError: (cause) => setCancelError(errorMessageOf(cause, '取消排期失败')),
              onSuccess: () => {
                setCancelling({ ...cancelling, open: false })
                toast.success('已取消排期')
              },
            })
          }}
          onOpenChange={(open) => {
            setCancelling({ ...cancelling, open })
            if (!open) setCancelError(null)
          }}
          open={cancelling.open}
          pending={cancel.isPending}
          title="取消排期"
        />
      )}
      {confirm === null || confirmLook === null ? null : (
        <TaskConfirmDialog
          confirmLabel={confirmLook.confirmLabel}
          danger={confirmLook.danger}
          message={confirmLook.message}
          onConfirm={() => runConfirmed(confirm)}
          onOpenChange={(open) => {
            if (!open) setConfirm(null)
          }}
          open
          pending={confirming[confirm]}
          title={confirmLook.title({ number: task.number, version: pending?.version ?? null })}
        />
      )}
      {actions.primary.includes('deliver') ? (
        <TaskDeliverDialog onOpenChange={setDelivering} open={delivering} task={task} />
      ) : null}
      {actions.primary.includes('requestChanges') && pending !== null ? (
        <TaskRequestChangesDialog
          onOpenChange={setRequestingChanges}
          open={requestingChanges}
          task={task}
          version={pending.version}
        />
      ) : null}
      {editor === null ? null : (
        <TaskEditorDialog
          draft={editor.mode === 'edit' ? task : undefined}
          onOpenChange={(open) => setEditor({ ...editor, open })}
          open={editor.open}
          source={editor.mode === 'duplicate' ? task : undefined}
        />
      )}
    </>
  )
}

/** 不可用的按钮，悬停或聚焦时说明原因。 */
function BlockedButton({
  icon,
  label,
  reason,
  variant,
}: {
  icon: IconName
  label: string
  reason: string
  variant: ButtonVariant
}) {
  // 原生 disabled 的按钮收不到指针事件，提示出不来；用 aria-disabled 并吞掉点击
  return (
    <TooltipRoot>
      <TooltipTrigger asChild>
        <Button
          aria-disabled
          leadingIcon={icon}
          onClick={(event) => event.preventDefault()}
          size="md"
          variant={variant}
        >
          {label}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{reason}</TooltipContent>
    </TooltipRoot>
  )
}

type StartCreationProps = {
  task: Task
  /** 不能用时的原因（没有权限、产品图没保存），能用为 null。 */
  blocked: string | null
  creation: TaskCreationStarter
  variant: ButtonVariant
}

/** 开始创作：选一个 Agent，用这张单的文字和全部产品图新开一段对话。 */
function StartCreation({ blocked, creation, task, variant }: StartCreationProps) {
  const [starting, setStarting] = useState(false)
  const { agents } = creation
  if (blocked !== null) {
    return <BlockedButton icon="sparkles" label="开始创作" reason={blocked} variant={variant} />
  }

  const start = async (agentId: string) => {
    setStarting(true)
    try {
      await creation.start(buildTaskCreationDraft(task), agentId)
    } catch (cause) {
      toast.error(errorMessageOf(cause, '开始创作失败'))
    } finally {
      setStarting(false)
    }
  }

  return (
    <MenuRoot>
      <MenuTrigger asChild>
        <Button leadingIcon="sparkles" loading={starting} size="md" variant={variant}>
          开始创作
        </Button>
      </MenuTrigger>
      <MenuSurface align="end" className="max-w-72" side="top">
        <MenuLabel>选择 Agent</MenuLabel>
        {agents.pending ? (
          <p className="px-2 py-1.5 text-body-sm text-on-surface-variant" role="status">
            正在读取 Agent…
          </p>
        ) : agents.error !== null ? (
          <>
            <InlineAlert
              className="px-2 py-1.5"
              message={errorMessageOf(agents.error, '读取 Agent 列表失败')}
            />
            <MenuItem onSelect={agents.retry}>重新读取</MenuItem>
          </>
        ) : agents.items !== undefined && agents.items.length > 0 ? (
          agents.items.map((agent) => (
            <MenuItem icon="agent" key={agent.id} onSelect={() => void start(agent.id)}>
              {agent.name}
            </MenuItem>
          ))
        ) : (
          <p className="px-2 py-1.5 text-body-sm text-on-surface-variant" role="status">
            暂无可用 Agent
          </p>
        )}
      </MenuSurface>
    </MenuRoot>
  )
}
