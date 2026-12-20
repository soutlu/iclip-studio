import { cn } from '@/shared/lib/utils'
import { Button } from '@/shared/ui/button'
import { BLOCK_SURFACE } from './card-frame'

type ConfirmStepProps = {
  /** 确认的对象，如「确认验收 #10018 · V2？」；不给时只有后果说明。 */
  title?: string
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
  title,
}: ConfirmStepProps) {
  return (
    <div
      className={cn(
        'flex flex-wrap items-center justify-end gap-x-3 gap-y-2 rounded-md px-3 py-2',
        BLOCK_SURFACE,
      )}
      role="group"
      aria-label={confirmLabel}
    >
      <p className="min-w-0 flex-1 basis-48 text-body-sm text-on-surface-variant">
        {title === undefined ? null : (
          <span className="mr-2 font-semibold text-on-surface tabular-nums">{title}</span>
        )}
        {message}
      </p>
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
