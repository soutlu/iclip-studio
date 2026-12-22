import type { ReactNode } from 'react'
import { Button } from '@/shared/ui/button'
import {
  DialogBody,
  DialogFooter,
  DialogHeader,
  DialogRoot,
  DialogSurface,
} from '@/shared/ui/dialog'
import { InlineAlert } from '@/shared/ui/inline-alert'

type TaskConfirmDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  /** 确认文案上方说明对哪一张单、哪一版的一行（见 `TaskDialogContext`）。 */
  context: ReactNode
  message: string
  confirmLabel: string
  /** 关掉弹窗的按钮，缺省「取消」；确认按钮本身叫「取消…」时换个说法，免得两个「取消」。 */
  cancelLabel?: string
  /** 删掉或停掉东西的动作用红色确认，其余用普通的深色确认。 */
  danger?: boolean
  pending: boolean
  /** 请求失败的原因，显示在弹窗里；没有为 null。 */
  error?: string | null
  onConfirm: () => void
}

/**
 * 需求单动作的二次确认：撤回需求、删除草稿或需求、放弃认领、撤回交付、验收通过、取消排期。请求进行中不能关。
 */
export function TaskConfirmDialog({
  cancelLabel = '取消',
  confirmLabel,
  context,
  danger = false,
  error = null,
  message,
  onConfirm,
  onOpenChange,
  open,
  pending,
  title,
}: TaskConfirmDialogProps) {
  return (
    <DialogRoot
      onOpenChange={(next) => {
        if (!pending) onOpenChange(next)
      }}
      open={open}
    >
      <DialogSurface aria-describedby={undefined} className="max-w-md" returnFocus>
        <DialogHeader
          className="h-(--layout-dialog-header-height) items-center border-b-0 px-6 py-0"
          closeLabel="关闭"
          title={title}
        />
        <DialogBody className="flex flex-col gap-4 px-6 pt-1 pb-6">
          {context}
          <p className="text-body-sm text-on-surface-variant">{message}</p>
          {error === null ? null : <InlineAlert message={error} />}
        </DialogBody>
        <DialogFooter>
          <span />
          <div className="flex gap-2">
            <Button
              className="min-w-[74px]"
              disabled={pending}
              onClick={() => onOpenChange(false)}
              variant="outlined"
            >
              {cancelLabel}
            </Button>
            <Button
              className="min-w-[74px]"
              loading={pending}
              onClick={onConfirm}
              variant={danger ? 'danger' : 'inverted'}
            >
              {confirmLabel}
            </Button>
          </div>
        </DialogFooter>
      </DialogSurface>
    </DialogRoot>
  )
}
