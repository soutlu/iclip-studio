import type { ComponentPropsWithRef, ReactNode } from 'react'
import { Icon, type IconName } from '@/shared/icons'
import { cn } from '@/shared/lib/utils'

// 材质（凹槽底、悬停与聚焦加深、出错线）见 field.css 的 field-well；这里只有尺寸。
// field-well 在工具类之后加载，className 里单个底色、边框、阴影工具类压不过它
const FIELD_WELL = 'field-well ui-state w-full'
const FIELD_SURFACE = `${FIELD_WELL} rounded-lg px-3.5`
const FIELD_COLOR = 'text-on-surface placeholder:text-on-surface-faint'
const FIELD_TEXT = `text-body ${FIELD_COLOR}`
const NESTED_INPUT_CLASS =
  'h-full min-w-0 flex-1 bg-transparent disabled:cursor-not-allowed disabled:text-disabled-text'

/** `regular` 高 44px；`compact` 高 28px，圆角、内边距、字号与 `Button` 的 `compact` 一致。 */
type InputSize = 'regular' | 'compact'

const INPUT_SIZE: Record<InputSize, { box: string; text: string; icon: 'lg' | 'xs' }> = {
  regular: { box: 'h-(--control-height-xl) rounded-lg px-3.5', icon: 'lg', text: 'text-body' },
  compact: {
    box: 'h-(--control-height-compact) rounded-sm px-2.5',
    icon: 'xs',
    text: 'text-label',
  },
}

type InputProps = Omit<ComponentPropsWithRef<'input'>, 'size'> & {
  leadingIcon?: IconName
  /** 图标与文字之间的内容，如已选中的几个小标签。 */
  leading?: ReactNode
  size?: InputSize
  trailingAction?: ReactNode
  wrapperClassName?: string
}

export function Input({
  className,
  leading,
  leadingIcon,
  size = 'regular',
  trailingAction,
  wrapperClassName,
  ...props
}: InputProps) {
  const wrapped = Boolean(leadingIcon || leading || trailingAction)
  const { box, icon, text } = INPUT_SIZE[size]
  const field = (
    <input
      className={cn(
        text,
        FIELD_COLOR,
        wrapped ? NESTED_INPUT_CLASS : cn(FIELD_WELL, box),
        className,
      )}
      {...props}
    />
  )

  if (!wrapped) return field

  return (
    <span className={cn(FIELD_WELL, box, 'inline-flex items-center gap-2', wrapperClassName)}>
      <Icon
        className="shrink-0 text-on-surface-variant"
        decorative
        name={leadingIcon ?? 'search'}
        size={icon}
      />
      {leading}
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
