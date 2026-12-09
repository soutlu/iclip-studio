/**
 * 把焦点交还给发起操作的控件（弹层的触发按钮、展开表单的开关、打开对话框前的那个控件），不画键盘焦点环、不滚动页面。
 *
 * 上一步是按键（输入框里回车、Esc 关弹层）时，浏览器把代码移动的焦点当成键盘操作而在按钮上画环，
 * 且之后用鼠标操作也一直留着。交还只为让 Tab 从原处继续；用 Tab、方向键走到的地方不经过这里，照常画环。
 * 把焦点移进输入框、编辑器或新打开的面板不算交还，不用它。
 */
export const handBackFocus = (element: HTMLElement | null | undefined): void =>
  element?.focus({ focusVisible: false, preventScroll: true })
