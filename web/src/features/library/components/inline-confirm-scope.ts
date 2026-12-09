import { createContext, use, useEffect, useEffectEvent, useState, type RefObject } from 'react'
import { handBackFocus } from '@/shared/lib/hand-back-focus'

type ConfirmState = { open: string | null; restore: string | null }

export type ConfirmScope = ConfirmState & {
  ask: (id: string) => void
  /** 取消展开中的确认，焦点回到触发它的按钮。 */
  cancel: () => void
  /** 收起 `id` 这处确认（不给 `id` 时收起任意一处），不挪焦点。 */
  close: (id?: string) => void
  restored: () => void
}

const ConfirmScopeContext = createContext<ConfirmScope | null>(null)

export const ConfirmScopeProvider = ConfirmScopeContext

/** 一个详情里同一时刻只展开一处就地确认：开新的会收起旧的，Esc 由详情外框交给 `cancel`。 */
export function useConfirmScope(): ConfirmScope {
  const [state, setState] = useState<ConfirmState>({ open: null, restore: null })
  return {
    ...state,
    ask: (id) => setState({ open: id, restore: null }),
    cancel: () => setState((current) => ({ open: null, restore: current.open })),
    close: (id) =>
      setState((current) =>
        id === undefined || current.open === id ? { open: null, restore: null } : current,
      ),
    restored: () => setState((current) => ({ ...current, restore: null })),
  }
}

const useScope = (): ConfirmScope => {
  const scope = use(ConfirmScopeContext)
  if (scope === null) throw new Error('就地确认必须放在资料库详情里')
  return scope
}

/** 收起详情里展开中的就地确认，如进入编辑时。 */
export function useCloseConfirms(): () => void {
  const scope = useScope()
  return () => scope.close()
}

export type InlineConfirmControl = {
  open: boolean
  ask: () => void
  cancel: () => void
  /** 执行确认的动作，结束后收起；`action` 自己处理失败提示，不抛错。 */
  settle: (action: () => Promise<unknown>) => void
}

/** 某处就地确认的开关；取消后焦点回到 `triggerRef` 指向的触发按钮（确认展开时它被换下，收起后重新挂上）。 */
export function useInlineConfirm(
  id: string,
  triggerRef: RefObject<HTMLButtonElement | null>,
): InlineConfirmControl {
  const scope = useScope()
  const restoring = scope.restore === id
  const restoreFocus = useEffectEvent(() => {
    handBackFocus(triggerRef.current)
    scope.restored()
  })
  useEffect(() => {
    if (restoring) restoreFocus()
  }, [restoring])
  // 详情外框跨条目常驻：这处确认的主人卸载（换下一条、切页签）时一并收起，
  // 免得确认带到别的视频上，或吞掉一次 Esc。
  const closeOnUnmount = useEffectEvent(() => scope.close(id))
  useEffect(() => () => closeOnUnmount(), [])

  return {
    open: scope.open === id,
    ask: () => scope.ask(id),
    cancel: scope.cancel,
    settle: (action) => {
      void action().finally(() => scope.close(id))
    },
  }
}
