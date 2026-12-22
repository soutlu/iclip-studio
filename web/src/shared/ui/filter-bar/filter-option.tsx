import type { ReactNode } from 'react'
import { Icon } from '@/shared/icons'
import { cn } from '@/shared/lib/utils'

/** 筛选弹层里的一项：`depth` 是缩进层级，`group` 是分组标题行（加粗）。 */
export type FilterOption = {
  id: string
  label: string
  description?: string | undefined
  count?: number | undefined
  /** 右边的补充，如起止日期；和条数只给一个。 */
  note?: ReactNode
  depth?: number | undefined
  group?: boolean | undefined
}

/** 一行的内容：名字和下面的说明，右边是条数或补充；选中时名字加粗，最右边打 ✓。 */
export function FilterOptionContent({
  option,
  selected,
}: {
  option: FilterOption
  selected: boolean
}) {
  return (
    <>
      <span
        className={cn('min-w-0 flex-1', option.depth === 1 && 'pl-4', option.depth === 2 && 'pl-8')}
      >
        <span className={cn('block truncate', (selected || option.group) && 'font-medium')}>
          {option.label}
        </span>
        {option.description === undefined ? null : (
          <span className="mt-0.5 block text-caption text-on-surface-faint">
            {option.description}
          </span>
        )}
      </span>
      {(option.count ?? option.note) === undefined ? null : (
        <span className="shrink-0 text-caption text-on-surface-faint tabular-nums">
          {option.count ?? option.note}
        </span>
      )}
      {/* 没选中也占着位，各行的条数才对得齐 */}
      <span className="size-(--icon-sm) shrink-0">
        {selected ? <Icon decorative name="check" size="sm" /> : null}
      </span>
    </>
  )
}
