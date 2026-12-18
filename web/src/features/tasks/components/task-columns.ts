import { cn } from '@/shared/lib/utils'

/**
 * 需求单列表的列，表头与行共用。列宽跟着列表容器（`@container`）变，不跟窗口，侧栏展开收起都成立。
 * 由宽到窄依次收起：交付内容与 CT（CT 并进款号下的小字）、当前处理人、平台 · 地区；再窄去掉表头，
 * 状态与期望交付叠在右侧。最右的「操作」列定宽，放得下行上最宽的快捷操作（描边小按钮「提交交付物」）；
 * 去掉表头的窄宽度下不放快捷操作，这一列只放展开箭头。
 */
export const TASK_COLUMNS_CLASS = cn(
  'grid-cols-[minmax(0,1fr)_auto_24px] gap-x-3',
  '@2xl:grid-cols-[minmax(0,1fr)_80px_64px_112px] @2xl:gap-x-4',
  '@3xl:grid-cols-[minmax(0,1fr)_136px_80px_64px_112px]',
  '@4xl:grid-cols-[minmax(0,1fr)_136px_80px_112px_64px_112px]',
  '@5xl:grid-cols-[minmax(0,1fr)_72px_136px_148px_80px_112px_64px_112px]',
)

/** 会收起的几列从哪个宽度起出现；表头照同样的规则。 */
export const TASK_COLUMN_SHOWN = {
  ct: 'hidden @5xl:flex',
  platform: 'hidden @3xl:flex',
  delivery: 'hidden @5xl:flex',
  handler: 'hidden @4xl:flex',
} as const

/** 快捷操作叠在行按钮留出的「操作」列上，宽度与列一致；窄宽度下不显示。 */
export const TASK_ACTION_CELL = 'hidden w-28 @2xl:flex'
