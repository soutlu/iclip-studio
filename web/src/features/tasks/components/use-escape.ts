import { useEffect, useEffectEvent } from 'react'

const FIELD_SELECTOR = 'input, textarea, select'
// 开着的弹窗、弹层、菜单与放大图都按自己的方式用掉 Esc
const OPEN_LAYER_SELECTOR = '[role="dialog"], [role="alertdialog"], [role="menu"]'

/** `active` 时按 Esc 调 `onEscape`；有弹窗、弹层或菜单开着，或焦点在输入框里时不调。 */
export function useEscape(active: boolean, onEscape: () => void) {
  const escape = useEffectEvent(onEscape)
  useEffect(() => {
    if (!active) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return
      const target = event.target
      if (
        target instanceof HTMLElement &&
        (target.isContentEditable || target.closest(FIELD_SELECTOR) !== null)
      ) {
        return
      }
      if (document.querySelector(OPEN_LAYER_SELECTOR) !== null) return
      escape()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [active])
}
