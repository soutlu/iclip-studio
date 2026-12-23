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

const BARE_INPUT_CLASS = `${NESTED_INPUT_CLASS} ui-focus-no-halo focus-visible:outline-0`

/** `regular` 高 44px；`compact` 高 28px，圆角、内边距、字号与 `Button` 的 `compact` 一致。 */
type InputSize = 'regular' | 'compact'

const INPUT_SIZE: Record<InputSize, { box: string; text: string; icon: 'lg' | 'md' | 'xs' }> = {
  regular: { box: 'h-(--control-height-xl) rounded-lg px-3.5', icon: 'lg', text: 'text-body' },
  compact: {
    box: 'h-(--control-height-compact) rounded-sm px-2.5',
    icon: 'xs',
    text: 'text-label',
  },
}

const SEARCH_WELL =
  'field-well field-search w-full cursor-text transition-[background-color,box-shadow] ui-motion-s'
/** 搜索框比表单输入框矮一档；`compact` 与输入框相同。 */
const SEARCH_SIZE: typeof INPUT_SIZE = {
  ...INPUT_SIZE,
  regular: {
    box: 'h-(--control-height-md) rounded-control px-2.5',
    icon: 'md',
    text: 'text-ui',
  },
}

type InputProps = Omit<ComponentPropsWithRef<'input'>, 'size'> & {
  /** `search` 就是搜索框：平底、高 36px，点哪里都落到输入框上；其余图标是带图标的表单输入框。 */
  leadingIcon?: IconName
  /** 不带放大镜，样式同搜索框；用在边选边填的地方。 */
  flat?: boolean
  /** 图标与文字之间的内容，如已选中的几个小标签。 */
  leading?: ReactNode
  size?: InputSize
  /** 去掉自带的底色和聚焦样式，由外面的容器承担；用在输入框和图片、按钮共处一个框的地方。 */
  bare?: boolean
  trailingAction?: ReactNode
  wrapperClassName?: string
}

export function Input({
  bare = false,
  className,
  flat = false,
  leading,
  leadingIcon,
  size = 'regular',
  trailingAction,
  wrapperClassName,
  ...props
}: InputProps) {
  const search = flat || leadingIcon === 'search'
  const wrapped = Boolean(search || leadingIcon || leading || trailingAction)
  const { box, icon, text } = (search ? SEARCH_SIZE : INPUT_SIZE)[size]
  const field = (
    <input
      className={cn(
        text,
        FIELD_COLOR,
        wrapped ? NESTED_INPUT_CLASS : cn(bare ? BARE_INPUT_CLASS : FIELD_WELL, box),
        className,
      )}
      {...props}
    />
  )

  if (!wrapped) return field

  const Wrapper = search ? 'label' : 'span'
  return (
    <Wrapper
      className={cn(
        search ? SEARCH_WELL : FIELD_WELL,
        box,
        'inline-flex items-center gap-2',
        wrapperClassName,
      )}
    >
      {leadingIcon === undefined ? null : (
        <Icon
          className={cn('shrink-0', search ? 'text-on-surface-faint' : 'text-on-surface-variant')}
          decorative
          name={leadingIcon}
          size={icon}
        />
      )}
      {leading}
      {field}
      {trailingAction}
    </Wrapper>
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
