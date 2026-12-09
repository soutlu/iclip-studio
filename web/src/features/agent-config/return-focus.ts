/**
 * 把焦点交还给发起操作的控件，不画键盘焦点环。
 *
 * 交还只为让 Tab 从原处继续。上一步是按键、或焦点是从输入框交出来时，浏览器会把代码移动的焦点
 * 当成键盘操作而画环，看起来像选中或报错；用 Tab 走到的地方不经过这里，照常画环。
 */
export const returnFocus = (element: HTMLElement | null | undefined): void =>
  element?.focus({ focusVisible: false, preventScroll: true })
