import { cva, type VariantProps } from 'class-variance-authority'
import type { ButtonHTMLAttributes, ReactNode, Ref } from 'react'
import { Icon } from '@/shared/icons'
import { cn } from '@/shared/lib/utils'

/** 实心款不可用时换成统一的灰底；文字色由 `ui-state` 统一给。 */
const FILLED_DISABLED = 'disabled:bg-disabled-container aria-disabled:bg-disabled-container'

const buttonVariants = cva(
  'relative inline-flex ui-state cursor-pointer items-center justify-center gap-2 rounded-sm font-medium whitespace-nowrap ui-focus active:scale-[0.98] aria-disabled:active:scale-100',
  {
    variants: {
      variant: {
        primary: `bg-primary text-on-primary shadow-[var(--shadow-1)] ui-focus-offset disabled:shadow-none aria-disabled:shadow-none ${FILLED_DISABLED}`,
        tonal: `bg-secondary-container text-on-secondary-container ${FILLED_DISABLED}`,
        outlined: 'border border-hairline bg-transparent text-on-surface',
        inverted: `bg-action-neutral text-on-action-neutral ui-focus-offset ${FILLED_DISABLED}`,
        danger: `bg-error text-on-error ui-focus-offset ${FILLED_DISABLED}`,
        ghost: 'bg-transparent text-on-surface',
      },
      size: {
        lg: 'hit-48 h-(--control-height-lg) px-5 text-body',
        md: 'hit-48 h-(--control-height-md) px-4 text-body-sm',
        compact: 'h-(--control-height-compact) gap-1 px-2.5 text-label',
      },
    },
    defaultVariants: { variant: 'primary', size: 'lg' },
  },
)

const ICON_SIZE = { lg: 'md', md: 'md', compact: 'xs' } as const

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> &
  VariantProps<typeof buttonVariants> & {
    children: ReactNode
    leadingIcon?: Parameters<typeof Icon>[0]['name']
    loading?: boolean
    ref?: Ref<HTMLButtonElement> | undefined
    trailingIcon?: Parameters<typeof Icon>[0]['name']
  }

export function Button({
  children,
  className,
  disabled,
  leadingIcon,
  loading = false,
  size,
  trailingIcon,
  type = 'button',
  variant,
  ...props
}: ButtonProps) {
  const iconSize = ICON_SIZE[size ?? 'lg']
  return (
    <button
      className={cn(buttonVariants({ variant, size }), className)}
      disabled={disabled || loading}
      type={type}
      {...props}
    >
      {loading ? (
        <Icon className="animate-spin" decorative name="loading" size={iconSize} />
      ) : leadingIcon ? (
        <Icon decorative name={leadingIcon} size={iconSize} />
      ) : null}
      {children}
      {trailingIcon ? <Icon decorative name={trailingIcon} size={iconSize} /> : null}
    </button>
  )
}
