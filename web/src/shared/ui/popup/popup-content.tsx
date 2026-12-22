import { Popover } from 'radix-ui'
import type { ComponentPropsWithRef } from 'react'
import { cn } from '@/shared/lib/utils'

export const PopupRoot = Popover.Root
export const PopupAnchor = Popover.Anchor
export const PopupTrigger = Popover.Trigger

export const POPUP_SURFACE_CLASS = [
  'layer-popup rounded-lg bg-top-layer shadow-float',
  'data-[state=closed]:animate-out data-[state=closed]:duration-(--dur-s) data-[state=closed]:ease-(--ease-accel) data-[state=closed]:zoom-out-95 data-[state=closed]:fade-out data-[state=open]:animate-in data-[state=open]:duration-(--dur-m) data-[state=open]:ease-(--ease-decel) data-[state=open]:zoom-in-95 data-[state=open]:fade-in',
].join(' ')

/**
 * 弹层里一行的样子：菜单条目、筛选和搜索列表的选项都用它。一行字时高 34px，带说明或头像时随内容变高；
 * 选中只在最右边打 ✓，不铺底色。
 */
export const POPUP_ITEM_CLASS =
  'flex min-h-(--control-height-sm) w-full ui-state cursor-pointer items-center gap-2.5 rounded-control px-2.5 py-1.5 text-left text-ui text-on-surface ui-focus ui-focus-row'

type PopupSurfaceProps = ComponentPropsWithRef<typeof Popover.Content> & {
  showArrow?: boolean
  arrowClassName?: string
  container?: HTMLElement | null
}

export function PopupSurface({
  arrowClassName,
  children,
  className,
  container = null,
  showArrow = false,
  ...props
}: PopupSurfaceProps) {
  return (
    <Popover.Portal container={container}>
      <Popover.Content className={cn(POPUP_SURFACE_CLASS, className)} {...props}>
        {children}
        {showArrow ? (
          <Popover.Arrow className={cn('fill-top-layer', arrowClassName)} height={8} width={16} />
        ) : null}
      </Popover.Content>
    </Popover.Portal>
  )
}
