import { useComposedRefs } from 'radix-ui/internal'
import { createContext, use, useRef, type ReactNode, type Ref, type RefObject } from 'react'
import { handBackFocus } from '@/shared/lib/hand-back-focus'

/**
 * 弹层关掉时由共用层把焦点交还 `target`，代替 Radix 自带的那次 focus()：上一步按过键（Esc、回车）时它会在按钮上画出焦点环。
 * 在弹层内容的 `onCloseAutoFocus` 里调用。
 *
 * 调用方的 `onCloseAutoFocus` 先执行，它 `preventDefault()` 了就什么都不做；没有可交还的元素时也不接手，照 Radix 原样。
 * 只在焦点落在 body 时交还：点了弹层外别的控件、焦点已在那里时不抢回来。
 */
export const handBackOnClose = (
  event: Event,
  target: HTMLElement | null,
  onCloseAutoFocus: ((event: Event) => void) | undefined,
) => {
  onCloseAutoFocus?.(event)
  if (event.defaultPrevented || target === null) return
  event.preventDefault()
  const active = document.activeElement
  if (active === null || active === document.body) handBackFocus(target)
}

// 由 Root 持有：Radix 在内容卸载之后才发 onCloseAutoFocus，那时调用方可能已把 Surface 一起卸掉
const TriggerContext = createContext<RefObject<HTMLElement | null> | null>(null)

/** 包在一个弹层的 Root 外面，让它的 Trigger 和 Surface 共用触发按钮的引用；嵌套的弹层各包一层，互不串。 */
export function TriggerScope({ children }: { children: ReactNode }) {
  const triggerRef = useRef<HTMLElement | null>(null)
  return <TriggerContext value={triggerRef}>{children}</TriggerContext>
}

const useScopeTriggerRef = () => {
  const triggerRef = use(TriggerContext)
  if (triggerRef === null) throw new Error('弹层的 Trigger 和 Surface 须放在对应的 Root 里')
  return triggerRef
}

/** Trigger 用的 ref：调用方给的 ref 照常收到元素，同时登记为本弹层的触发按钮。 */
export const useTriggerRef = <T extends HTMLElement>(ref: Ref<T> | undefined) =>
  useComposedRefs(ref, useScopeTriggerRef())

/** Surface 用的 `onCloseAutoFocus`：关掉时把焦点交还本弹层的触发按钮，规则见 `handBackOnClose`。 */
export function useHandBackToTrigger(onCloseAutoFocus: ((event: Event) => void) | undefined) {
  const triggerRef = useScopeTriggerRef()
  return (event: Event) => handBackOnClose(event, triggerRef.current, onCloseAutoFocus)
}
