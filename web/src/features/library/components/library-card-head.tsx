import type { ComponentProps, ReactNode } from 'react'
import { Icon, type IconName } from '@/shared/icons'
import { cn } from '@/shared/lib/utils'
import { Button } from '@/shared/ui/button'

/** 卡片头里的按钮：`Button` 没有 28px 一档，这里统一压到紧凑控件高度。 */
export const COMPACT_ACTION_CLASS = 'h-(--control-height-compact) gap-1 px-2.5 text-label'

/** 详情右栏的浮起卡片外壳。 */
export const DETAIL_CARD_CLASS = 'rounded-md border border-card-edge bg-card shadow-card'

/** 详情底栏的图标键：`IconButton` 没有描边款，照 `Button` 的 outlined 补上描边与文字色。 */
export const OUTLINED_ICON_CLASS = 'border border-hairline text-on-surface'

type CardHeadProps = {
  title: string
  titleId?: string | undefined
  /** 名字旁边的弱化说明，如「3分钟前更新」「编辑中」。 */
  meta?: ReactNode
  /** 右侧同一位置：这张卡的状态或操作。 */
  children?: ReactNode
  className?: string | undefined
}

/** 卡片头：左边名字，右边状态或操作；放不下时右侧整体折到下一行并靠右。 */
export function CardHead({ title, titleId, meta, children, className }: CardHeadProps) {
  return (
    <div
      className={cn(
        'flex min-h-(--control-height-compact) flex-wrap items-center gap-x-3 gap-y-1',
        className,
      )}
    >
      <h3 className="flex min-w-0 items-baseline gap-2 text-label font-semibold text-on-surface">
        <span id={titleId}>{title}</span>
        {meta === undefined || meta === null ? null : (
          <span className="text-caption font-normal text-on-surface-faint">{meta}</span>
        )}
      </h3>
      <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-1">
        {children}
      </div>
    </div>
  )
}

type CardActionProps = Omit<ComponentProps<typeof Button>, 'size' | 'variant' | 'leadingIcon'> & {
  icon: IconName
}

/** 卡片头里带图标的文字按钮。 */
export function CardAction({ icon, className, children, ...props }: CardActionProps) {
  return (
    <Button
      className={cn(COMPACT_ACTION_CLASS, 'text-on-surface-variant', className)}
      size="md"
      variant="ghost"
      {...props}
    >
      <Icon decorative name={icon} size="xs" />
      {children}
    </Button>
  )
}

type CardStatusProps = {
  tone: 'busy' | 'failed' | 'muted'
  children: string
  /** 失败的短原因，跟在状态词后面。 */
  reason?: string | null | undefined
}

/** 卡片头里的状态：进行中转圈、失败带错误色图标与短原因；失败一直留着，不自动消失。 */
export function CardStatus({ tone, children, reason }: CardStatusProps) {
  if (tone === 'muted') return <span className="text-label text-on-surface-faint">{children}</span>
  return (
    <span
      className="flex min-w-0 flex-wrap items-center gap-x-1.5 px-1 text-label"
      role={tone === 'failed' ? 'alert' : 'status'}
    >
      <span className="flex items-center gap-1.5 font-medium text-on-surface">
        <Icon
          className={tone === 'busy' ? 'animate-spin text-on-surface-variant' : 'text-error'}
          decorative
          name={tone === 'busy' ? 'spinner' : 'alert'}
          size="xs"
        />
        {children}
      </span>
      {reason === null || reason === undefined ? null : (
        <span className="text-on-surface-faint">· {reason}</span>
      )}
    </span>
  )
}
