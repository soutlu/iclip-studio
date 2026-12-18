import { useState } from 'react'
import { errorMessageOf } from '@/shared/api/client'
import { useCancelPublication, type Publication } from '@/shared/publications'
import { toast } from '@/shared/ui/toast'
import type { TaskAction } from '../task-actions'
import {
  useAcceptTask,
  useClaimTask,
  useDeleteTaskDraft,
  useUnclaimTask,
  useWithdrawTask,
  useWithdrawTaskDelivery,
  type Task,
} from '../tasks.api'
import { CONFIRMS, isConfirmKind, type ConfirmKind } from './task-action-looks'

type EditorState = { mode: 'edit' | 'duplicate'; open: boolean }
// 打开时记下当时的发布记录：提交后记录会变，弹窗要留到自己关掉
type PublishState = { open: boolean; failed?: Publication }
type CancelState = { open: boolean; scheduled: Publication }

type RunnerOptions = {
  task: Task
  /** 验收通过那一版的发布记录，没有为 undefined。 */
  record: Publication | undefined
  /** 草稿删掉之后（收起面板）。 */
  onDeleted: () => void
}

/**
 * 面板里各处动作（底部动作行、「⋯」菜单）共用的执行：要确认的开确认弹窗，要填写的开对应弹窗，认领直接发请求。
 * 弹窗的开关状态放在这里，由 `TaskActionDialogs` 画出来；发布、取消排期、验收成功后按钮随即消失，弹窗留到自己关掉。
 */
export function useTaskActionRunner({ onDeleted, record, task }: RunnerOptions) {
  const [confirm, setConfirm] = useState<ConfirmKind | null>(null)
  const [delivering, setDelivering] = useState(false)
  const [requestingChanges, setRequestingChanges] = useState(false)
  const [editor, setEditor] = useState<EditorState | null>(null)
  const [publishing, setPublishing] = useState<PublishState | null>(null)
  const [cancelling, setCancelling] = useState<CancelState | null>(null)
  const [cancelError, setCancelError] = useState<string | null>(null)
  const claim = useClaimTask()
  const withdraw = useWithdrawTask()
  const remove = useDeleteTaskDraft()
  const unclaim = useUnclaimTask()
  const withdrawDelivery = useWithdrawTaskDelivery()
  const accept = useAcceptTask()
  const cancel = useCancelPublication()
  const confirming: Record<ConfirmKind, boolean> = {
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

  const confirmCancel = (scheduled: Publication) => {
    setCancelError(null)
    cancel.mutate(scheduled.id, {
      onError: (cause) => setCancelError(errorMessageOf(cause, '取消排期失败')),
      onSuccess: () => {
        setCancelling({ open: false, scheduled })
        toast.success('已取消排期')
      },
    })
  }

  return {
    trigger,
    /** 正在请求中的动作（只有认领不经弹窗）。 */
    busy: (action: TaskAction) => action === 'claim' && claim.isPending,
    confirm: {
      kind: confirm,
      pending: confirm === null ? false : confirming[confirm],
      run: () => {
        if (confirm !== null) runConfirmed(confirm)
      },
      close: () => setConfirm(null),
    },
    cancel: {
      state: cancelling,
      error: cancelError,
      pending: cancel.isPending,
      confirm: confirmCancel,
      setOpen: (open: boolean) => {
        setCancelling((prev) => (prev === null ? prev : { ...prev, open }))
        if (!open) setCancelError(null)
      },
    },
    publishing: {
      state: publishing,
      setOpen: (open: boolean) =>
        setPublishing((prev) => (prev === null ? prev : { ...prev, open })),
    },
    editor: {
      state: editor,
      setOpen: (open: boolean) => setEditor((prev) => (prev === null ? prev : { ...prev, open })),
    },
    delivering: { open: delivering, setOpen: setDelivering },
    requestingChanges: { open: requestingChanges, setOpen: setRequestingChanges },
  }
}

export type TaskActionRunner = ReturnType<typeof useTaskActionRunner>
