import { ContextMenu, DropdownMenu } from 'radix-ui'
import {
  useCallback,
  useRef,
  type ComponentProps,
  type ComponentPropsWithoutRef,
  type ComponentPropsWithRef,
  type ReactNode,
} from 'react'
import { Icon, type IconName } from '@/shared/icons'
import { handBackOnClose } from '@/shared/lib/hand-back-focus'
import { cn } from '@/shared/lib/utils'
import {
  POPUP_SURFACE_CLASS,
  TriggerScope,
  useHandBackToTrigger,
  useTriggerRef,
} from '@/shared/ui/popup'
import { TooltipContent, TooltipRoot, TooltipTrigger } from '@/shared/ui/tooltip'

export function MenuRoot(props: ComponentProps<typeof DropdownMenu.Root>) {
  return (
    <TriggerScope modal={props.modal ?? true}>
      <DropdownMenu.Root {...props} />
    </TriggerScope>
  )
}

export function MenuTrigger({ ref, ...props }: ComponentPropsWithRef<typeof DropdownMenu.Trigger>) {
  const triggerRef = useTriggerRef(ref)
  return <DropdownMenu.Trigger ref={triggerRef} {...props} />
}

export const MenuRadioGroup = DropdownMenu.RadioGroup

/** 本身没有外观的菜单项：配合 `asChild` 把一个按钮放进菜单的方向键导航。 */
export const MenuBareItem = DropdownMenu.Item

// 下拉菜单和右键菜单的置灰项（`disabled` 或 `aria-disabled`）都只由 ui-state 画，条目不再自写一套；
// 条目里自带颜色的图标和快捷键按 `DIMMED_WITH_ITEM` 跟着变暗
const ITEM_CLASS =
  // design-allow -- Radix 用 .focus() 移动高亮，浏览器默认框会和 ui-focus 的焦点环叠一起
  'group/menu-item ui-state ui-focus flex h-(--control-height-sm) cursor-pointer items-center gap-2 rounded-sm px-2 text-body outline-none select-none'

// Radix 置灰的条目也写 aria-disabled，和 ui-state 认的是同一个
const DIMMED_WITH_ITEM = 'group-aria-disabled/menu-item:text-disabled-text'

const SEPARATOR_CLASS = 'mx-2 my-1 h-px bg-hairline'

export function MenuSeparator({
  className,
  ...props
}: ComponentPropsWithoutRef<typeof DropdownMenu.Separator>) {
  return <DropdownMenu.Separator className={cn(SEPARATOR_CLASS, className)} {...props} />
}

type MenuSurfaceProps = ComponentPropsWithoutRef<typeof DropdownMenu.Content> & {
  /** 菜单挂到哪个元素里；不给就挂到 body。全屏时要挂进全屏的元素才看得见。 */
  container?: HTMLElement | null
}

export function MenuSurface({
  className,
  container = null,
  onCloseAutoFocus,
  onInteractOutside,
  sideOffset = 4,
  ...props
}: MenuSurfaceProps) {
  const handBack = useHandBackToTrigger({ onCloseAutoFocus, onInteractOutside })
  return (
    <DropdownMenu.Portal container={container}>
      <DropdownMenu.Content
        className={cn(POPUP_SURFACE_CLASS, 'flex min-w-36 flex-col gap-0.5 p-1', className)}
        sideOffset={sideOffset}
        {...props}
        {...handBack}
      />
    </DropdownMenu.Portal>
  )
}

/** 下拉菜单和右键菜单的条目共用的外观。 */
type ItemLook = {
  /** 删除之类的危险操作：文字用警示色。 */
  destructive?: boolean
  icon?: IconName | undefined
  /** 右边写的快捷键，一个键一格。 */
  shortcut?: readonly string[] | undefined
  trailing?: ReactNode
}

const itemClass = (destructive: boolean, className: string | undefined) =>
  cn(ITEM_CLASS, destructive ? 'text-error' : 'text-on-surface', className)

function ItemBody({
  children,
  destructive = false,
  icon,
  shortcut,
  trailing,
}: ItemLook & { children: ReactNode }) {
  return (
    <>
      {icon ? (
        <Icon
          className={cn('shrink-0', !destructive && ['text-on-surface-variant', DIMMED_WITH_ITEM])}
          decorative
          name={icon}
          size="sm"
        />
      ) : null}
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {trailing === undefined ? null : (
        <span
          className={cn(
            'ml-4 flex shrink-0 items-center text-label text-on-surface-variant tabular-nums',
            DIMMED_WITH_ITEM,
          )}
        >
          {trailing}
        </span>
      )}
      {shortcut?.length ? (
        <span
          className={cn(
            'ml-4 flex shrink-0 items-center gap-1 text-label text-on-surface-variant',
            DIMMED_WITH_ITEM,
          )}
        >
          {shortcut.map((key) => (
            <span key={key}>{key}</span>
          ))}
        </span>
      ) : null}
    </>
  )
}

