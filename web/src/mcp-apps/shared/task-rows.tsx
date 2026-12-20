import type { ReactNode } from 'react'
import { Icon } from '@/shared/icons'
import { cn } from '@/shared/lib/utils'
import { taskIdLine } from './task-format'
import { CoverStack, TaskName } from './task-name'

// 查询卡与草稿卡的列表行共用的部件：行、列头与几种格子。列的划分（grid 模板）各卡自己定，传 `columns`。

const ROW_PADDING = 'px-4 @lg:px-5'
// 行首有勾选框时给它让出的位置：框宽 20px，与内容隔 12px
const LEAD_PADDING = 'pl-12 @lg:pl-13'

/** 列头；窄时各行收成两行，不显示列头。最后一格是展开标记的位置。 */
export function RowHead({
  children,
  columns,
  lead = false,
}: {
  columns: string
  /** 各行前面有勾选框。 */
  lead?: boolean
  children: ReactNode
}) {
  return (
    <div
      aria-hidden
      className={cn(
        columns,
        ROW_PADDING,
        lead && LEAD_PADDING,
        'hidden border-b border-hairline py-2 text-label text-on-surface-muted @2xl:grid',
      )}
    >
      {children}
      <span />
    </div>
  )
}

type ExpandableRowProps = {
  columns: string
  expanded: boolean
  onToggle: () => void
  /** 行的可读名称（如草稿卡的「草稿」加编号）。 */
  label?: string
  /** 行首、在整行按钮之外的控件（勾选框）；点它不会展开。 */
  lead?: ReactNode
  /** 行上的各格，最后自动接上展开标记。 */
  cells: ReactNode
  /** 展开后显示在行下的内容。 */
  children: ReactNode
}

/**
 * 可原位展开的一行：整行是一个按钮，点开在行下显示内容，再点收起。展开区是浅灰底，里面的浅色块换一档底色
 * （见 BLOCK_SURFACE）。
 */
export function ExpandableRow({
  cells,
  children,
  columns,
  expanded,
  label,
  lead,
  onToggle,
}: ExpandableRowProps) {
  return (
    <li
      aria-label={label}
      className={cn(
        'border-b border-hairline last:border-b-0',
        expanded && 'bg-surface-container-low',
      )}
    >
      <div className="relative">
        <button
          aria-expanded={expanded}
          className={cn(
            columns,
            ROW_PADDING,
            lead !== undefined && LEAD_PADDING,
            'w-full ui-state cursor-pointer ui-focus-row py-3 text-left ui-focus',
          )}
          onClick={onToggle}
          type="button"
        >
          {cells}
          <Icon
            className={cn('shrink-0 text-on-surface-variant ui-motion-s', expanded && 'rotate-180')}
            decorative
            name="expand"
            size="sm"
          />
        </button>
        {lead === undefined ? null : (
          <span className="absolute inset-y-0 left-4 flex items-center @lg:left-5">{lead}</span>
        )}
      </div>
      {expanded ? (
        <div className="border-t border-hairline" data-sunken>
          {children}
        </div>
      ) : null}
    </li>
  )
}

type TitleCellProps = {
  number: number
  name: string
  covers: readonly string[]
  products: readonly { brand: string | null; ct: string | null }[]
  /** 名称后的标签（状态、问题）。 */
  tag?: ReactNode
}

/** 行的第一格：封面、名称（多款时「N 款」）与标签，下一行「#编号 · 品牌 · CT」。 */
export function TitleCell({ covers, name, number, products, tag }: TitleCellProps) {
  return (
    <span className="flex min-w-0 items-center gap-3">
      <CoverStack dense name={name} urls={covers} />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex min-w-0 items-center gap-2">
          <TaskName heading={false} name={name} styles={products.length} />
          {tag}
        </span>
        <span className="truncate text-label text-on-surface-muted tabular-nums">
          {taskIdLine(number, products)}
        </span>
      </span>
    </span>
  )
}

/** 两行的一格：上面是值，下面是浅色的补充；值为 null 时只有补充。显示时机由 `className` 定。 */
export function StackCell({
  className,
  main,
  sub,
}: {
  main: string | null
  sub: string
  className?: string
}) {
  return (
    <span className={cn('flex min-w-0 flex-col gap-0.5', className)}>
      {main === null ? null : <span className="truncate">{main}</span>}
      <span className="truncate text-label text-on-surface-muted tabular-nums">{sub}</span>
    </span>
  )
}
