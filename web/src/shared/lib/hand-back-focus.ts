type HandBackOptions = Pick<FocusOptions, 'preventScroll'>

/**
 * 把焦点交还给发起操作的控件（弹层的触发按钮、展开表单的开关、打开对话框前的那个控件），不画键盘焦点环。
 * 除了不画环，和 `focus()` 一样：控件不在视野里时照常滚过去，不想滚动传 `preventScroll`。
 *
 * 上一步是按键（输入框里回车、Esc 关弹层）时，浏览器把代码移动的焦点当成键盘操作而在按钮上画环，
 * 且之后用鼠标操作也一直留着。交还只为让 Tab 从原处继续；用 Tab、方向键走到的地方不经过这里，照常画环。
 * 把焦点移进输入框、编辑器或新打开的面板不算交还，不用它。
 */
export const handBackFocus = (
  element: HTMLElement | null | undefined,
  options?: HandBackOptions,
): void => element?.focus({ ...options, focusVisible: false })

/**
 * 弹层或对话框关掉时把焦点交还 `target`，代替 Radix 自带的那次 focus()。在内容的 `onCloseAutoFocus` 里调用。
 *
 * 调用方的 `onCloseAutoFocus` 先执行，它 `preventDefault()` 了就什么都不做；`target` 为空时也不接手，照 Radix 原样。
 */
export const handBackOnClose = (
  event: Event,
  target: HTMLElement | null,
  onCloseAutoFocus?: (event: Event) => void,
  options?: HandBackOptions,
) => {
  onCloseAutoFocus?.(event)
  if (event.defaultPrevented || target === null) return
  event.preventDefault()
  handBackFocus(target, options)
}
