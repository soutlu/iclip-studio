import { Button } from '@/shared/ui/button'
import {
  DialogBody,
  DialogFooter,
  DialogHeader,
  DialogRoot,
  DialogSurface,
} from '@/shared/ui/dialog'

type TaskConfirmDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  message: string
  confirmLabel: string
  /** 删掉或停掉东西的动作用红色确认，其余用普通的深色确认。 */
  danger?: boolean
  pending: boolean
  onConfirm: () => void
}

/** 需求单动作的二次确认：撤回需求、删除草稿、放弃认领、撤回交付、验收通过。请求进行中不能关。 */
export function TaskConfirmDialog({
  confirmLabel,
  danger = false,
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
        <DialogBody className="px-6 pt-1 pb-6">
          <p className="text-body-sm text-on-surface-variant">{message}</p>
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
              取消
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
