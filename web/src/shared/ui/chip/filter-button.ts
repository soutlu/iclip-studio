/**
 * 筛选按钮的样子：无描边、无底色，悬停和弹层打开时垫浅灰底。`FilterChip` 的 `chip` 变体、`FilterPopup` 的触发按钮
 * 和自己搭弹层的筛选按钮都引用它；选中的按钮再加 `FILTER_BUTTON_SELECTED_CLASS`。
 */
export const FILTER_BUTTON_CLASS =
  'inline-flex h-(--control-height-sm) ui-state cursor-pointer items-center gap-1.5 rounded-control px-2.5 text-ui whitespace-nowrap text-on-surface-variant ui-focus enabled:hover:text-on-surface data-[state=open]:bg-state-active data-[state=open]:text-on-surface'

export const FILTER_BUTTON_SELECTED_CLASS = 'bg-state-active font-medium text-on-surface'
