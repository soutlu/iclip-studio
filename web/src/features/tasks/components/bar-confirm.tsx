import { useEffect, useRef } from 'react'
import { Button } from '@/shared/ui/button'
import { useEscapeAheadOfDialog } from '@/shared/ui/dialog'

/** 底部栏右侧按钮的留白；窄时不带图标。 */
export const BAR_BUTTON = 'text-ui px-3 group-data-[size=narrow]/panel:[&>svg]:hidden'
export const BAR_BUTTON_FILLED =
  'text-ui px-5 group-data-[size=narrow]/panel:px-3.5 group-data-[size=narrow]/panel:[&>svg]:hidden'

type BarConfirmProps = {
  title: string
  message: string
  confirmLabel: string
  danger: boolean
  pending: boolean
  onCancel: () => void
  onConfirm: () => void
}

/** 展开面板的底部栏里原地确认；打开时焦点进来，按 Esc 等于取消。 */
export function BarConfirm({
  confirmLabel,
  danger,
  message,
  onCancel,
  onConfirm,
  pending,
  title,
}: BarConfirmProps) {
  const cancelRef = useRef<HTMLButtonElement>(null)
  useEffect(() => cancelRef.current?.focus(), [])
  useEscapeAheadOfDialog(!pending, onCancel)
  return (
    <div
      aria-label={title}
      className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-4 gap-y-2 pl-2.5"
      role="alertdialog"
    >
      <p className="flex min-w-0 flex-wrap items-baseline gap-x-2.5">
        <b className="text-body font-semibold text-on-surface">{title}</b>
        <span className="text-label text-on-surface-muted">{message}</span>
      </p>
      <div className="ml-auto flex items-center gap-1.5">
        <Button
          className={BAR_BUTTON}
          disabled={pending}
          onClick={onCancel}
          ref={cancelRef}
          size="md"
          variant="ghost"
        >
          取消
        </Button>
        <Button
          className={BAR_BUTTON_FILLED}
          loading={pending}
          onClick={onConfirm}
          size="md"
          variant={danger ? 'danger' : 'inverted'}
        >
          {confirmLabel}
        </Button>
      </div>
    </div>
  )
}
