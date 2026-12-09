import type { Popover } from 'radix-ui'
import { useComposedRefs } from 'radix-ui/internal'
import {
  createContext,
  use,
  useMemo,
  useRef,
  type ComponentProps,
  type ReactNode,
  type Ref,
  type RefObject,
} from 'react'
import { handBackOnClose } from '@/shared/lib/hand-back-focus'

type SurfaceHandlers = Required<
  Pick<ComponentProps<typeof Popover.Content>, 'onCloseAutoFocus' | 'onInteractOutside'>
>
type CallerHandlers = { [K in keyof SurfaceHandlers]: SurfaceHandlers[K] | undefined }
type InteractOutsideEvent = Parameters<SurfaceHandlers['onInteractOutside']>[0]

type Scope = { modal: boolean; triggerRef: RefObject<HTMLElement | null> }

// 由 Root 持有：Radix 在内容卸载之后才发 onCloseAutoFocus，那时调用方可能已把 Surface 一起卸掉
const TriggerContext = createContext<Scope | null>(null)

/**
 * 包在一个弹层的 Root 外面，让它的 Trigger 和 Surface 共用触发按钮的引用；嵌套的弹层各包一层，互不串。
 * `modal` 传这个 Root 实际生效的值（Radix 各组件的默认值不同）。
 */
export function TriggerScope({ children, modal }: { children: ReactNode; modal: boolean }) {
  const triggerRef = useRef<HTMLElement | null>(null)
  const scope = useMemo(() => ({ modal, triggerRef }), [modal])
  return <TriggerContext value={scope}>{children}</TriggerContext>
}

const useScope = () => {
  const scope = use(TriggerContext)
  if (scope === null) throw new Error('弹层的 Trigger 和 Surface 须放在对应的 Root 里')
  return scope
}

/** Trigger 用的 ref：调用方给的 ref 照常收到元素，同时登记为本弹层的触发按钮。 */
export const useTriggerRef = <T extends HTMLElement>(ref: Ref<T> | undefined) =>
  useComposedRefs(ref, useScope().triggerRef)

/**
 * Surface 用的两个处理器：关掉时把焦点交还本弹层的触发按钮，规则见 `handBackOnClose`。
 *
 * 该不该还沿用 Radix 的规则，焦点落点和原来一致：非模态弹层点过或聚焦过外面、模态弹层右键点了外面，
 * 就不还，这时不接手，仍由 Radix 处理。
 */
export function useHandBackToTrigger({ onCloseAutoFocus, onInteractOutside }: CallerHandlers) {
  const { modal, triggerRef } = useScope()
  const leftRef = useRef(false)
  return {
    onCloseAutoFocus: (event: Event) => {
      const target = leftRef.current ? null : triggerRef.current
      leftRef.current = false
      handBackOnClose(event, target, onCloseAutoFocus)
    },
    onInteractOutside: (event: InteractOutsideEvent) => {
      onInteractOutside?.(event)
      if (event.defaultPrevented) return
      const { originalEvent } = event.detail
      const rightClick =
        'button' in originalEvent &&
        (originalEvent.button === 2 || (originalEvent.button === 0 && originalEvent.ctrlKey))
      if (!modal || rightClick) leftRef.current = true
    },
  } satisfies SurfaceHandlers
}
