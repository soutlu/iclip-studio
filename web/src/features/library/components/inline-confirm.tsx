import { useEffect, useId, useRef, type ReactNode } from 'react'
import { cn } from '@/shared/lib/utils'
import { Button } from '@/shared/ui/button'
import { COMPACT_ACTION_CLASS } from './library-card-head'

type InlineConfirmProps = {
  /** 看得见的说明，可以带图标。 */
  message: ReactNode
  /** 与 `message` 等价的纯文字，给读屏用。 */
  label: string
  action: string
  pending: boolean
  onConfirm: () => void
  onCancel: () => void
  size: 'compact' | 'regular'
  className?: string | undefined
}

/** 就地展开的确认：一句说明 +「取消」+ 实心主按钮；展开时焦点进到主按钮。 */
export function InlineConfirm({
  message,
  label,
  action,
  pending,
  onConfirm,
  onCancel,
  size,
  className,
}: InlineConfirmProps) {
  const messageId = useId()
  const primaryRef = useRef<HTMLButtonElement>(null)
  useEffect(() => primaryRef.current?.focus(), [])
  const compact = size === 'compact'
  const buttonSize = compact ? 'md' : 'lg'

  return (
    <div
      aria-labelledby={messageId}
      className={cn('flex min-w-0 flex-wrap items-center justify-end gap-x-2 gap-y-1', className)}
      role="group"
    >
      <span
        className={cn(
          'min-w-0 text-on-surface',
          compact ? 'text-label font-medium' : 'flex-1 text-body-sm',
        )}
        id={messageId}
      >
        <span aria-hidden className="inline-flex flex-wrap items-center gap-x-1">
          {message}
        </span>
        <span className="sr-only">{label}</span>
      </span>
      {/* 说明放不下折行时，按钮仍靠右。 */}
      <span className="ml-auto flex shrink-0 items-center gap-2">
        <Button
          className={compact ? COMPACT_ACTION_CLASS : undefined}
          onClick={onCancel}
          size={buttonSize}
          variant={compact ? 'ghost' : 'outlined'}
        >
          取消
        </Button>
        <Button
          aria-describedby={messageId}
          className={compact ? COMPACT_ACTION_CLASS : undefined}
          loading={pending}
          onClick={onConfirm}
          ref={primaryRef}
          size={buttonSize}
          variant="inverted"
        >
          {action}
        </Button>
      </span>
    </div>
  )
}
