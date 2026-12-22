import type { ReactNode } from 'react'
import { Icon } from '@/shared/icons'
import { dateRangeLabel, type DateRange } from '@/shared/lib/date-range'
import { ChipGroup, FILTER_BUTTON_CLASS, FilterChip } from '@/shared/ui/chip'
import { DateRangeFilter, FilterBarRoot, useFilterBar } from '@/shared/ui/filter-bar'
import { Slider } from '@/shared/ui/slider'
import { THUMB_SIZE } from '../library-layout'
import { useThumbSize } from '../library-thumb-size'

type BaseScope = DateRange & { userName: string | null }

type LibraryFiltersProps = {
  scope: BaseScope
  onChange: (patch: Partial<BaseScope>) => void
  myUserName: string | null
  /** 「只看自己」那一项的叫法。 */
  mineLabel?: string
  /** 清掉全部筛选；没有筛选时不给，按钮随之不显示。 */
  onClear?: (() => void) | undefined
  /** 这一页特有的筛选，排在时间前面。 */
  children?: ReactNode
  /** 跟在筛选后面的一句说明。 */
  note?: string | undefined
  /** 靠右、排在缩略图大小前面的操作。 */
  trailing?: ReactNode
}

/** 视频类各库共用的筛选行。 */
export function LibraryFilters(props: LibraryFiltersProps) {
  return (
    <FilterBarRoot className="gap-1">
      <Filters {...props} />
    </FilterBarRoot>
  )
}

function Filters({
  scope,
  onChange,
  myUserName,
  mineLabel = '我的',
  onClear,
  children,
  note,
  trailing,
}: LibraryFiltersProps) {
  const { close } = useFilterBar()
  const [thumbSize, setThumbSize] = useThumbSize()

  return (
    <>
      {myUserName === null ? null : (
        <ChipGroup
          aria-label="范围"
          className="mr-2"
          onValueChange={(value) => {
            if (value !== '') onChange({ userName: value === 'mine' ? myUserName : null })
          }}
          type="single"
          value={scope.userName === myUserName ? 'mine' : 'all'}
          variant="segmented"
        >
          <FilterChip value="all" variant="segmented">
            全部
          </FilterChip>
          <FilterChip value="mine" variant="segmented">
            {mineLabel}
          </FilterChip>
        </ChipGroup>
      )}

      {children}

      <DateRangeFilter
        label={dateRangeLabel(scope)}
        onChange={(range) => {
          close()
          onChange(range)
        }}
        popupLabel="选择时间范围"
        triggerLabel={`时间：${dateRangeLabel(scope)}`}
        value={scope}
      />

      {onClear === undefined ? null : (
        <button className={FILTER_BUTTON_CLASS} onClick={onClear} type="button">
          清除
        </button>
      )}
      {note === undefined ? null : (
        <span className="px-2 text-body-sm text-on-surface-faint">{note}</span>
      )}

      <div className="ml-auto flex items-center gap-3">
        {trailing}
        <div className="library-thumb-size">
          <Icon decorative name="grid" size="sm" />
          <Slider
            className="w-20"
            label="缩略图大小"
            max={THUMB_SIZE.max}
            min={THUMB_SIZE.min}
            onChange={setThumbSize}
            value={thumbSize}
          />
          <Icon decorative name="rectangle" size="sm" />
        </div>
      </div>
    </>
  )
}
