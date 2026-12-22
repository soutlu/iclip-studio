import './segmented.css'

/**
 * 分段切换的材质：平的浅灰槽里一块白色浮块，换项时滑到新位置。共用 `ChipGroup` 的 `segmented` 变体、共用 `Tabs` 的
 * `segmented` 变体和自己排格子的槽都引用这两串类；尺寸、内边距和间距由各组件自己给。
 *
 * - 槽：底色和浮块见 segmented.css。
 * - 选项：悬停只加深文字（不可用的不加深）；当前项是正文色、500 字重。
 */
export const SEGMENTED_TRACK = 'segmented-track'

export const SEGMENTED_ITEM =
  'segmented-item text-ui text-on-surface-faint hover:not-aria-disabled:text-on-surface segment-current:font-medium segment-current:text-on-surface data-current:font-medium data-current:text-on-surface'
