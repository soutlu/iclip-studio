import { Button } from '@/shared/ui/button'

type ConfirmStepProps = {
  /** 确认前写明的后果，如「删除后无法恢复这份草稿。」 */
  message: string
  confirmLabel: string
  danger?: boolean
  pending: boolean
  onConfirm: () => void
  onCancel: () => void
}

/**
 * 不可撤销操作的第二步，原位展开在按钮所在的位置：卡片是随内容定高的内嵌页面，不用居中弹窗。
 * 请求进行中两个按钮都不可点。
 */
export function ConfirmStep({
  confirmLabel,
  danger = false,
  message,
  onCancel,
  onConfirm,
  pending,
}: ConfirmStepProps) {
  return (
    <div
      className="flex flex-wrap items-center justify-end gap-x-3 gap-y-2 rounded-md bg-surface-container-low px-3 py-2"
      role="group"
      aria-label={confirmLabel}
    >
      <p className="min-w-0 flex-1 basis-48 text-body-sm text-on-surface-variant">{message}</p>
      <span className="flex items-center gap-2">
        <Button disabled={pending} onClick={onCancel} size="md" variant="outlined">
          取消
        </Button>
        <Button
          loading={pending}
          onClick={onConfirm}
          size="md"
          variant={danger ? 'danger' : 'inverted'}
        >
          {confirmLabel}
        </Button>
      </span>
    </div>
  )
}
