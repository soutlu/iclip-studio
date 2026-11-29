import type { ComponentPropsWithRef, ReactNode } from 'react'
import { Icon, type IconName } from '@/shared/icons'
import { cn } from '@/shared/lib/utils'

// 材质（凹槽底、悬停与聚焦加深、出错线）见 field.css 的 field-well；这里只有尺寸。
// field-well 在工具类之后加载，className 里单个底色、边框、阴影工具类压不过它
const FIELD_SURFACE = 'field-well ui-state w-full rounded-lg px-3.5'
const FIELD_TEXT = 'text-body text-on-surface placeholder:text-on-surface-faint'
const NESTED_INPUT_CLASS =
  'h-full min-w-0 flex-1 bg-transparent disabled:cursor-not-allowed disabled:text-disabled-text'

type InputProps = ComponentPropsWithRef<'input'> & {
  leadingIcon?: IconName
  trailingAction?: ReactNode
  wrapperClassName?: string
}

export function Input({
  className,
  leadingIcon,
  trailingAction,
  wrapperClassName,
  ...props
}: InputProps) {
  const wrapped = Boolean(leadingIcon || trailingAction)
  const field = (
    <input
      className={cn(
        FIELD_TEXT,
        wrapped ? NESTED_INPUT_CLASS : cn(FIELD_SURFACE, 'h-(--control-height-xl)'),
        className,
      )}
      {...props}
    />
  )

  if (!wrapped) return field

  return (
    <span
      className={cn(
        FIELD_SURFACE,
        'inline-flex h-(--control-height-xl) items-center gap-2',
        wrapperClassName,
      )}
    >
      <Icon
        className="shrink-0 text-on-surface-variant"
        decorative
        name={leadingIcon ?? 'search'}
        size="lg"
      />
      {field}
      {trailingAction}
    </span>
  )
}

export function Textarea({ className, rows = 2, ...props }: ComponentPropsWithRef<'textarea'>) {
  return (
    <textarea className={cn(FIELD_SURFACE, FIELD_TEXT, 'py-3', className)} rows={rows} {...props} />
  )
}

/** 下拉不是文字框，聚焦时不加深，键盘焦点照常画焦点环。 */
export function Select({ className, ...props }: ComponentPropsWithRef<'select'>) {
  return (
    <select
      className={cn(
        FIELD_SURFACE,
        FIELD_TEXT,
        'h-(--control-height-xl) ui-focus ui-focus-inline',
        className,
      )}
      {...props}
    />
  )
}
