/** 事件落在能输入文字的地方：输入框、多行框、下拉框或可编辑区域。 */
export const isEditableTarget = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement &&
  (target.isContentEditable ||
    target.closest('input, textarea, select, [contenteditable]') !== null)
