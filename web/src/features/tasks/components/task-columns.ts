import { cn } from '@/shared/lib/utils'

/**
 * 需求单列表的列，表头与行共用。列宽跟着列表容器（`@container`）变，不跟窗口，侧栏展开收起都成立。
 * 由宽到窄依次收起：交付内容与 CT（CT 并进款号下的小字）、当前处理人、平台 · 地区；再窄去掉表头，
 * 状态与期望交付叠在右侧。
 */
export const TASK_COLUMNS_CLASS = cn(
  'grid-cols-[minmax(0,1fr)_auto_auto] gap-x-3',
  '@2xl:grid-cols-[minmax(0,1fr)_80px_64px_24px] @2xl:gap-x-4',
  '@3xl:grid-cols-[minmax(0,1fr)_136px_80px_64px_24px]',
  '@4xl:grid-cols-[minmax(0,1fr)_136px_80px_112px_64px_24px]',
  '@5xl:grid-cols-[minmax(0,1fr)_72px_136px_148px_80px_112px_64px_24px]',
)

/** 会收起的几列从哪个宽度起出现；表头照同样的规则。 */
export const TASK_COLUMN_SHOWN = {
  ct: 'hidden @5xl:flex',
  platform: 'hidden @3xl:flex',
  delivery: 'hidden @5xl:flex',
  handler: 'hidden @4xl:flex',
} as const