export function MenuItem({
  children,
  className,
  destructive = false,
  icon,
  shortcut,
  trailing,
  ...props
}: ComponentPropsWithoutRef<typeof DropdownMenu.Item> & ItemLook) {
  return (
    <DropdownMenu.Item className={itemClass(destructive, className)} {...props}>
      <ItemBody destructive={destructive} icon={icon} shortcut={shortcut} trailing={trailing}>
        {children}
      </ItemBody>
    </DropdownMenu.Item>
  )
}

/** 右键菜单：样子和下拉菜单一样，在点右键的地方打开。把触发它的元素包在 `ContextMenuTrigger asChild` 里。 */
export const ContextMenuRoot = ContextMenu.Root
export const ContextMenuTrigger = ContextMenu.Trigger

export function ContextMenuSurface({
  className,
  onCloseAutoFocus,
  ...props
}: ComponentPropsWithoutRef<typeof ContextMenu.Content>) {
  // 右键菜单没有触发按钮：菜单挂上时焦点还没移进来，记下这时有焦点的元素，关掉时交还给它。
  // 它可能早已滚出视野，和 Radix 原来一样不滚动页面
  const openerRef = useRef<HTMLElement | null>(null)
  const rememberOpener = useCallback((content: HTMLDivElement | null) => {
    if (content === null) return
    const active = document.activeElement
    openerRef.current = active instanceof HTMLElement && active !== document.body ? active : null
  }, [])
  return (
    <ContextMenu.Portal>
      <ContextMenu.Content
        className={cn(POPUP_SURFACE_CLASS, 'flex min-w-36 flex-col gap-0.5 p-1', className)}
        {...props}
        onCloseAutoFocus={(event) =>
          handBackOnClose(event, openerRef.current, onCloseAutoFocus, { preventScroll: true })
        }
        ref={rememberOpener}
      />
    </ContextMenu.Portal>
  )
}

export function ContextMenuItem({
  children,
  className,
  destructive = false,
  icon,
  shortcut,
  trailing,
  ...props
}: ComponentPropsWithoutRef<typeof ContextMenu.Item> & ItemLook) {
  return (
    <ContextMenu.Item className={itemClass(destructive, className)} {...props}>
      <ItemBody destructive={destructive} icon={icon} shortcut={shortcut} trailing={trailing}>
        {children}
      </ItemBody>
    </ContextMenu.Item>
  )
}

export function ContextMenuSeparator({
  className,
  ...props
}: ComponentPropsWithoutRef<typeof ContextMenu.Separator>) {
  return <ContextMenu.Separator className={cn(SEPARATOR_CLASS, className)} {...props} />
}

export function MenuRadioItem({
  children,
  className,
  ...props
}: ComponentProps<typeof DropdownMenu.RadioItem>) {
  return (
    <DropdownMenu.RadioItem
      className={cn(ITEM_CLASS, 'justify-between text-on-surface', className)}
      {...props}
    >
      {children}
      <DropdownMenu.ItemIndicator asChild>
        <Icon className="text-on-surface" decorative name="check" size="md" />
      </DropdownMenu.ItemIndicator>
    </DropdownMenu.RadioItem>
  )
}

const ICON_ITEM_CLASS =
  // design-allow -- Radix 用 .focus() 移动高亮，浏览器默认框会和 ui-focus 的焦点环叠一起
  'ui-state ui-focus grid h-6.5 w-7.5 shrink-0 cursor-pointer place-items-center rounded-sm text-on-surface-variant outline-none select-none data-[state=checked]:bg-state-active data-[state=checked]:text-on-surface'

type MenuIconRadioItemProps = Omit<ComponentProps<typeof DropdownMenu.RadioItem>, 'children'> & {
  icon: IconName
  label: string
}

export function MenuIconRadioItem({
  className,
  icon,
  label,
  onSelect,
  ...props
}: MenuIconRadioItemProps) {
  return (
    <TooltipRoot>
      <TooltipTrigger asChild onFocus={(event) => event.preventDefault()}>
        <DropdownMenu.RadioItem
          aria-label={label}
          className={cn(ICON_ITEM_CLASS, className)}
          onSelect={(event) => {
            onSelect?.(event)
            event.preventDefault()
          }}
          {...props}
        >
          <Icon decorative name={icon} size="sm" />
        </DropdownMenu.RadioItem>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </TooltipRoot>
  )
}
