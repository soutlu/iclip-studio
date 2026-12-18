import { momentLabel } from '@/shared/publications'
import { acceptedDeliveryOf, pendingDeliveryOf, type Task } from '../tasks.api'
import { CONFIRMS } from './task-action-looks'
import { TaskConfirmDialog } from './task-confirm-dialog'
import { TaskDeliverDialog } from './task-deliver-dialog'
import { TaskDialogContext } from './task-dialog-context'
import { TaskEditorDialog } from './task-editor-dialog'
import { TaskPublishDialog } from './task-publish-dialog'
import { TaskRequestChangesDialog } from './task-request-changes-dialog'
import type { TaskActionRunner } from './use-task-action-runner'

/** 面板动作的各个弹窗，按 `runner` 里的开关状态画出来，每个面板挂一次。 */
export function TaskActionDialogs({ runner, task }: { task: Task; runner: TaskActionRunner }) {
  const pending = pendingDeliveryOf(task)
  const accepted = acceptedDeliveryOf(task)
  const { cancel, confirm, delivering, editor, publishing, requestingChanges } = runner
  const look = confirm.kind === null ? null : CONFIRMS[confirm.kind]
  // 验收、撤回交付说的是待验收的那一版；其余说的是整张单
  const confirmDelivery =
    confirm.kind === 'accept' || confirm.kind === 'withdrawDelivery' ? pending : null
  const scheduled = cancel.state?.scheduled
  return (
    <>
      {publishing.state === null || accepted?.video == null ? null : (
        <TaskPublishDialog
          delivery={accepted}
          failed={publishing.state.failed}
          onOpenChange={publishing.setOpen}
          open={publishing.state.open}
          task={task}
          video={accepted.video}
        />
      )}
      {cancel.state === null || scheduled === undefined ? null : (
        <TaskConfirmDialog
          cancelLabel="保留排期"
          confirmLabel="确认取消"
          context={<TaskDialogContext delivery={accepted} task={task} />}
          danger
          error={cancel.error}
          message={`取消后，这条视频将不会在 ${
            scheduled.scheduledAt === null ? '排期时间' : momentLabel(scheduled.scheduledAt)
          } 发布到 TikTok。`}
          onConfirm={() => cancel.confirm(scheduled)}
          onOpenChange={cancel.setOpen}
          open={cancel.state.open}
          pending={cancel.pending}
          title="取消排期？"
        />
      )}
      {look === null ? null : (
        <TaskConfirmDialog
          confirmLabel={look.confirmLabel}
          context={<TaskDialogContext delivery={confirmDelivery} task={task} />}
          danger={look.danger}
          message={look.message}
          onConfirm={confirm.run}
          onOpenChange={(open) => {
            if (!open) confirm.close()
          }}
          open
          pending={confirm.pending}
          title={look.title}
        />
      )}
      {task.status === 'producing' ? (
        <TaskDeliverDialog onOpenChange={delivering.setOpen} open={delivering.open} task={task} />
      ) : null}
      {pending === null ? null : (
        <TaskRequestChangesDialog
          delivery={pending}
          onOpenChange={requestingChanges.setOpen}
          open={requestingChanges.open}
          task={task}
        />
      )}
      {editor.state === null ? null : (
        <TaskEditorDialog
          draft={editor.state.mode === 'edit' ? task : undefined}
          onOpenChange={editor.setOpen}
          open={editor.state.open}
          source={editor.state.mode === 'duplicate' ? task : undefined}
        />
      )}
    </>
  )
}
